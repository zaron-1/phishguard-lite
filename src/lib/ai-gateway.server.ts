import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
const DEFAULT_OPENAI_TTS_MODEL = "gpt-4o-mini-tts";

const DEFAULT_LOVABLE_BASE_URL = "https://ai.gateway.lovable.dev/v1";
const DEFAULT_LOVABLE_MODEL = "google/gemini-3-flash-preview";
const DEFAULT_LOVABLE_TTS_MODEL = "openai/gpt-4o-mini-tts";

const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
const DEFAULT_GEMINI_MODEL = "gemini-2.0-flash";

export type AiProviderKind = "openai-compatible" | "lovable";

export type AiTtsConfig = {
  url: string;
  headers: Record<string, string>;
  model: string;
  voice: string;
};

export type AiConfig = {
  kind: AiProviderKind;
  apiKey: string;
  baseURL: string;
  model: string;
  headers: Record<string, string>;
  tts: AiTtsConfig;
};

function env(...names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

/**
 * Resolve the AI backend from the environment.
 *
 * Preferred: any OpenAI-compatible API.
 *   OPENAI_API_KEY   required
 *   OPENAI_BASE_URL  optional, defaults to https://api.openai.com/v1
 *   AI_MODEL         optional, defaults to gpt-4o-mini
 *
 * Fallback: Lovable AI gateway, kept so existing Lovable deployments keep
 * working until OPENAI_API_KEY is configured.
 */
export function getAiConfig(): AiConfig {
  const openaiKey = env("OPENAI_API_KEY");

  if (openaiKey) {
    const baseURL = trimTrailingSlashes(
      env("OPENAI_BASE_URL") ?? DEFAULT_OPENAI_BASE_URL,
    );

    return {
      kind: "openai-compatible",
      apiKey: openaiKey,
      baseURL,
      model: env("AI_MODEL", "OPENAI_MODEL") ?? DEFAULT_OPENAI_MODEL,
      headers: {},
      tts: {
        url: `${baseURL}/audio/speech`,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openaiKey}`,
        },
        model: env("AI_TTS_MODEL") ?? DEFAULT_OPENAI_TTS_MODEL,
        voice: env("AI_TTS_VOICE") ?? "alloy",
      },
    };
  }

  const lovableKey = env("LOVABLE_API_KEY");

  if (lovableKey) {
    return {
      kind: "lovable",
      apiKey: lovableKey,
      baseURL: DEFAULT_LOVABLE_BASE_URL,
      model: env("AI_MODEL") ?? DEFAULT_LOVABLE_MODEL,
      headers: {
        "Lovable-API-Key": lovableKey,
        "X-Lovable-AIG-SDK": "vercel-ai-sdk",
      },
      tts: {
        url: `${DEFAULT_LOVABLE_BASE_URL}/audio/speech`,
        headers: {
          "Content-Type": "application/json",
          "Lovable-API-Key": lovableKey,
          "X-Lovable-AIG-SDK": "fetch",
        },
        model: env("AI_TTS_MODEL") ?? DEFAULT_LOVABLE_TTS_MODEL,
        voice: env("AI_TTS_VOICE") ?? "alloy",
      },
    };
  }

  const geminiKey = env("GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY");

  if (geminiKey) {
    const baseURL = trimTrailingSlashes(
      env("GEMINI_BASE_URL") ?? DEFAULT_GEMINI_BASE_URL,
    );

    return {
      kind: "gemini",
      apiKey: geminiKey,
      baseURL,
      model: env("AI_MODEL") ?? DEFAULT_GEMINI_MODEL,
      headers: {},
      tts: {
        url: `${baseURL}/audio/speech`,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${geminiKey}`,
        },
        model: env("AI_TTS_MODEL") ?? DEFAULT_LOVABLE_TTS_MODEL,
        voice: env("AI_TTS_VOICE") ?? "alloy",
      },
    };
  }

  throw new Error(
    "AI is not configured. Set OPENAI_API_KEY (and optionally OPENAI_BASE_URL / AI_MODEL) or GEMINI_API_KEY in the environment.",
  );
}

export function isAiConfigured(): boolean {
  return Boolean(
    env("OPENAI_API_KEY") || env("LOVABLE_API_KEY") || env("GEMINI_API_KEY"),
  );
}

/**
 * Create a provider for chat/completion models.
 *
 * Usage:
 *   const { provider, modelId } = createAiProvider();
 *   const model = provider(modelId);
 */
export function createAiProvider() {
  const config = getAiConfig();

  const provider = createOpenAICompatible({
    name: config.kind === "lovable" ? "lovable" : "openai-compatible",
    baseURL: config.baseURL,
    // `apiKey` makes the SDK send `Authorization: Bearer <key>`, which is what
    // OpenAI and most compatible gateways expect. Lovable uses custom headers.
    ...(config.kind === "lovable"
      ? { headers: config.headers }
      : { apiKey: config.apiKey, headers: config.headers }),
  });

  return { provider, modelId: config.model, config };
}
