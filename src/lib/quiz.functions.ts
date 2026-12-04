import { createServerFn } from "@tanstack/react-start";
import { generateText } from "ai";
import { z } from "zod";
import { QUIZ_BANK, shuffled, type Difficulty, type BankQuestion } from "./quiz.bank.ts";
import { requireSupabaseAuth } from "../integrations/supabase/auth-middleware.ts";

export type { Difficulty };
export type { QuizQuestion } from "./quiz.types.ts";
import type { QuizQuestion } from "./quiz.types.ts";

const DIFFICULTIES = ["Beginner", "Intermediate", "Advanced"] as const;

const QuizInput = z.object({
  difficulty: z.enum(DIFFICULTIES),
  recentQuestions: z.array(z.string().max(300)).max(20).default([]),
});

export interface QuizBatch {
  questions: QuizQuestion[];
  usedFallback: boolean;
}

export interface QuizBatchDeps {
  /** Injectable for offline tests. Returns raw model text. */
  generateText?: (system: string, user: string, modelId: string) => Promise<string>;
}

const AI_TIMEOUT_MS = 10_000;

/* ================================================================
   Normalization / validation helpers (exported for tests)
   ================================================================ */

export function normalizeQuestionText(q: string): string {
  return q
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Soft signal only — a warning, never a hard validation rule. */
export function explanationSupportsOption(explanation: string, option: string): boolean {
  const stopwords = new Set([
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
    "has", "have", "had", "not", "but", "you", "your", "its", "into", "than",
    "then", "when", "what", "which", "they", "them", "their", "about", "only",
    "more", "most", "some", "any", "all", "can", "will", "would", "should",
    "could", "does", "did", "how", "why", "who", "were", "been", "being",
  ]);
  const tokens = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !stopwords.has(w));
  const options = new Set(tokens(option));
  if (options.size === 0) return true;
  return tokens(explanation).some((w) => options.has(w));
}

export function isValidQuizItem(value: unknown): value is QuizQuestion {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.question !== "string" || v.question.trim().length === 0) return false;
  if (typeof v.explanation !== "string" || v.explanation.trim().length === 0) return false;
  if (!Array.isArray(v.options) || v.options.length !== 4) return false;
  if (v.options.some((o) => typeof o !== "string" || o.trim().length === 0)) return false;
  if (!Number.isInteger(v.correctIndex)) return false;
  const idx = v.correctIndex as number;
  if (idx < 0 || idx > 3) return false;
  // New requirement: the model must state the exact correct answer text.
  if (typeof v.correctAnswer !== "string" || v.correctAnswer.trim().length === 0) return false;
  if (v.correctAnswer.trim() !== (v.options as string[])[idx]!.trim()) return false;
  return true;
}

export function dedupeQuestions(
  items: QuizQuestion[],
  seen: readonly string[],
): QuizQuestion[] {
  const seenSet = new Set(seen.map(normalizeQuestionText));
  const out: QuizQuestion[] = [];
  for (const item of items) {
    const key = normalizeQuestionText(item.question);
    if (!key || seenSet.has(key)) continue;
    seenSet.add(key);
    out.push(item);
  }
  return out;
}

export function randomizeOptions(q: QuizQuestion, rand: () => number = Math.random): QuizQuestion {
  const options = [...q.options] as string[];
  for (let i = options.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [options[i], options[j]] = [options[j]!, options[i]!];
  }
  // Derive the position from the authoritative answer text, never the old index.
  const correctIndex = options.indexOf(q.correctAnswer ?? "");
  return {
    ...q,
    options: options as QuizQuestion["options"],
    correctIndex: correctIndex === -1 ? 0 : correctIndex,
  };
}

/** Reshuffle items until no correct position occurs more than twice in a batch. */
export function spreadBatchPositions(
  items: QuizQuestion[],
  rand: () => number = Math.random,
): QuizQuestion[] {
  const out = items.map((q) => randomizeOptions(q, rand));
  const overRepresented = () => {
    const counts = [0, 0, 0, 0];
    for (const q of out) counts[q.correctIndex]!++;
    return counts.some((c) => c > 2);
  };
  let attempts = 0;
  while (overRepresented() && attempts < 20) {
    const counts = [0, 0, 0, 0];
    for (const q of out) counts[q.correctIndex]!++;
    for (let i = 0; i < out.length; i++) {
      if (counts[out[i]!.correctIndex]! > 2) out[i] = randomizeOptions(out[i]!, rand);
    }
    attempts++;
  }
  return out;
}

function extractJson(text: string): any {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] ?? text : text;
  const arrayStart = raw.indexOf("[");
  const objectStart = raw.indexOf("{");
  const start = arrayStart !== -1 && (objectStart === -1 || arrayStart < objectStart) ? arrayStart : objectStart;
  const end = raw.lastIndexOf("]") > raw.lastIndexOf("}") ? raw.lastIndexOf("]") : raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Parse a model response into validated questions; malformed items are dropped. */
export function parseQuizModelText(text: string): QuizQuestion[] {
  const parsed = extractJson(text);
  if (!parsed) return [];
  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.questions)
      ? parsed.questions
      : [];
  const out: QuizQuestion[] = [];
  for (const item of list) {
    if (!isValidQuizItem(item)) continue;
    const v = item as Record<string, unknown>;
    out.push({
      question: (v.question as string).trim(),
      options: (v.options as string[]).map((o) => o.trim()) as [string, string, string, string],
      correctAnswer: (v.correctAnswer as string).trim(),
      // Index is recomputed from correctAnswer inside randomizeOptions.
      correctIndex: 0,
      explanation: (v.explanation as string).trim(),
      difficulty: (v.difficulty as Difficulty) ?? "Beginner",
    });
  }
  return out.map((q) => randomizeOptions(q));
}

/* ================================================================
   Prompts
   ================================================================ */

const LEVEL_GUIDANCE: Record<Difficulty, string> = {
  Beginner: "everyday personal safety and spotting obvious scams",
  Intermediate: "practical defenses and common attack patterns",
  Advanced: "deep technical scenarios and security architecture",
};

const TOPICS = [
  "phishing", "passwords", "malware", "networking", "social engineering",
  "encryption", "web security", "privacy", "MFA", "Wi-Fi safety",
  "email security", "mobile security", "cloud security", "incident response",
];

function buildSystem(difficulty: Difficulty, recentQuestions: string[]): string {
  const topic = TOPICS[Math.floor(Math.random() * TOPICS.length)]!;
  const recent = recentQuestions.length
    ? `\nDo NOT repeat these questions or their topics (already asked):\n${recentQuestions.map((q) => `- ${q}`).join("\n")}`
    : "";
  return `You are a cybersecurity quiz generator. Generate exactly 5 distinct multiple-choice questions.
Difficulty: ${difficulty}. Focus: ${LEVEL_GUIDANCE[difficulty]}. Topic rotation: ${topic}.${recent}

CRITICAL ANSWER-KEY RULES:
- Write 4 options where EXACTLY ONE is clearly the best answer; the other 3 are plausible but clearly wrong.
- "correctAnswer" MUST be the exact text of "options[correctIndex]" — character-for-character.
- Write the explanation specifically about the option at correctIndex so it supports that answer.
- Do not mention facts in the explanation that no option contains.
- Vary the position of the correct answer across the 5 questions.

Respond ONLY with strict JSON:
{"questions":[
  {"question":"<text>","options":["<a>","<b>","<c>","<d>"],"correctIndex":0-3,"correctAnswer":"<exact text of options[correctIndex]>","explanation":"<1-2 sentences>"}
]}`;
}

/* ================================================================
   AI call with timeout + retry + secondary model
   ================================================================ */

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`AI call timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function callModel(
  system: string,
  user: string,
  modelId: string,
  injection: QuizBatchDeps["generateText"],
): Promise<string> {
  if (injection) return withTimeout(injection(system, user, modelId), AI_TIMEOUT_MS);

  const { createAiProvider } = await import("./ai-gateway.server.ts");
  const { provider } = createAiProvider();
  const model = provider(modelId);
  const result = await withTimeout(
    generateText({
      model,
      system,
      messages: [{ role: "user", content: user }],
    }),
    AI_TIMEOUT_MS,
  );
  return result.text;
}

async function tryGenerate(
  system: string,
  user: string,
  injection: QuizBatchDeps["generateText"],
): Promise<QuizQuestion[] | null> {
  const { getAiConfig } = await import("./ai-gateway.server.ts");
  const primary = injection ? "injected" : getAiConfig().model;
  const candidates = [primary];
  if (primary !== "gemini-3.1-flash-lite") candidates.push("gemini-3.1-flash-lite");

  for (const modelId of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await callModel(system, user, modelId, injection);
        const items = parseQuizModelText(raw);
        if (items.length > 0) return items;
      } catch {
        // Never log the API key or raw error text.
      }
    }
  }
  return null;
}

/* ================================================================
   Fallback bank
   ================================================================ */

function fallbackQuestions(
  difficulty: Difficulty,
  recentQuestions: string[],
  count: number,
): QuizQuestion[] {
  const seen = recentQuestions.map(normalizeQuestionText);
  const bank = shuffled(QUIZ_BANK[difficulty]).filter(
    (q) => !seen.includes(normalizeQuestionText(q.question)),
  );
  const source: BankQuestion[] = bank.length >= count ? bank : shuffled(QUIZ_BANK[difficulty]);
  return source.slice(0, count).map((q) =>
    randomizeOptions({
      question: q.question,
      options: q.options,
      correctAnswer: q.answer,
      correctIndex: 0,
      explanation: q.explanation,
      difficulty,
    }),
  );
}

/* ================================================================
   Core builder (testable)
   ================================================================ */

export async function buildQuizBatch(
  input: { difficulty: Difficulty; recentQuestions: string[] },
  deps: QuizBatchDeps = {},
): Promise<QuizBatch> {
  const system = buildSystem(input.difficulty, input.recentQuestions);
  const user = `Generate 5 fresh ${input.difficulty} cybersecurity questions. Uniqueness token: ${Math.random().toString(36).slice(2, 10)}.`;

  const softWarnings = (items: QuizQuestion[]) =>
    items.filter((q) => !explanationSupportsOption(q.explanation, q.options[q.correctIndex]!)).length;

  try {
    const aiItems = await tryGenerate(system, user, deps.generateText);
    if (aiItems) {
      const fresh = dedupeQuestions(aiItems, input.recentQuestions).slice(0, 5);
      if (fresh.length > 0) {
        const dropped = aiItems.length - fresh.length;
        const warned = softWarnings(fresh);
        console.info(`[quiz] batch: ${aiItems.length} generated, ${dropped} dropped (invalid/duplicate), ${warned} explanation warnings`);
        return { questions: spreadBatchPositions(fresh), usedFallback: false };
      }
    }
  } catch {
    // fall through to offline bank; do not log internal error text
  }

  const bankItems = fallbackQuestions(input.difficulty, input.recentQuestions, 5);
  console.info(`[quiz] batch: using offline practice bank (${bankItems.length} items), 0 generated`);
  return { questions: spreadBatchPositions(bankItems), usedFallback: true };
}

/* ================================================================
   Server function (auth + validated input)
   ================================================================ */

export const generateQuizBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => QuizInput.parse(input))
  .handler(async ({ data }): Promise<QuizBatch> => {
    return buildQuizBatch({
      difficulty: data.difficulty,
      recentQuestions: data.recentQuestions ?? [],
    });
  });
