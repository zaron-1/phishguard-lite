/* ================================================================
   Pure helpers for academy lessons. No server imports.
   ================================================================ */

export const TARGET_MIN = 1500;
export const TARGET_MAX = 2000;
export const HARD_MIN = 1200;
export const HARD_MAX = 2200;
export const SECTION_MIN = 200;
export const SECTION_MAX = 280;
export const WORDS_PER_MINUTE = 150;

/** A draft counts as "in progress" only if updated in the last 90 seconds. */
export const DRAFT_LOCK_MS = 90_000;
export function isDraftActive(updatedAt: string, now = Date.now()): boolean {
  const ts = Date.parse(updatedAt);
  if (!Number.isFinite(ts)) return false;
  return now - ts < DRAFT_LOCK_MS;
}

/** Max building drafts an active learner may have at once. */
export const MAX_ACTIVE_DRAFTS = 3;

export interface DraftLike {
  user_id: string;
  status: string;
  error: string | null;
  updated_at: string;
  outline?: unknown;
  sections?: unknown;
}

/** Count active building drafts for a user. */
export function countActiveDrafts(drafts: readonly DraftLike[], userId: string, now = Date.now()): number {
  return drafts.filter(
    (d) => d.user_id === userId && d.status === "building" && isDraftActive(d.updated_at, now),
  ).length;
}

/** Another user actively building the same lesson. */
export function hasActiveOtherDraft(drafts: readonly DraftLike[], userId: string, now = Date.now()): boolean {
  return drafts.some(
    (d) => d.user_id !== userId && d.status === "building" && isDraftActive(d.updated_at, now),
  );
}

/**
 * Only a fresh draft row owned by a different user may cause a wait.
 * No such row means nobody else holds a claim: never report "waiting".
 */
export function hasFreshOtherDraft(
  drafts: readonly DraftLike[],
  userId: string,
  now = Date.now(),
): boolean {
  return drafts.some((draft) => draft.user_id !== userId && isDraftActive(draft.updated_at, now));
}

/** Whether this caller owns the claim (fresh token) or may take over a stale one. */
export function canClaimDraft(draft: DraftLike, token: string, now = Date.now()): boolean {
  if (draft.status !== "claiming") return false;
  if (draft.error === token) return true;
  return !isDraftActive(draft.updated_at, now); // stale claim → take over
}

export function hasOutline(draft: DraftLike): boolean {
  if (!draft.outline || typeof draft.outline !== "object" || Array.isArray(draft.outline)) {
    return false;
  }
  const sections = (draft.outline as { sections?: unknown }).sections;
  return Array.isArray(sections) && sections.length > 0;
}

export interface OutlineSection {
  title: string;
  goal: string;
}

export interface LessonOutline {
  sections: OutlineSection[];
  objectives: string[];
  keyTakeaways: string[];
  glossary: Array<{ term: string; definition: string }>;
  tools: string[];
  knowledgeCheck: Array<{
    question: string;
    options: string[];
    correctIndex: number;
    explanation: string;
  }>;
}

/** Compare only the section plan used to generate lesson body text. */
export function hasSameOutlineSections(
  left: LessonOutline,
  right: LessonOutline,
): boolean {
  return left.sections.length === right.sections.length &&
    left.sections.every((section, index) =>
      section.title === right.sections[index]?.title &&
      section.goal === right.sections[index]?.goal,
    );
}

export interface DraftSection {
  index: number;
  text: string;
  summary: string;
}

/** Count human-readable words after stripping markdown syntax. */
export function wordCount(text: string): number {
  const stripped = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#*`>|_~\[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped) return 0;
  return (stripped.match(/[A-Za-z0-9']+/g) ?? []).length;
}

export function estimateReadMinutes(words: number): number {
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

/**
 * Split text into sentences, keeping every character so the chunks cover
 * 100% of the source. Sentence ends are . ! ? (with optional closing quote).
 */
export function chunkBySentences(text: string): string[] {
  if (!text) return [];
  const parts: string[] = [];
  const re = /[^.!?]+(?:[.!?]+["')\]]?|$)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match[0].trim()) parts.push(match[0]);
  }
  // Fallback guarantees full coverage even for unusual punctuation.
  if (parts.join("") !== text) {
    return text.length ? [text] : [];
  }
  return parts;
}

/** Strip markdown for spoken audio, built from the FULL lesson content. */
export function buildAudioText(content: string): string {
  return content
    .replace(/```[\s\S]*?```/g, " ")
    // Table separator rows (|---|---|) are dropped; real rows become plain sentences.
    .replace(/^\|[^\n]*\|?[ \t]*$/gm, (line) =>
      /^\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/.test(line) ? " " : line,
    )
    .replace(/[|#*`>|_~\[\]()]/g, " ") // pipes, hashes, stars, underscores, etc.
    .replace(/\s{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extract markdown headings for section-jump controls when no outline exists. */
export function headingsFromContent(content: string): string[] {
  const matches = content.match(/^#{1,6}\s+(.+)$/gm) ?? [];
  return matches.map((m) => m.replace(/^#{1,6}\s+/, "").trim()).filter(Boolean);
}

/** Fisher-Yates: shuffle options on a copy, recompute correctIndex from the answer text. */
export function shuffleKnowledgeCheck<T extends { options: string[]; correctIndex: number }>(
  items: T[],
  rand: () => number = Math.random,
): T[] {
  return items.map((item) => {
    const answer = item.options[item.correctIndex];
    const options = [...item.options];
    for (let i = options.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [options[i], options[j]] = [options[j]!, options[i]!];
    }
    let correctIndex = options.indexOf(answer ?? "");
    if (correctIndex < 0) correctIndex = 0;
    return { ...item, options, correctIndex };
  });
}

export interface Validation {
  ok: boolean;
  total: number;
  bad: number[];
  reason?: string;
}

/** Validate the exact sections the server stored in the draft. */
export function validateSections(sections: readonly DraftSection[]): Validation {
  const ordered = [...sections].sort((a, b) => a.index - b.index);
  const bad: number[] = [];
  let total = 0;
  for (const s of ordered) {
    const words = wordCount(s.text);
    total += words;
    if (words < SECTION_MIN || words > SECTION_MAX + 80) bad.push(s.index);
  }
  const ok = ordered.length >= 7 && ordered.length <= 8 && bad.length === 0 && total >= HARD_MIN && total <= HARD_MAX;
  return {
    ok,
    total,
    bad,
    reason: !ok
      ? `Sections must be 7-8 with ${SECTION_MIN}+ words each and total ${HARD_MIN}-${HARD_MAX} words (got ${ordered.length} sections, ${total} words).`
      : undefined,
  };
}

export function assembleMarkdown(outline: LessonOutline, sections: readonly DraftSection[]): string {
  const ordered = [...sections].sort((a, b) => a.index - b.index);
  return ordered
    .map((s) => {
      const title = outline.sections[s.index]?.title ?? `Section ${s.index + 1}`;
      const body = s.text.replace(/^#{1,6}\s*.*$/m, "").trim();
      return `## ${title}\n\n${body}`;
    })
    .join("\n\n");
}

/** Heading positions used by section-jump controls. */
export function sectionOffsets(outline: LessonOutline): Array<{ title: string; sectionIndex: number }> {
  return outline.sections.map((s, sectionIndex) => ({ title: s.title, sectionIndex }));
}
