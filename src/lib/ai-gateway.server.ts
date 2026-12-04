import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
const DEFAULT_OPENAI_TTS_MODEL = "gpt-4o-mini-tts";

const DEFAULT_LOVABLE_BASE_URL = "https://ai.gateway.lovable.dev/v1";
const DEFAULT_LOVABLE_MODEL = "google/gemini-3-flash-preview";
const DEFAULT_LOVABLE_TTS_MODEL = "openai/gpt-4o-mini-tts";

const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
const DEFAULT_GEMINI_MODEL = "gemini-flash-lite-latest";

// Retired Gemini IDs are no longer served by the OpenAI-compatible endpoint
// (HTTP 404). Map them to a supported alias at runtime.
const RETIRED_MODELS: Record<string, string> = {
  "gemini-2.0-flash": "gemini-flash-lite-latest",
  "gemini-2.5-flash": "gemini-flash-lite-latest",
  "gemini-2.5-flash-lite": "gemini-flash-lite-latest",
};
const resolveModel = (m: string): string => RETIRED_MODELS[m] ?? m;

export type AiProviderKind = "openai-compatible" | "lovable" | "gemini";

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

function isGeminiEndpoint(value: string | undefined): value is string {
  if (!value) return false;
  try {
    return new URL(value).hostname === "generativelanguage.googleapis.com";
  } catch {
    return false;
  }
}

function geminiModel(): string {
  const dedicatedModel = env("GEMINI_MODEL");
  if (dedicatedModel) return resolveModel(dedicatedModel);
  const sharedModel = [env("AI_MODEL"), env("OPENAI_MODEL")].find(
    (model) => model && /(?:^|\/)gemini-/i.test(model),
  );
  if (sharedModel) {
    return resolveModel(sharedModel.replace(/^google\//i, ""));
  }
  return DEFAULT_GEMINI_MODEL;
}

/**
 * Resolve the AI backend from the environment.
 *
 * Preferred: any OpenAI-compatible API.
 *   OPENAI_API_KEY   required
 *   OPENAI_BASE_URL  optional, defaults to https://api.openai.com/v1
 *   AI_MODEL         optional, defaults to gpt-4o-mini
 *
 * A Gemini-compatible OPENAI_BASE_URL uses GEMINI_API_KEY and Gemini models.
 *
 * Fallback: Lovable AI gateway, kept so existing Lovable deployments keep
 * working until OPENAI_API_KEY is configured.
 */
export function getAiConfig(): AiConfig {
  const openaiKey = env("OPENAI_API_KEY");
  const openaiBaseURL = env("OPENAI_BASE_URL");
  const geminiKey = env("GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY");

  if (isGeminiEndpoint(openaiBaseURL)) {
    if (!geminiKey) {
      throw new Error(
        "OPENAI_BASE_URL points to Gemini; set GEMINI_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY.",
      );
    }

    const baseURL = trimTrailingSlashes(openaiBaseURL);
    return {
      kind: "gemini",
      apiKey: geminiKey,
      baseURL,
      model: geminiModel(),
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

  if (openaiKey) {
    const baseURL = trimTrailingSlashes(openaiBaseURL ?? DEFAULT_OPENAI_BASE_URL);

    return {
      kind: "openai-compatible",
      apiKey: openaiKey,
      baseURL,
      model: resolveModel(env("AI_MODEL", "OPENAI_MODEL") ?? DEFAULT_OPENAI_MODEL),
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
      model: resolveModel(env("AI_MODEL") ?? DEFAULT_LOVABLE_MODEL),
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

  if (geminiKey) {
    const baseURL = trimTrailingSlashes(
      env("GEMINI_BASE_URL") ?? DEFAULT_GEMINI_BASE_URL,
    );

    return {
      kind: "gemini",
      apiKey: geminiKey,
      baseURL,
      model: geminiModel(),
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
    "AI is not configured. Set OPENAI_API_KEY (and optionally OPENAI_BASE_URL / AI_MODEL), GEMINI_API_KEY, GOOGLE_GENERATIVE_AI_API_KEY, or LOVABLE_API_KEY in the environment.",
  );
}

export function isAiConfigured(): boolean {
  const geminiKey = env("GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY");
  if (isGeminiEndpoint(env("OPENAI_BASE_URL"))) return Boolean(geminiKey);
  return Boolean(env("OPENAI_API_KEY") || env("LOVABLE_API_KEY") || geminiKey);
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
