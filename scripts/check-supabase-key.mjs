// Diagnostic: check SUPABASE_SERVICE_ROLE_KEY against the Lovable database.
// Prints only status codes / error types. Never prints the key or any token.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const REF = "ejvoidouajltmhazrury";
const BASE = `https://${REF}.supabase.co`;
const TABLE = "academy_lesson_drafts";

function readEnv() {
  const values = {};
  let text = "";
  try {
    text = readFileSync(new URL("../.env", import.meta.url), "utf8");
  } catch {
    return values;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

const env = readEnv();
const key = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const configuredUrl = env.SUPABASE_URL ?? "";
let urlMatchesRef = false;
try {
  urlMatchesRef = new URL(configuredUrl).host === `${REF}.supabase.co`;
} catch {
  urlMatchesRef = false;
}
console.log(`SUPABASE_URL points at project ref: ${urlMatchesRef}`);

if (!key) {
  console.log("result: invalid key");
  console.log("reason: SUPABASE_SERVICE_ROLE_KEY is missing from .env");
  process.exit(0);
}

function headers(extra = {}) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

function redact(text) {
  let out = String(text ?? "");
  if (key) out = out.split(key).join("[redacted]");
  return out.slice(0, 200);
}

async function describe(response) {
  let body = {};
  try {
    const text = await response.text();
    if (text) body = JSON.parse(text);
  } catch {
    body = {};
  }
  const message = redact(body.message ?? body.msg ?? body.error_description ?? "");
  const code = redact(body.code ?? "");
  return { status: response.status, code, message };
}

async function main() {
  const read = await describe(
    await fetch(`${BASE}/rest/v1/${TABLE}?select=lesson_id,user_id,updated_at&limit=1`, {
      headers: headers(),
      signal: AbortSignal.timeout(15000),
    }),
  );
  console.log(
    `read:  status=${read.status} code=${read.code || "-"} message=${read.message || "-"}`,
  );

  const probeId = `__key_probe__${randomUUID()}`;
  const probeUser = "00000000-0000-4000-8000-000000000000";
  const write = await describe(
    await fetch(`${BASE}/rest/v1/${TABLE}`, {
      method: "POST",
      headers: headers({ Prefer: "return=minimal" }),
      body: JSON.stringify({
        lesson_id: probeId,
        user_id: probeUser,
        outline: [],
        sections: [],
        status: "claiming",
        error: null,
      }),
      signal: AbortSignal.timeout(15000),
    }),
  );
  console.log(
    `write: status=${write.status} code=${write.code || "-"} message=${write.message || "-"}`,
  );

  if (write.status === 201 || write.status === 200) {
    // Remove only the probe row we just created; never touch academy_lessons.
    const cleanup = await fetch(
      `${BASE}/rest/v1/${TABLE}?lesson_id=eq.${encodeURIComponent(probeId)}&user_id=eq.${probeUser}&status=eq.claiming`,
      { method: "DELETE", headers: headers(), signal: AbortSignal.timeout(15000) },
    );
    console.log(`probe cleanup: status=${cleanup.status}`);
  }

  const attempts = [read, write];
  const text = attempts
    .map((a) => `${a.code} ${a.message}`)
    .join(" ")
    .toLowerCase();
  let result;
  if (attempts.some((a) => a.status === 401)) result = "invalid key";
  else if (
    attempts.some(
      (a) =>
        a.status === 403 ||
        a.code === "42501" ||
        /permission denied|not authorized/.test(a.message.toLowerCase()),
    )
  )
    result = "permission error";
  else if (
    /column .* does not exist|undefined column|schema cache|could not find the table|relation .* does not exist/.test(
      text,
    ) ||
    attempts.some((a) => ["42703", "42P01"].includes(a.code))
  )
    result = "missing column";
  else if (read.status === 200 && [200, 201].includes(write.status)) result = "works";
  else result = `unexpected response (read=${read.status}, write=${write.status})`;

  console.log(`result: ${result}`);
  if (result === "invalid key") {
    console.log(
      "Fix: replace SUPABASE_SERVICE_ROLE_KEY in .env with the service_role secret for project " +
        `${REF} (Lovable Cloud → Backend → Supabase → Settings → API → service_role). ` +
        "Do not use the anon/publishable key. Keep SUPABASE_URL as the project URL, then restart the dev server / redeploy.",
    );
  }
}

main().catch((error) => {
  console.log(`result: network error (${error?.name ?? "unknown"})`);
});
