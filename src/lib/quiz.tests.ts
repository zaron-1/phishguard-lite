/* ================================================================
   Quiz analyzer — offline tests. Run with:
     node --experimental-strip-types src/lib/quiz.tests.ts
   ================================================================ */

import {
  buildQuizBatch,
  dedupeQuestions,
  isValidQuizItem,
  normalizeQuestionText,
  parseQuizModelText,
  explanationSupportsOption,
  spreadBatchPositions,
  type QuizQuestion,
} from "./quiz.functions.ts";
import { QUIZ_BANK, type Difficulty } from "./quiz.bank.ts";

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

const q = (
  question: string,
  correctIndex = 0,
  options = ["A first answer", "B second answer", "C third answer", "D fourth answer"],
): QuizQuestion => ({
  question,
  options: options as QuizQuestion["options"],
  correctIndex,
  correctAnswer: options[correctIndex],
  explanation: `${options[correctIndex]} is the correct choice here.`,
  difficulty: "Beginner",
});

console.log("=== JSON validation ===");
{
  const valid = JSON.stringify({
    questions: [
      {
        question: "What is MFA?",
        options: ["A second factor", "A longer password", "A firewall", "A backup"],
        correctIndex: 0,
        correctAnswer: "A second factor",
        explanation: "A second factor is required after the password.",
      },
    ],
  });
  check("valid item parsed", parseQuizModelText(valid).length === 1);

  const badCount = JSON.stringify({
    questions: [
      {
        question: "Wrong count",
        options: ["a", "b", "c"],
        correctIndex: 0,
        correctAnswer: "a",
        explanation: "a is right.",
      },
    ],
  });
  check("rejects 3 options", parseQuizModelText(badCount).length === 0);

  const badIndex = JSON.stringify({
    questions: [
      {
        question: "Bad index",
        options: ["a", "b", "c", "d"],
        correctIndex: 9,
        correctAnswer: "a",
        explanation: "a is right.",
      },
    ],
  });
  check("rejects out-of-range correctIndex", parseQuizModelText(badIndex).length === 0);

  const badAnswer = JSON.stringify({
    questions: [
      {
        question: "Mismatched answer key",
        options: ["a", "b", "c", "d"],
        correctIndex: 1,
        correctAnswer: "a",
        explanation: "b is right.",
      },
    ],
  });
  check("rejects correctAnswer != options[correctIndex]", parseQuizModelText(badAnswer).length === 0);

  check(
    "isValidQuizItem rejects non-string options",
    !isValidQuizItem({
      question: "Q", options: ["a", 2, "c", "d"], correctIndex: 0,
      correctAnswer: "a", explanation: "e", difficulty: "Beginner",
    }),
  );
}

console.log("\n=== Explanation soft warning ===");
check(
  "explanation not mentioning correct option is detected",
  !explanationSupportsOption("Verify the sender through another channel", "Delete it without opening"),
);
check(
  "supporting explanation is detected",
  explanationSupportsOption("A second factor is needed after your password.", "A second factor"),
);

console.log("\n=== Dedupe ===");
{
  const out = dedupeQuestions([q("What is phishing?"), q("what is phishing?")], []);
  check("dedupes normalized question text", out.length === 1, `got ${out.length}`);
  const out2 = dedupeQuestions([q("What is MFA?"), q("What is XSS?")], ["what is mfa?"]);
  check("dedupes against seen list", out2.length === 1 && out2[0]!.question === "What is XSS?");
  check("normalize collapses punctuation/case", normalizeQuestionText("  What's Phishing?! ") === "what s phishing");
}

console.log("\n=== Fallback when AI fails ===");
{
  const result = await buildQuizBatch(
    { difficulty: "Beginner", recentQuestions: [] },
    {
      generateText: async () => {
        throw new Error("simulated 404 (no key logged)");
      },
    },
  );
  check("uses fallback bank", result.usedFallback === true);
  check("returns 5 questions", result.questions.length === 5, `got ${result.questions.length}`);
  check(
    "all 5 have 4 options and valid correctIndex",
    result.questions.every(
      (x) => x.options.length === 4 && x.correctIndex >= 0 && x.correctIndex <= 3,
    ),
  );
  const firstQuestion = result.questions[0]!.question;
  const second = await buildQuizBatch(
    { difficulty: "Beginner", recentQuestions: [firstQuestion] },
    { generateText: async () => { throw new Error("fail"); } },
  );
  check(
    "fallback excludes recent questions",
    !second.questions.some((x) => x.question === firstQuestion),
  );
}

console.log("\n=== Offline bank integrity (90 questions) ===");
{
  for (const level of ["Beginner", "Intermediate", "Advanced"] as Difficulty[]) {
    const bank = QUIZ_BANK[level];
    check(`${level}: 30 questions`, bank.length === 30, `got ${bank.length}`);
    check(
      `${level}: every item has exactly 4 options`,
      bank.every((item) => item.options.length === 4),
    );
    check(
      `${level}: every correct option exists in options`,
      bank.every((item) => item.options.includes(item.answer)),
    );
    // Soft warning only — logged, never a hard failure.
    const softWarnings = bank.filter(
      (item) => !explanationSupportsOption(item.explanation, item.answer),
    ).length;
    console.log(`        ${level}: ${softWarnings} soft explanation warning(s) (non-blocking)`);
    const keys = bank.map((item) => normalizeQuestionText(item.question));
    check(`${level}: no duplicate questions`, new Set(keys).size === keys.length);
  }
  const all = [...QUIZ_BANK.Beginner, ...QUIZ_BANK.Intermediate, ...QUIZ_BANK.Advanced];
  check("bank total is 90", all.length === 90, `got ${all.length}`);
}

console.log("\n=== Shuffle distribution (400 questions each) ===");
{
  const distribution = (items: QuizQuestion[]) => {
    const counts = [0, 0, 0, 0];
    for (const item of items) counts[item.correctIndex]!++;
    return counts.map((n) => (n / items.length) * 100);
  };
  const inRange = (pcts: number[]) => pcts.every((p) => p >= 15 && p <= 35);
  const keyValid = (items: QuizQuestion[]) =>
    items.every((item) => item.options[item.correctIndex] === item.correctAnswer);

  // Bank path: fail the AI call so the offline bank is used.
  const bankAll: QuizQuestion[] = [];
  for (let i = 0; i < 80; i++) {
    const r = await buildQuizBatch(
      { difficulty: "Beginner", recentQuestions: [] },
      { generateText: async () => { throw new Error("offline"); } },
    );
    bankAll.push(...r.questions);
  }
  const bankPcts = distribution(bankAll);
  check("bank: 400 questions", bankAll.length === 400, `got ${bankAll.length}`);
  check("bank: each position 15-35%", inRange(bankPcts), bankPcts.map((p) => p.toFixed(1) + "%").join(" "));
  check("bank: options[correctIndex] === correctAnswer", keyValid(bankAll));

  // AI path: model always returns correctIndex 1 (option B).
  const aiAll: QuizQuestion[] = [];
  for (let i = 0; i < 80; i++) {
    const raw = JSON.stringify({ questions: Array.from({ length: 5 }, (_, j) => ({
      question: `Q${i}-${j}`,
      options: ["opt-a", "opt-b", "opt-c", "opt-d"],
      correctIndex: 1,
      correctAnswer: "opt-b",
      explanation: "opt-b is the answer.",
    })) });
    const r = await buildQuizBatch(
      { difficulty: "Beginner", recentQuestions: [] },
      { generateText: async () => raw },
    );
    aiAll.push(...r.questions);
  }
  const aiPcts = distribution(aiAll);
  check("AI: 400 questions", aiAll.length === 400, `got ${aiAll.length}`);
  check("AI: each position 15-35%", inRange(aiPcts), aiPcts.map((p) => p.toFixed(1) + "%").join(" "));
  check("AI: options[correctIndex] === correctAnswer", keyValid(aiAll));

  // Batch spread: no single position occurs more than twice in a 5-question batch.
  let spreadOk = true;
  for (let i = 0; i < 100; i++) {
    const batch = Array.from({ length: 5 }, (_, j) => q(`S${i}-${j}`));
    const out = spreadBatchPositions(batch);
    const counts = [0, 0, 0, 0];
    for (const item of out) counts[item.correctIndex]!++;
    if (counts.some((c) => c > 2)) spreadOk = false;
  }
  check("spreadBatchPositions: max 2 per position", spreadOk);
}

console.log(`\n${passed}/${passed + failed} checks passed`);
process.exit(failed === 0 ? 0 : 1);
