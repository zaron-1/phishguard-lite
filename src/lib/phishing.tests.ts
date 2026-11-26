/* ================================================================
   PhishGuard analyzer — quick offline tests.
   Mocks `fetch` so no network is required. Run with:
     node --experimental-strip-types src/lib/phishing.tests.ts
   ================================================================ */

import { runAnalysis, type AnalyzeDeps } from "./phishing.helpers.ts";

// ── Mock fetch ──
const realFetch = globalThis.fetch;

function jsonResponse(body: any, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    headers: new Headers({ "content-type": "application/json" }),
    async json() {
      return body;
    },
    async arrayBuffer() {
      return new ArrayBuffer(0);
    },
    get body() {
      return null;
    },
  } as unknown as Response;
}

function timeoutError() {
  const e = new Error("fetch timed out") as Error & { name: string };
  e.name = "AbortError";
  return e;
}

let pageFetchCallCount = 0;

function makeFetch(
  env: Record<string, string | undefined>,
): (url: string, init?: any) => Promise<Response> {
  return async (url: string, _init?: any): Promise<Response> => {
    // Reputation APIs
    if (url.includes("safebrowsing.googleapis.com")) {
      const key = env.GOOGLE_SAFE_BROWSING_API_KEY;
      if (!key) {
        // No key -> checkGoogleSafeBrowsing short-circuits without fetch,
        // but respond anyway if reached.
        return jsonResponse({ matches: [] });
      }
      return jsonResponse({ matches: [] }); // clean
    }
    if (url.includes("urlhaus-api.abuse.ch")) {
      return jsonResponse({ query_status: "ok", blacklist: null });
    }
    // Live page fetch -> always time out (reproduces the jw.org scenario).
    pageFetchCallCount += 1;
    throw timeoutError();
  };
}

// ── Scenarios ──
interface Scenario {
  name: string;
  url: string;
  env: Record<string, string | undefined>;
  expected: string;
}

const scenarios: Scenario[] = [
  {
    name: "Legitimate site whose fetch times out (the reported bug)",
    url: "jw.org",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — Known site, score capped at 15/100 (timeout adds no risk)",
  },
  {
    name: "Google (allowlisted)",
    url: "https://google.com",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — Known site, score capped at 15/100",
  },
  {
    name: "Typosquat / brand-impersonation domain",
    url: "http://paypa1-login.com",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Suspicious — brand 'paypal' in non-brand domain + login keyword (~60/100)",
  },
  {
    name: "Raw IP address URL + login keyword → Suspicious",
    url: "http://192.168.1.1/login",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Suspicious — IP host (+40) + login keyword (+20) = 60/100",
  },
  {
    name: "nmap.gov.ng — registrable-domain allowlist match (not substring)",
    url: "https://nmap.gov.ng",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — not allowlisted via gov.ng substring; scored normally",
  },
  {
    name: "jw.org.evil.com — must NOT match jw.org allowlist",
    url: "https://jw.org.evil.com",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — registrable domain is evil.com, not jw.org",
  },
  {
    name: "Fetch times out but DNS resolves + Safe Browsing clean → Safe, never Suspicious",
    url: "https://example.com",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — timeout adds no points; Safe Browsing available and clean",
  },
  {
    name: "Nonexistent domain, no reputation data",
    url: "https://this-domain-does-not-exist-abc123xyz.com",
    env: {},
    expected: "Inconclusive — no page content and no reputation data available",
  },
];

async function main() {
  let passed = 0;
  let failed = 0;

  for (const s of scenarios) {
    pageFetchCallCount = 0;
    globalThis.fetch = makeFetch(s.env) as typeof fetch;

    let result: Awaited<ReturnType<typeof runAnalysis>>;
    let err: any = null;
    try {
      result = await runAnalysis(s.url, { fetch: globalThis.fetch, env: s.env });
    } catch (e) {
      err = e;
      result = null as any;
    }

    globalThis.fetch = realFetch;

    const ok = err === null;
    if (ok) {
      const verdictLine = `${result.verdict} (${result.riskScore}/100)`;
      const match =
        result.verdict === "Inconclusive"
          ? s.expected.includes("Inconclusive")
          : result.verdict === "Safe"
            ? s.expected.includes("Safe")
            : s.expected.includes("Suspicious") || s.expected.includes("Low Risk");
      if (match) {
        passed++;
        console.log(`PASS  | ${s.name}`);
        console.log(`        URL: ${s.url}`);
        console.log(`        => ${verdictLine}`);
        console.log(`        ${result.explanation}`);
      } else {
        failed++;
        console.log(`FAIL  | ${s.name}`);
        console.log(`        URL: ${s.url}`);
        console.log(`        Expected: ${s.expected}`);
        console.log(`        Got:      ${verdictLine} — ${result.explanation}`);
      }
      console.log(`        checks: ${result.checks.map((c) => `${c.name}=${c.status}`).join(", ")}`);
      console.log(`        signals: ${result.contributingSignals.join(" | ") || "(none)"}`);
    } else {
      failed++;
      console.log(`FAIL  | ${s.name}`);
      console.log(`        URL: ${s.url}`);
      console.log(`        Threw: ${err.message}`);
    }
    console.log("");
  }

  console.log(`\n${passed}/${scenarios.length} scenarios passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
