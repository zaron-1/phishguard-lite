/**
 * One-time/sharded academy lesson builder.
 *
 * Usage (from repo root, secrets are read from .env via --env-file):
 *   node --env-file=.env --experimental-strip-types scripts/build-lessons.mjs --shard 0/6 --concurrency 2
 *
 * Idempotent: lessons already stored with content_version >= 4 and >= 1200
 * words are skipped. Shards are disjoint by lesson index.
 */
import { createClient } from "@supabase/supabase-js";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";

const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const shardArg = value("--shard");
const concurrency = Math.max(1, Math.min(6, Number(value("--concurrency") ?? 2)));
const dryRun = args.includes("--dry-run");

const required = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "OPENAI_API_KEY"];
for (const key of required) {
  if (!process.env[key]) { console.error(`missing ${key}`); process.exit(1); }
}

const { ALL_LESSONS, getCourse } = await import("../src/lib/academy/catalog.ts");

let lessons = ALL_LESSONS;
const idArg = value("--ids");
if (idArg) {
  const ids = new Set(idArg.split(",").map((s) => s.trim()).filter(Boolean));
  lessons = lessons.filter((l) => ids.has(l.id));
} else if (shardArg) {
  const [si, st] = shardArg.split("/");
  const i = Number(si), total = Number(st);
  if (!Number.isInteger(i) || !Number.isInteger(total) || i < 0 || i >= total) {
    console.error("invalid shard"); process.exit(1);
  }
  lessons = lessons.filter((_, index) => index % total === i);
}
if (!lessons.length) { console.error("no lessons selected"); process.exit(1); }

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const provider = createOpenAICompatible({
  name: "openai-compatible",
  baseURL: (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, ""),
  apiKey: process.env.OPENAI_API_KEY,
});
const modelId = process.env.AI_MODEL ?? process.env.OPENAI_MODEL ?? "gpt-4o-mini";

const TITLES = [
  "Introduction and why it matters",
  "Core concept 1 (with a real-life analogy)",
  "Core concept 2 (with an example)",
  "Core concept 3 (with an example)",
  "Worked scenario (step by step)",
  "Common mistakes and myths",
  "Summary, key terms, and a short practice idea (safe and legal only)",
];

function wordCount(text) {
  const s = String(text ?? "").replace(/[#*`>|_~\[\]()]/g, " ").replace(/\s+/g, " ").trim();
  return s ? (s.match(/[A-Za-z0-9']+/g) ?? []).length : 0;
}
function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] ?? text : text;
  const start = raw.indexOf("{");
  if (start < 0) throw new Error("no JSON");
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < raw.length; i++) {
    const c = raw[i];
    if (inString) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return JSON.parse(raw.slice(start, i + 1)); }
  }
  throw new Error("no JSON");
}
async function generate(system, prompt, maxTokens = 2048) {
  const delays = [0, 2000, 5000, 10000, 20000, 30000];
  let last;
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt]) await new Promise((r) => setTimeout(r, delays[attempt] + Math.floor(Math.random() * 1000)));
    try {
      const result = await generateText({ model: provider(modelId), system, prompt, maxTokens, maxOutputTokens: maxTokens });
      return result.text;
    } catch (e) {
      last = e;
      const status = Number(e?.status ?? e?.statusCode ?? 0);
      const rateLimited = status === 429 || status === 503 || /too many requests|rate limit/i.test(String(e?.message ?? ""));
      if (rateLimited && attempt < delays.length - 1) continue;
      throw e;
    }
  }
  throw last ?? new Error("generation failed");
}

async function build(ref) {
  const entry = getCourse(ref.courseSlug);
  const course = entry?.course;
  const outlineSystem = `You are the lead curriculum author for the PhishGuard Cyber Academy.
Produce an OUTLINE ONLY for a lesson for complete beginners.
The finished lesson will be 1,500-2,000 words in total (8-15 minutes at 150 wpm).
Each of the 7 sections will be a 200-280 word teaching section.
Rules:
- Exactly 7 sections in this order: ${TITLES.join(" | ")}.
- Each section has a title and a one-line goal (max 20 words).
- Explain every technical term simply; use plain English before terminology.
- Offensive topics must be framed as authorised testing and defence only.
Respond ONLY with strict JSON: {"sections":[{"title":"...","goal":"..."}],"objectives":["..."],"keyTakeaways":["..."],"glossary":[{"term":"...","definition":"..."}],"tools":["..."],"knowledgeCheck":[{"question":"...","options":["a","b","c","d"],"correctIndex":0,"explanation":"..."}]}
Exactly 3 knowledgeCheck questions with 4 distinct options each.`;
  const outlinePrompt = `Path: ${ref.pathTitle}\nCourse: ${ref.courseTitle} (${course?.level ?? "Beginner"})\nModule: ${ref.moduleTitle}\nLesson: ${ref.title}\nTools: ${(course?.tools ?? []).join(", ") || "none"}\nWrite the outline now.`;
  let parsed = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { parsed = extractJson(await generate(outlineSystem, outlinePrompt)); break; }
    catch (e) { if (attempt === 2) throw e; }
  }
  const sections = (Array.isArray(parsed.sections) ? parsed.sections.slice(0, 7) : []).map((s, i) => ({
    title: String(s?.title ?? TITLES[i] ?? `Section ${i + 1}`).slice(0, 200),
    goal: String(s?.goal ?? "").slice(0, 300),
  }));
  if (sections.length < 7) throw new Error("outline too short");
  const outline = {
    sections,
    objectives: Array.isArray(parsed.objectives) ? parsed.objectives.slice(0, 6).map(String) : [],
    keyTakeaways: Array.isArray(parsed.keyTakeaways) ? parsed.keyTakeaways.slice(0, 8).map(String) : [],
    glossary: (Array.isArray(parsed.glossary) ? parsed.glossary : []).slice(0, 12).map((g) => ({ term: String(g?.term ?? "").trim(), definition: String(g?.definition ?? "").trim() })).filter((g) => g.term && g.definition),
    tools: Array.isArray(parsed.tools) ? parsed.tools.slice(0, 10).map(String) : [],
    knowledgeCheck: (Array.isArray(parsed.knowledgeCheck) ? parsed.knowledgeCheck : []).slice(0, 3).map((q) => {
      const options = Array.isArray(q?.options) ? q.options.slice(0, 4).map(String) : [];
      let correctIndex = Number(q?.correctIndex) | 0;
      if (options.length !== 4) return null;
      if (correctIndex < 0 || correctIndex > 3) correctIndex = 0;
      return { question: String(q?.question ?? ""), options, correctIndex, explanation: String(q?.explanation ?? "") };
    }).filter(Boolean),
  };

  const previous = [];
  const drafts = [];
  for (let i = 0; i < 7; i++) {
    const system = `You are writing ONE section of a lesson for complete beginners.
Section ${i + 1} of 7: ${outline.sections[i]?.title ?? "Section"}
Goal: ${outline.sections[i]?.goal ?? ""}
Full outline:\n${outline.sections.map((s, j) => `${j + 1}. ${s.title} — ${s.goal}`).join("\n")}
${previous.length ? `Sections already written (do NOT repeat):\n${previous.map((s) => `- ${s}`).join("\n")}` : "No previous sections."}
Rules:
- Write 200-280 words of teaching content in plain English.
- Explain every technical term simply; use a real-life analogy or worked example where the goal asks for one.
- No markdown heading; just the section body. No code that enables attacking systems the learner does not own.
Respond ONLY with JSON: {"text":"<section body>","summary":"<one line>"}`;
    let text = "";
    let summary = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const out = extractJson(await generate(system, `Write section ${i + 1} now. Attempt ${attempt + 1}.`));
        text = String(out.text ?? "").trim();
        summary = String(out.summary ?? "").slice(0, 200);
        const words = wordCount(text);
        if (words >= 200 && words <= 360) break;
      } catch (e) {
        if (attempt === 2) throw e;
      }
    }
    if (wordCount(text) < 200) throw new Error(`section ${i + 1} too short`);
    drafts.push({ index: i, text, summary });
    previous.push(summary);
  }
  const content = drafts
    .sort((a, b) => a.index - b.index)
    .map((d) => `## ${outline.sections[d.index]?.title ?? `Section ${d.index + 1}`}\n\n${d.text.replace(/^#{1,6}\s*.*$/m, "").trim()}`)
    .join("\n\n");
  const total = wordCount(content);
  if (total < 1200 || total > 2200) throw new Error(`total ${total} words outside limits`);

  if (dryRun) return total;
  const { error } = await db.from("academy_lessons").upsert({
    lesson_id: ref.id,
    course_slug: ref.courseSlug,
    path_slug: ref.pathSlug,
    title: ref.title,
    content,
    objectives: outline.objectives,
    key_takeaways: outline.keyTakeaways,
    glossary: outline.glossary,
    tools: outline.tools,
    knowledge_check: outline.knowledgeCheck,
    narration: "",
    content_version: 4,
  }, { onConflict: "lesson_id" });
  if (error) throw new Error(`upsert: ${error.code ?? "failed"}`);
  return total;
}

const { data: existing, error: readError } = await db.from("academy_lessons").select("lesson_id, content_version, content");
if (readError && !dryRun) { console.error(`read failed: ${readError.code ?? "failed"}`); process.exit(1); }
const done = new Set((existing ?? []).filter((r) => (r.content_version ?? 1) >= 4 && wordCount(r.content) >= 1200).map((r) => r.lesson_id));
const pending = lessons.filter((l) => !done.has(l.id));
console.log(`shard selected=${lessons.length} pending=${pending.length}`);

let ok = 0, fail = 0;
let cursor = 0;
await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, async () => {
  while (cursor < pending.length) {
    const ref = pending[cursor++];
    try {
      const words = await build(ref);
      ok++;
      console.log(`OK ${ref.id} ${words}`);
    } catch (e) {
      fail++;
      console.error(`FAIL ${ref.id} ${String(e?.message ?? e).slice(0, 120)}`);
    }
  }
}));
console.log(`DONE ok=${ok} fail=${fail}`);
