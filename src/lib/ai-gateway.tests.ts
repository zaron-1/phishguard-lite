import { getAiConfig, isAiConfigured } from "./ai-gateway.server.ts";

const credentialNames = [
  "OPENAI_API_KEY",
  "LOVABLE_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "OPENAI_BASE_URL",
  "GEMINI_BASE_URL",
  "AI_MODEL",
  "OPENAI_MODEL",
  "GEMINI_MODEL",
] as const;
const saved = new Map(
  credentialNames.map((name) => [name, process.env[name]] as const),
);
let passed = 0;
let failed = 0;

function check(name: string, condition: boolean) {
  if (condition) {
    passed++;
    console.log(`PASS | ${name}`);
  } else {
    failed++;
    console.log(`FAIL | ${name}`);
  }
}

try {
  for (const name of credentialNames) delete process.env[name];
  check("no AI key reports not configured", !isAiConfigured());

  process.env.GOOGLE_GENERATIVE_AI_API_KEY = "test-gemini-key";
  check("Google Generative AI alias is recognized", isAiConfigured());
  check("Google key selects the Gemini provider", getAiConfig().kind === "gemini");

  process.env.GEMINI_API_KEY = "test-gemini-key";
  delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  check("GEMINI_API_KEY remains supported", isAiConfigured());

  process.env.OPENAI_API_KEY = "test-openai-key";
  process.env.OPENAI_BASE_URL =
    "https://generativelanguage.googleapis.com/v1beta/openai";
  process.env.AI_MODEL = "gpt-4o-mini";
  const geminiEndpoint = getAiConfig();
  check("Gemini endpoint selects the Gemini provider", geminiEndpoint.kind === "gemini");
  check("Gemini endpoint uses the Gemini key", geminiEndpoint.apiKey === "test-gemini-key");
  check("OpenAI model is not sent to Gemini", geminiEndpoint.model === "gemini-flash-lite-latest");

  process.env.AI_MODEL = "gemini-2.0-flash";
  check("Gemini model aliases are resolved", getAiConfig().model === "gemini-flash-lite-latest");

  process.env.AI_MODEL = "gpt-4o-mini";
  process.env.OPENAI_MODEL = "gemini-2.5-flash";
  check(
    "Gemini model setting is selected from OPENAI_MODEL",
    getAiConfig().model === "gemini-flash-lite-latest",
  );

  delete process.env.GEMINI_API_KEY;
  check("OpenAI key alone cannot configure a Gemini endpoint", !isAiConfigured());
  delete process.env.OPENAI_BASE_URL;
  process.env.OPENAI_MODEL = "gpt-4o-mini";
  check("standard OpenAI configuration remains supported", getAiConfig().kind === "openai-compatible");
} finally {
  for (const name of credentialNames) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

console.log(`\n${passed}/${passed + failed} AI gateway checks passed`);
process.exit(failed === 0 ? 0 : 1);
