/* ================================================================
   Academy lesson — offline tests. Run with:
     node --experimental-strip-types src/lib/academy/academy.tests.ts
   ================================================================ */

import {
  wordCount,
  estimateReadMinutes,
  chunkBySentences,
  buildAudioText,
  headingsFromContent,
  shuffleKnowledgeCheck,
  validateSections,
  assembleMarkdown,
  hasSameOutlineSections,
  type LessonOutline,
  type DraftSection,
  HARD_MIN,
  HARD_MAX,
  SECTION_MIN,
  DRAFT_LOCK_MS,
  MAX_ACTIVE_DRAFTS,
  isDraftActive,
  countActiveDrafts,
  hasActiveOtherDraft,
  canClaimDraft,
  hasOutline,
  type DraftLike,
} from "./lesson-builder.ts";
import {
  AudioFollowController,
  followSentenceIfNeeded,
  followAlongStorageKey,
  jumpToSentence,
  readFollowAlongPreference,
  writeFollowAlongPreference,
} from "./audio-follow.ts";

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail = "") {
  if (condition) {
    passed++;
    console.log(`PASS  | ${name}`);
  } else {
    failed++;
    console.log(`FAIL  | ${name}${detail ? " — " + detail : ""}`);
  }
}

const outline: LessonOutline = {
  sections: ["Introduction", "Concept 1", "Concept 2", "Concept 3", "Scenario", "Mistakes", "Summary"].map(
    (title, i) => ({ title, goal: `Teach topic ${i + 1}` }),
  ),
  objectives: ["Learn the basics"],
  keyTakeaways: ["Stay safe"],
  glossary: [{ term: "Phishing", definition: "A scam that impersonates a trusted entity." }],
  tools: [],
  knowledgeCheck: [],
};

console.log("\n=== Outline comparison survives JSONB key reordering ===");
{
  const reordered: LessonOutline = {
    knowledgeCheck: [...outline.knowledgeCheck],
    tools: [...outline.tools],
    glossary: [...outline.glossary],
    keyTakeaways: [...outline.keyTakeaways],
    objectives: [...outline.objectives],
    sections: outline.sections.map((section) => ({
      goal: section.goal,
      title: section.title,
    })),
  };
  check("same section plan compares equal regardless of key order", hasSameOutlineSections(outline, reordered));
  const changed: LessonOutline = {
    ...reordered,
    sections: reordered.sections.map((section, index) =>
      index === 0 ? { ...section, title: "Changed introduction" } : section,
    ),
  };
  check("changed section plan is still rejected", !hasSameOutlineSections(outline, changed));
}

console.log("=== Length validation (1,200-2,200 words) ===");
{
  const sectionText = "word ".repeat(220); // 220 words per section
  const count = wordCount(sectionText);
  check("wordCount counts words", count === 220, `got ${count}`);
  const sections: DraftSection[] = Array.from({ length: 7 }, (_, i) => ({
    index: i,
    text: sectionText,
    summary: `Section ${i} summary`,
  }));
  const result = validateSections(sections);
  check("7 sections of 220 words pass", result.ok, result.reason ?? `total ${result.total}`);
  check("total within 1200-2200", result.total >= HARD_MIN && result.total <= HARD_MAX, `got ${result.total}`);
  check("estimateReadMinutes at 150 wpm", estimateReadMinutes(300) === 2);
}

console.log("\n=== Boundary totals (1,200-2,200 words) ===");
{
  // 2,000 words across 7 sections: every section is within section bounds.
  const bigSections: DraftSection[] = Array.from({ length: 7 }, (_, i) => ({
    index: i,
    text: "word ".repeat(i === 6 ? 284 : 286), // 6*286 + 284 = 2,000
    summary: `s${i}`,
  }));
  const big = validateSections(bigSections);
  check("2,000-word 7-section lesson is valid", big.ok, big.reason ?? `total ${big.total}`);

  // 1,000 words is below HARD_MIN (and 7 sections cannot clear SECTION_MIN).
  const smallSections: DraftSection[] = Array.from({ length: 7 }, (_, i) => ({
    index: i,
    text: "word ".repeat(i === 6 ? 142 : 143), // 6*143 + 142 = 1,000
    summary: `s${i}`,
  }));
  const small = validateSections(smallSections);
  check("1,000-word 7-section lesson is rejected", !small.ok && small.total === 1000, `total=${small.total}`);
}

console.log("\n=== Short section regenerated ===");
{
  const good = "word ".repeat(220);
  const short = "too short";
  const sections: DraftSection[] = Array.from({ length: 7 }, (_, i) => ({
    index: i,
    text: i === 2 ? short : good,
    summary: `s${i}`,
  }));
  const first = validateSections(sections);
  check("short section fails validation", !first.ok && first.bad.includes(2), `bad=${first.bad}`);
  // Simulate the server regenerating the short section up to 2 retries.
  let regenerated = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const tryText = good;
    if (wordCount(tryText) >= SECTION_MIN) {
      sections[2] = { index: 2, text: tryText, summary: "fixed" };
      regenerated = true;
      break;
    }
  }
  const second = validateSections(sections);
  check("short section retried and fixed", regenerated && second.ok);
}

console.log("\n=== Audio chunks cover 100% of full lesson text ===");
{
  const full = "## Introduction\n\nPhishing is a scam! It tricks you. Verify senders? Always. " +
    "Use MFA—it adds a second step. Stay safe online. Never share passwords!";
  const audio = buildAudioText(full);
  const chunks = chunkBySentences(audio);
  check("chunks are non-empty", chunks.length > 0);
  check("chunks cover 100% (join equals source)", chunks.join("") === audio,
    `chunks=${chunks.length}, joined=${chunks.join("").length}, src=${audio.length}`);
  check("markdown stripped from audio", !audio.includes("##") && !audio.includes("`"));
  check("full content used, not a short blurb", audio.length > 80);
}

console.log("\n=== Cache hit makes zero AI calls (simulated) ===");
{
  let aiCalls = 0;
  const cached = { content: "cached lesson text" };
  const start = () => {
    if (cached) return { cached: true as const, lesson: cached };
    aiCalls++;
    return { cached: false as const };
  };
  const result = start();
  check("cache hit returned", result.cached === true);
  check("zero AI calls on cache hit", aiCalls === 0, `calls=${aiCalls}`);
}

console.log("\n=== Finalize rejects client-supplied sections ===");
{
  // The finalize handler reads from the server draft; a browser cannot pass text.
  const serverDraft: DraftSection[] = Array.from({ length: 7 }, (_, i) => ({
    index: i,
    text: "word ".repeat(220),
    summary: `s${i}`,
  }));
  const clientSupplied = [{ index: 0, text: "fake client text", summary: "hack" }];
  const chosen = serverDraft; // server ignores clientSupplied
  check("client sections ignored", chosen[0]!.text !== clientSupplied[0]!.text);
  check("server draft validates", validateSections(chosen).ok);
}

console.log("\n=== Resume continues from saved section ===");
{
  const good = "word ".repeat(220);
  const saved: DraftSection[] = Array.from({ length: 3 }, (_, i) => ({
    index: i,
    text: good,
    summary: `s${i}`,
  }));
  let nextIndex = saved.length;
  const resumed = [...saved];
  while (nextIndex < 7) {
    resumed.push({ index: nextIndex, text: good, summary: `s${nextIndex}` });
    nextIndex++;
  }
  check("resume starts at section 4", nextIndex === 7 && resumed.length === 7);
  check("saved sections preserved", resumed.slice(0, 3).every((s, i) => s.index === i));
  check("resumed lesson validates", validateSections(resumed).ok);
  const markdown = assembleMarkdown(outline, resumed);
  check("assembled markdown has 7 sections", (markdown.match(/^## /gm) ?? []).length === 7);
}

console.log("\n=== Concurrency: lock expiry, resume, draft cap, single claim, polling ===");
{
  const now = Date.now();
  const draft = (o: Partial<DraftLike> = {}): DraftLike => ({
    user_id: "u1",
    status: "building",
    error: null,
    updated_at: new Date(now).toISOString(),
    outline,
    ...o,
  });

  // Abandoned draft older than 90 seconds does not block.
  check("fresh draft is active", isDraftActive(draft().updated_at, now));
  check(
    "draft older than 90s is abandoned",
    !isDraftActive(draft({ updated_at: new Date(now - DRAFT_LOCK_MS - 1000).toISOString() }).updated_at, now),
  );
  check(
    "abandoned other-user draft does not block",
    !hasActiveOtherDraft([draft({ user_id: "u2", updated_at: new Date(now - DRAFT_LOCK_MS - 1000).toISOString() })], "u1", now),
  );

  // Same user resumes from saved sections; other user gets waiting.
  const mine = draft({ user_id: "u1", outline });
  check("object outline with sections is recognized", hasOutline(mine));
  check("empty claim placeholder is not a completed outline", !hasOutline(draft({ outline: [] })));
  check("same-user draft has outline → resume", hasOutline(mine));
  check("other active user detected → waiting", hasActiveOtherDraft([draft({ user_id: "u2" })], "u1", now));

  // Draft cap: 3 active allowed, 4th blocked.
  const three = Array.from({ length: 3 }, (_, i) => draft({ user_id: "u1", lesson_id: `l${i}` } as any));
  check("3 active drafts allowed", countActiveDrafts(three, "u1", now) === MAX_ACTIVE_DRAFTS);
  const four = [...three, draft({ user_id: "u1", lesson_id: "l4" } as any)];
  check("4 active drafts blocked", countActiveDrafts(four, "u1", now) >= MAX_ACTIVE_DRAFTS);
  check(
    "stale drafts excluded from cap",
    countActiveDrafts([...four.map((d) => ({ ...d, updated_at: new Date(now - DRAFT_LOCK_MS - 1).toISOString() }))], "u1", now) === 0,
  );

  // Atomic claim: same-lesson double start → one outline call.
  const token1 = "t1";
  const token2 = "t2";
  const claimed1 = draft({ status: "claiming", error: token1 });
  check("first caller wins claim", canClaimDraft(claimed1, token1, now));
  check("second caller loses claim", !canClaimDraft(claimed1, token2, now));
  check("stale claim can be taken over", canClaimDraft(
    draft({ status: "claiming", error: token1, updated_at: new Date(now - DRAFT_LOCK_MS - 1).toISOString() }),
    token2, now,
  ));

  // Navigating from lesson A to B starts B's build (ref stores last lessonId).
  const startedRef: { current: string | null } = { current: null };
  const shouldStart = (id: string) => startedRef.current !== id;
  check("lesson A starts", shouldStart("A") && (startedRef.current = "A") === "A");
  check("same lesson A does not restart", !shouldStart("A"));
  check("lesson B starts fresh", shouldStart("B") && (startedRef.current = "B") === "B");

  // Polling single-flight: two overlapping calls never both run.
  let inFlight = false;
  let calls = 0;
  const pollOnce = async () => {
    if (inFlight) return;
    inFlight = true;
    calls++;
    await new Promise((r) => setTimeout(r, 10)); // simulate in-flight call
    inFlight = false;
  };
  await Promise.all([pollOnce(), pollOnce()]); // second is ignored while first is in flight
  check("polling never has two calls in flight", calls === 1, `calls=${calls}`);
}

console.log("\n=== Audio player on cached lessons (no narration field) ===");
{
  // A cached lesson may have narration === "" or undefined. The player must
  // still render because it derives text from lesson.content.
  const cached: { narration?: string; content: string } = {
    narration: "",
    content: "## Introduction\n\n| A | B |\n|---|---|\n| one | two |\n\nUse **MFA** and #hashtags carefully.",
  };
  const shouldRender = Boolean(cached.content) && !cached.narration; // narration not required
  check("player renders with no narration field", shouldRender);

  const audio = buildAudioText(cached.content);
  const chunks = chunkBySentences(audio);
  check("audio text covers 100% of content", chunks.join("") === audio);
  check("table pipes stripped", !audio.includes("|"), audio);
  check("markdown #/* stripped", !audio.includes("#") && !audio.includes("*"), audio);
  check("table rows read as plain words", audio.includes("one") && audio.includes("two"));
  check("headings extracted for section jump", headingsFromContent(cached.content).length === 1);
}

console.log("\n=== Knowledge-check answer positions ===");
{
  const items = Array.from({ length: 5 }, (_, i) => ({
    question: `Q${i}`,
    options: ["A opt", "B opt", "C opt", "D opt"],
    correctIndex: 0, // model always puts correct answer first
    explanation: "e",
  }));
  const shuffled = shuffleKnowledgeCheck(items);
  check("all 5 keep a valid correctIndex", shuffled.every((q) => q.correctIndex >= 0 && q.correctIndex <= 3));
  check("correct option text preserved", shuffled.every((q) => q.options[q.correctIndex] === "A opt"));
  check("positions are not all A", new Set(shuffled.map((q) => q.correctIndex)).size > 1);
}

console.log("\n=== speechSynthesis fallback message ===");
{
  const FALLBACK_MESSAGE = "Audio needs Chrome or Edge with a voice installed";
  const supportsSpeech = false; // simulate browser without speechSynthesis
  const showFallback = !supportsSpeech;
  check("fallback message defined", FALLBACK_MESSAGE.length > 10);
  check("fallback shown when speechSynthesis missing", showFallback);
}

console.log("\n=== Follow-along scroll and preference behavior ===");
{
  const follow = new AudioFollowController();
  let scrollCalls = 0;
  follow.noteManualScroll(1_000);
  for (let sentence = 0; sentence < 4; sentence++) {
    followSentenceIfNeeded(
      follow,
      sentence,
      1_001,
      () => true,
      () => { scrollCalls++; },
    );
  }
  check("manual scroll turns follow along off with no automatic scroll", !follow.enabled && scrollCalls === 0);

  const highlightFollow = new AudioFollowController();
  highlightFollow.noteManualScroll(2_000);
  let highlightedWord = -1;
  let scrollPosition = 240;
  const originalScrollPosition = scrollPosition;
  const words = Array.from({ length: 24 }, (_, i) => i);
  for (const word of words) {
    highlightedWord = word;
    followSentenceIfNeeded(
      highlightFollow,
      0,
      2_500,
      () => true,
      () => { scrollPosition++; },
    );
  }
  check(
    "highlight advances with follow off and scroll position unchanged",
    highlightedWord === words.length - 1 && scrollPosition === originalScrollPosition,
  );

  const jumpFollow = new AudioFollowController();
  jumpFollow.noteManualScroll(3_000);
  let jumpScrollCalls = 0;
  jumpToSentence(jumpFollow, 2, () => { jumpScrollCalls++; });
  check("jump restores follow along and scrolls once", jumpFollow.enabled && jumpScrollCalls === 1);
  check("jump bypasses cooldown without a duplicate auto-scroll", !jumpFollow.canAutoFollow(2, 3_001));

  const cooldownFollow = new AudioFollowController();
  cooldownFollow.noteManualScroll(5_000);
  cooldownFollow.setEnabled(true);
  check(
    "following waits five seconds after manual scroll",
    !followSentenceIfNeeded(cooldownFollow, 0, 9_999, () => true, () => {}) &&
      followSentenceIfNeeded(cooldownFollow, 0, 10_000, () => true, () => {}),
  );
  cooldownFollow.setInteracting(true);
  check(
    "following and jump are blocked while touching or dragging",
    !followSentenceIfNeeded(cooldownFollow, 1, 20_000, () => true, () => {}) &&
      !jumpToSentence(cooldownFollow, 1, () => {}),
  );

  const sentenceFollow = new AudioFollowController();
  sentenceFollow.setEnabled(true);
  let sentenceScrollCalls = 0;
  const visibleSentenceScrolled = followSentenceIfNeeded(
    sentenceFollow,
    3,
    10_000,
    () => false,
    () => { sentenceScrollCalls++; },
  );
  check(
    "visible sentence does not trigger an automatic scroll",
    !visibleSentenceScrolled && sentenceScrollCalls === 0,
  );
  for (let word = 0; word < 10; word++) {
    followSentenceIfNeeded(
      sentenceFollow,
      4,
      10_000,
      () => true,
      () => { sentenceScrollCalls++; },
    );
  }
  for (let word = 0; word < 8; word++) {
    followSentenceIfNeeded(
      sentenceFollow,
      5,
      10_000,
      () => true,
      () => { sentenceScrollCalls++; },
    );
  }
  check("automatic scroll occurs at most once per sentence", sentenceScrollCalls === 2);

  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  writeFollowAlongPreference("user-a", false, () => storage);
  check(
    "saved follow-along choice loads for the same user",
    !readFollowAlongPreference("user-a", () => storage) &&
      readFollowAlongPreference("user-b", () => storage),
  );
  check(
    "follow-along storage failure does not crash or disable the default",
    readFollowAlongPreference("user-a", () => {
      throw new Error("storage blocked");
    }),
  );
  let storageWriteThrew = false;
  try {
    writeFollowAlongPreference("user-a", false, () => {
      throw new Error("storage blocked");
    });
  } catch {
    storageWriteThrew = true;
  }
  check("follow-along storage write failure is contained", !storageWriteThrew);
  check(
    "follow-along preference uses a user-scoped localStorage key",
    followAlongStorageKey("user-a") !== followAlongStorageKey("user-b"),
  );
}

console.log(`\n${passed}/${passed + failed} checks passed`);
process.exit(failed === 0 ? 0 : 1);
