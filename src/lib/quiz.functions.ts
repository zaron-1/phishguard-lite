import { createServerFn } from "@tanstack/react-start";
import { generateText } from "ai";
import { z } from "zod";

const QuizInput = z.object({
  difficulty: z.enum(["Beginner", "Intermediate", "Advanced"]),
});

export type QuizQuestion = {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  difficulty: "Beginner" | "Intermediate" | "Advanced";
};

function extractJson(text: string): any {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("No JSON found in model response");
  return JSON.parse(raw.slice(start, end + 1));
}

const TOPICS = [
  "phishing & social engineering",
  "malware & ransomware",
  "network security & firewalls",
  "cryptography & encryption",
  "authentication & passwords",
  "cloud security",
  "web application security",
  "incident response",
  "security frameworks & compliance",
  "mobile & IoT security",
];

/* Deterministic mock question used when no AI API key is configured.
   Ensures the quiz feature works end-to-end without an external AI provider. */
function mockQuizQuestion(difficulty: "Beginner" | "Intermediate" | "Advanced"): QuizQuestion {
  const banks: Record<string, QuizQuestion[]> = {
    Beginner: [
      {
        question: "What does phishing typically attempt to steal?",
        options: ["Credit card numbers only", "Login credentials and personal data", "Computer hardware", "Wi-Fi passwords only"],
        correctIndex: 1,
        explanation: "Phishing attacks trick users into revealing usernames, passwords, credit card details, and other sensitive information by pretending to be a trustworthy entity.",
        difficulty: "Beginner",
      },
      {
        question: "Which of the following is a strong password?",
        options: ["password123", "123456", "Tr0ub4dor&3", "qwerty"],
        correctIndex: 2,
        explanation: "Strong passwords mix upper/lowercase letters, numbers, and symbols, and avoid common dictionary words or simple sequences.",
        difficulty: "Beginner",
      },
      {
        question: "What should you do if you receive an unexpected email with an attachment?",
        options: ["Open it immediately", "Delete it without opening", "Forward it to everyone", "Save it to your desktop"],
        correctIndex: 1,
        explanation: "Unexpected attachments can contain malware. Verify the sender through another channel before opening anything suspicious.",
        difficulty: "Beginner",
      },
    ],
    Intermediate: [
      {
        question: "What is the primary purpose of multi-factor authentication (MFA)?",
        options: ["To make login slower", "To require multiple forms of verification before access", "To encrypt all files", "To block all internet traffic"],
        correctIndex: 1,
        explanation: "MFA requires two or more verification factors (something you know, have, or are) significantly reducing the risk of unauthorized access even if a password is compromised.",
        difficulty: "Intermediate",
      },
      {
        question: "Which HTTP header helps prevent clickjacking attacks?",
        options: ["Content-Type", "X-Frame-Options", "Cache-Control", "Accept-Language"],
        correctIndex: 1,
        explanation: "X-Frame-Options tells the browser whether to allow the page to be embedded in a frame, preventing clickjacking where malicious sites overlay invisible UI elements.",
        difficulty: "Intermediate",
      },
      {
        question: "What does a SQL injection attack target?",
        options: ["Client-side JavaScript", "Database queries", "DNS servers", "Email servers"],
        correctIndex: 1,
        explanation: "SQL injection inserts malicious SQL statements into input fields to manipulate or extract data from a backend database.",
        difficulty: "Intermediate",
      },
    ],
    Advanced: [
      {
        question: "What is the main goal of a homomorphic encryption scheme?",
        options: ["To compress data", "To compute on encrypted data without decrypting it first", "To hash passwords faster", "To generate digital signatures"],
        correctIndex: 1,
        explanation: "Homomorphic encryption allows calculations to be performed on ciphertext, producing an encrypted result that, when decrypted, matches the result of operations on the plaintext.",
        difficulty: "Advanced",
      },
      {
        question: "Which vulnerability allows an attacker to execute arbitrary code by overflowing a memory buffer?",
        options: ["Cross-site scripting", "Buffer overflow", "Man-in-the-middle", "Phishing"],
        correctIndex: 1,
        explanation: "A buffer overflow occurs when more data is written to a fixed-length memory block than it can hold, potentially overwriting adjacent memory and enabling arbitrary code execution.",
        difficulty: "Advanced",
      },
      {
        question: "What is perfect forward secrecy in TLS?",
        options: ["All traffic uses the same key", "Session keys are not compromised if the long-term private key is later compromised", "No encryption is used", "Only the server authenticates"],
        correctIndex: 1,
        explanation: "PFS ensures that session keys are ephemeral, so compromise of the server's long-term private key does not allow decryption of past recorded sessions.",
        difficulty: "Advanced",
      },
    ],
  };

  const bank = banks[difficulty];
  const idx = Math.floor(Date.now() / 1000) % bank.length;
  return bank[idx];
}

export const generateQuizQuestion = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => QuizInput.parse(input))
  .handler(async ({ data }): Promise<QuizQuestion> => {
    // Try real AI first; fall back to deterministic mock if not configured.
    try {
      const { createAiProvider } = await import("./ai-gateway.server");
      const { provider, modelId } = createAiProvider();
      const model = provider(modelId);

      const topic = TOPICS[Math.floor(Math.random() * TOPICS.length)];
      const nonce = Math.random().toString(36).slice(2, 10);

      const system = `You are a cybersecurity quiz generator. Create ONE unique multiple-choice question.
Difficulty: ${data.difficulty}.
Topic focus: ${topic}.
The question must be original and not generic. Provide exactly 4 plausible answer options with only one correct.
Respond ONLY with a JSON object of this exact shape (no prose):
{
  "question": "<the question text>",
  "options": ["<option A>", "<option B>", "<option C>", "<option D>"],
  "correctIndex": <integer 0-3>,
  "explanation": "<2-4 sentence explanation of why the correct answer is right>"
}`;

      const { text } = await generateText({
        model,
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content: `Generate a fresh ${data.difficulty} cybersecurity question. Uniqueness token: ${nonce}.`,
          },
        ],
      });
      const parsed = extractJson(text);

      const options = Array.isArray(parsed.options)
        ? parsed.options.map((o: unknown) => String(o)).slice(0, 4)
        : [];
      if (options.length !== 4) throw new Error("Invalid question generated. Please try again.");

      let correctIndex = Math.round(Number(parsed.correctIndex));
      if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) correctIndex = 0;

      return {
        question: String(parsed.question ?? ""),
        options,
        correctIndex,
        explanation: String(parsed.explanation ?? ""),
        difficulty: data.difficulty,
      };
    } catch (aiErr) {
      console.warn("AI quiz unavailable, using mock fallback:", aiErr.message);
      return mockQuizQuestion(data.difficulty);
    }
  });
