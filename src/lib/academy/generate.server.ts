import { generateText } from "ai";
import { createAiProvider, getAiConfig } from "@/lib/ai-gateway.server";
import { courseLessons, getLessonRef, getCourse, type LessonRef } from "./catalog";
import {
  type LessonOutline,
  type DraftSection,
  wordCount,
  chunkBySentences,
  SECTION_MIN,
  SECTION_MAX,
  shuffleKnowledgeCheck,
} from "./lesson-builder";

export interface GlossaryTerm {
  term: string;
  definition: string;
}

export interface CheckQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface LessonContent {
  lessonId: string;
  title: string;
  courseSlug: string;
  pathSlug: string;
  content: string;
  objectives: string[];
  keyTakeaways: string[];
  glossary: GlossaryTerm[];
  tools: string[];
  knowledgeCheck: CheckQuestion[];
  narration: string;
  narrationAudioBase64?: string;
}

export interface AssessmentQuestion {
  id: string;
  scenario: string;
  question: string;
  options: string[];
  correctAnswer: string;
  explanation: string;
}

export interface AssessmentBank {
  questions: AssessmentQuestion[];
  questionCount: number;
  passPercent: number;
}

function extractJson(text: string): any {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] ?? text : text;
  const start = raw.indexOf("{");
  if (start === -1) throw new Error("No JSON found in model response");
  // Models often append prose after the JSON object. Walk balanced braces so
  // trailing text (and fences) cannot corrupt the payload.
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i++) {
    const char = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (depth === 0) return JSON.parse(raw.slice(start, i + 1));
    }
  }
  throw new Error("No JSON found in model response");
}

function asStringArray(v: unknown, max = 12): string[] {
  return Array.isArray(v)
    ? v.map((x) => String(x)).filter(Boolean).slice(0, max)
    : [];
}

/** Trim an overlong section at a sentence boundary without losing coverage. */
function trimToWordLimit(text: string, maxWords: number): string {
  const kept: string[] = [];
  let total = 0;
  for (const sentence of chunkBySentences(text)) {
    const count = wordCount(sentence);
    if (total + count > maxWords) break;
    kept.push(sentence);
    total += count;
  }
  if (kept.length === 0) {
    return text.split(/\s+/).filter(Boolean).slice(0, maxWords).join(" ").trim();
  }
  return kept.join("").trim();
}

/** Generate with backoff on 429/503 only; never auto-retry other errors. */
async function generateWithBackoff(
  model: ReturnType<ReturnType<typeof createAiProvider>["provider"]>,
  args: Omit<Parameters<typeof generateText>[0], "model"> & { maxTokens?: number },
): Promise<string> {
  const delays = [0, 1000, 2000, 4000];
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt]) await new Promise((r) => setTimeout(r, delays[attempt]));
    try {
      const result = await generateText({ ...args, model } as any);
      return result.text;
    } catch (err: any) {
      const status = Number(err?.status ?? err?.statusCode ?? 0);
      if ((status === 429 || status === 503) && attempt < delays.length - 1) continue;
      throw new Error("Lesson generation is unavailable. Please try again.");
    }
  }
  throw new Error("Lesson generation is unavailable. Please try again.");
}

const SECTION_TITLES = [
  "Introduction and why it matters",
  "Core concept 1 (with a real-life analogy)",
  "Core concept 2 (with an example)",
  "Core concept 3 (with an example)",
  "Worked scenario (step by step)",
  "Common mistakes and myths",
  "Summary, key terms, and a short practice idea (safe and legal only)",
];

/** Call 1 of the lesson pipeline: outline + metadata, no body text. */
export async function writeLessonOutline(
  ref: LessonRef,
  earlier?: { titles: string[]; takeaways: string[] },
): Promise<LessonOutline> {
  const entry = getCourse(ref.courseSlug);
  const course = entry?.course;
  const { provider, modelId } = createAiProvider();

  const earlierContext = earlier?.titles.length
    ? `\nEarlier lessons in this course (do NOT repeat their content): ${earlier.titles.join("; ")}.\nTheir key takeaways: ${earlier.takeaways.join("; ")}.`
    : "";

  const system = `You are the lead curriculum author for the PhishGuard Cyber Academy.
Produce an OUTLINE ONLY for a lesson for complete beginners.
The finished lesson will be 1,500-2,000 words in total (8-15 minutes at 150 wpm).
Each of the 7 sections will be a 200-280 word teaching section.
Rules:
- Exactly 7 sections in this order: ${SECTION_TITLES.join(" | ")}.
- Each section has a title and a one-line goal (max 20 words).
- Explain every technical term simply; use plain English before terminology.
- Offensive topics must be framed as authorised testing and defence only.
- "narration" is a SHORT lesson summary (40-80 words), not the full lesson.
For the "Worked scenario" section, give step-by-step logic rules: each step states the situation, the decision, and why that decision is safe and authorised.
Respond ONLY with strict JSON of this shape:
{"sections":[{"title":"...","goal":"..."}],"objectives":["..."],"keyTakeaways":["..."],"glossary":[{"term":"...","definition":"..."}],"tools":["..."],"knowledgeCheck":[{"question":"...","options":["a","b","c","d"],"correctIndex":0,"explanation":"..."}],"narration":"..."}
Exactly 3 knowledgeCheck questions with 4 distinct options each.${earlierContext}`;
  const prompt = `Path: ${ref.pathTitle}\nCourse: ${ref.courseTitle} (${course?.level ?? "Beginner"})\nModule: ${ref.moduleTitle}\nLesson: ${ref.title}\nTools: ${(course?.tools ?? []).join(", ") || "none"}\nWrite the outline now.`;

  const text = await generateWithBackoff(provider(modelId), {
    system,
    prompt,
  });
  const parsed = extractJson(text);
  const sections = Array.isArray(parsed.sections)
    ? parsed.sections.slice(0, 7).map((s: any, i: number) => ({
        title: String(s?.title ?? SECTION_TITLES[i] ?? `Section ${i + 1}`).slice(0, 200),
        goal: String(s?.goal ?? "").slice(0, 300),
      }))
    : SECTION_TITLES.map((title, i) => ({ title, goal: `Teach ${title} simply` }));
  if (sections.length < 7) throw new Error("Lesson outline could not be created.");

  return {
    sections,
    objectives: asStringArray(parsed.objectives, 6),
    keyTakeaways: asStringArray(parsed.keyTakeaways, 8),
    glossary: (Array.isArray(parsed.glossary) ? parsed.glossary : [])
      .map((g: any) => ({ term: String(g?.term ?? "").trim(), definition: String(g?.definition ?? "").trim() }))
      .filter((g: GlossaryTerm) => g.term && g.definition)
      .slice(0, 12),
    tools: asStringArray(parsed.tools, 10),
    knowledgeCheck: shuffleKnowledgeCheck(
      (Array.isArray(parsed.knowledgeCheck) ? parsed.knowledgeCheck : [])
        .map((q: any) => {
          const options = asStringArray(q?.options, 4);
          if (options.length !== 4) return null;
          let idx = Math.round(Number(q?.correctIndex));
          if (!Number.isInteger(idx) || idx < 0 || idx > 3) idx = 0;
          return { question: String(q?.question ?? ""), options, correctIndex: idx, explanation: String(q?.explanation ?? "") };
        })
        .filter(Boolean)
        .slice(0, 3) as CheckQuestion[],
    ),
  } as LessonOutline & { narration?: string };
}

/** Call 2..8: one section, validated for length, max 2 regenerations. */
export async function writeLessonSection(
  ref: LessonRef,
  outline: LessonOutline,
  index: number,
  previousSummaries: string[],
): Promise<DraftSection> {
  const { provider, modelId } = createAiProvider();
  const allGoals = outline.sections.map((s, i) => `${i + 1}. ${s.title} — ${s.goal}`).join("\n");
  const previous = previousSummaries.length
    ? `Sections already written (do NOT repeat or contradict):\n${previousSummaries.map((s, i) => `- ${s}`).join("\n")}`
    : "No previous sections.";

  const system = `You are writing ONE section of a lesson for complete beginners.
Section ${index + 1} of ${outline.sections.length}: ${outline.sections[index]?.title ?? "Section"}
Goal: ${outline.sections[index]?.goal ?? ""}
Full outline:\n${allGoals}\n${previous}
Rules:
- Write 200-280 words of teaching content in plain English for complete beginners.
- Explain every technical term simply; use a real-life analogy or worked example where the goal asks for one.
- Every paragraph must add something new. Do not repeat facts from earlier sections or pad with filler.
- No markdown heading; just the section body. No code that enables attacking systems the learner does not own.
- Do not repeat facts from earlier sections.
Also respond with a one-line summary (max 200 chars) of what you taught.
Respond ONLY with JSON: {"text":"<section body>","summary":"<one line>"}`;

  let last: DraftSection | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const text = await generateWithBackoff(provider(modelId), {
      system,
      prompt: `Write section ${index + 1} now. Attempt ${attempt + 1}.`,
      // AI SDK v6 uses maxOutputTokens; keep both so short sections are not
      // cut off at the provider's default limit.
      maxTokens: 2048,
      maxOutputTokens: 2048,
    });
    const parsed = extractJson(text);
    let body = String(parsed.text ?? "").trim();
    let words = wordCount(body);
    // Models frequently overshoot the target slightly; trim at a sentence
    // boundary instead of rejecting an otherwise good section.
    if (words > SECTION_MAX + 80) {
      body = trimToWordLimit(body, SECTION_MAX);
      words = wordCount(body);
    }
    if (words >= SECTION_MIN && words <= SECTION_MAX + 80) {
      last = {
        index,
        text: body,
        summary: String(parsed.summary ?? "").slice(0, 200),
      };
      break;
    }
  }
  if (!last) throw new Error("A lesson section could not be written. Retry from this section.");
  return last;
}

/** Split a long script into <=3500-char pieces, preferring sentence boundaries. */
function chunkSpeechInput(script: string, maxChars = 3500): string[] {
  const chunks: string[] = [];
  let current = "";
  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = "";
  };
  for (const sentence of chunkBySentences(script)) {
    if (sentence.length > maxChars) {
      // A single oversized sentence: fall back to word boundaries.
      flush();
      let part = "";
      for (const word of sentence.split(/(\s+)/)) {
        if (part.length + word.length > maxChars && part.trim()) {
          chunks.push(part.trim());
          part = "";
        }
        part += word;
      }
      if (part.trim()) chunks.push(part.trim());
      continue;
    }
    if (current && current.length + sentence.length > maxChars) flush();
    current += sentence;
  }
  flush();
  return chunks;
}

/** Narrate a script with the configured text-to-speech model. Returns base64 mp3. */
export async function synthesizeNarration(script: string): Promise<string> {
  const { tts } = getAiConfig();
  const inputs = chunkSpeechInput(script);
  if (!inputs.length) inputs.push(script.slice(0, 3500));
  const parts: Uint8Array[] = [];
  for (const input of inputs) {
    const res = await fetch(tts.url, {
      method: "POST",
      headers: tts.headers,
      body: JSON.stringify({
        model: tts.model,
        voice: tts.voice,
        input,
        response_format: "mp3",
        instructions: "Speak like a warm, clear cybersecurity instructor. Steady pace, friendly tone.",
      }),
    });
    if (!res.ok) {
      const status = res.status;
      if (status === 429) throw new Error("Narration is busy right now. Try again in a moment.");
      if (status === 402) throw new Error("AI credits are exhausted. Add credits to keep narrating lessons.");
      throw new Error("Narration is unavailable right now.");
    }
    parts.push(new Uint8Array(await res.arrayBuffer()));
  }
  const totalLength = parts.reduce((sum, part) => sum + part.length, 0);
  const buffer = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    buffer.set(part, offset);
    offset += part.length;
  }
  let binary = "";
  for (let i = 0; i < buffer.length; i += 0x8000) {
    binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Generate a private 15-question module bank. Correct answers never leave the server. */
export async function generateModuleAssessment(
  courseSlug: string,
  moduleIndex: number,
): Promise<AssessmentBank> {
  const entry = getCourse(courseSlug);
  const module = entry?.course.modules[moduleIndex];
  if (!entry || !module) throw new Error("That module does not exist.");
  const lessonTitles = courseLessons(courseSlug)
    .filter((lesson) => lesson.moduleIndex === moduleIndex)
    .map((lesson) => lesson.title);
  const { provider, modelId } = createAiProvider();
  const { text } = await generateText({
    model: provider(modelId),
    system: `You create secure cybersecurity module assessments for a professional learning platform.
Return only JSON. Write exactly 15 scenario-based questions. Each question must have four distinct options,
one exact correctAnswer copied from options, and a concise explanation. Questions must test judgement and
defensive reasoning, not memorised definitions. Keep every option and answer safe and authorised.
Shape: {"questions":[{"id":"q1","scenario":"...","question":"...","options":["...","...","...","..."],"correctAnswer":"...","explanation":"..."}]}`,
    prompt: `Course: ${entry.course.title}\nModule ${moduleIndex + 1}: ${module.title}\nLessons: ${lessonTitles.join("; ")}\nCreate the assessment now.`,
  });
  const parsed = extractJson(text);
  const questions: AssessmentQuestion[] = Array.isArray(parsed.questions)
    ? parsed.questions
        .map((question: any, index: number) => {
          const options = asStringArray(question?.options, 4);
          const correctAnswer = String(question?.correctAnswer ?? "").trim();
          if (options.length !== 4 || !correctAnswer || !options.includes(correctAnswer) || !String(question?.question ?? "").trim())
            return null;
          return {
            id: String(question?.id || `q${index + 1}`),
            scenario: String(question?.scenario ?? "").trim(),
            question: String(question.question).trim(),
            options,
            correctAnswer,
            explanation: String(question?.explanation ?? "").trim(),
          };
        })
        .filter(Boolean)
        .slice(0, 15)
    : [];
  if (questions.length < 10) throw new Error("The module assessment could not be generated.");
  return { questions, questionCount: questions.length, passPercent: 80 };
}

export function lessonRefOrThrow(lessonId: string): LessonRef {
  const ref = getLessonRef(lessonId);
  if (!ref) throw new Error("That lesson does not exist.");
  return ref;
}
