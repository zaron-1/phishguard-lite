// Generates the Cloudflare Worker's local secret bindings from .env.
//
// `wrangler dev` only reads .dev.vars next to the worker config. Nitro
// regenerates .output/ on every build, so this runs before `npm start`
// to keep the preview's Supabase/AI config in sync with .env.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = process.cwd();
const envPath = resolve(root, ".env");
const workerDir = resolve(root, ".output/server");
const outPath = resolve(workerDir, ".dev.vars");

const SERVER_KEYS = [
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_PROJECT_ID",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "AI_MODEL",
  "OPENAI_MODEL",
  "AI_TTS_MODEL",
  "AI_TTS_VOICE",
  "LOVABLE_API_KEY",
  "GOOGLE_SAFE_BROWSING_API_KEY",
  "URLHAUS_API_KEY",
  "VIRUSTOTAL_API_KEY",
  "GEMINI_API_KEY",
];

if (!existsSync(workerDir)) {
  console.error("[preview] No .output/server build found. Run `npm run build` first.");
  process.exit(1);
}

if (!existsSync(envPath)) {
  console.error("[preview] Missing .env. Add your Supabase credentials before starting.");
  process.exit(1);
}

const values = new Map();

for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
  const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (!match) continue;

  const [, key, rawValue] = match;
  if (!SERVER_KEYS.includes(key)) continue;

  let value = rawValue;
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }

  if (value) values.set(key, value);
}

const lines = SERVER_KEYS.filter((key) => values.has(key)).map(
  (key) => `${key}=${values.get(key)}`,
);
const missing = SERVER_KEYS.filter((key) => !values.has(key));

if (missing.length > 0) {
  lines.push("", `# Not set in .env: ${missing.join(", ")}`);
}

writeFileSync(outPath, `${lines.join("\n")}\n`, "utf8");
console.log(`[preview] Wrote ${outPath} with ${values.size} server variable(s).`);

if (missing.length > 0) {
  console.warn(`[preview] Missing server config: ${missing.join(", ")}`);
  console.warn("[preview] Affected features will fail until these are added to .env.");
}
