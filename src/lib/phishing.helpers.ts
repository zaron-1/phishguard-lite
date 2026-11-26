/* ================================================================
   PhishGuard URL analyzer — pure, testable logic.
   No react-start / supabase imports. Accepts an optional `fetch`
   implementation and `env` object so tests can run offline.
   ================================================================ */

export type VerdictTier =
  | "Safe"
  | "Low Risk"
  | "Suspicious"
  | "Dangerous"
  | "Inconclusive";

export type CheckStatus = "pass" | "warn" | "fail" | "unavailable";

export interface AnalysisCheck {
  name: string;
  status: CheckStatus;
  detail: string;
}

interface ReputationResult {
  listed: boolean;
  detail: string;
  available: boolean;
}

export interface AnalysisResult {
  url: string;
  normalizedUrl: string;
  finalUrl: string | null;
  redirectChain: string[];
  verdict: VerdictTier;
  riskScore: number;
  explanation: string;
  recommendedAction: string;
  dnsResolved: boolean | null;
  contributingSignals: string[];
  checks: AnalysisCheck[];
}

export interface AnalyzeDeps {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
}

const getEnv = (deps: AnalyzeDeps, key: string): string | undefined =>
  deps.env?.[key] ?? process.env[key];

const myFetch = (deps: AnalyzeDeps) => deps.fetch ?? fetch;

/* ================================================================
   URL normalization
   ================================================================ */

export function normalizeUrl(input: string): {
  url: string;
  host: string;
  error: string | null;
} {
  const trimmed = input.trim();
  if (!trimmed) {
    return { url: "", host: "", error: "Please enter a URL." };
  }

  let url = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    url = `https://${url}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, host: "", error: "Invalid URL. Please check the address and try again." };
  }

  let host = parsed.hostname.toLowerCase();
  while (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  if (!host) {
    return { url, host: "", error: "Invalid URL: no hostname." };
  }

  try {
    parsed.hostname = host;
  } catch {
    /* ignore */
  }

  return { url: parsed.href, host, error: null };
}

/* ================================================================
   DNS check (separate from HTTP)
   ================================================================ */

export async function checkDns(host: string): Promise<{
  resolved: boolean | null;
  reason: string | null;
}> {
  let dnsMod: typeof import("node:dns/promises") | null = null;
  try {
    dnsMod = await import("node:dns/promises");
  } catch {
    return {
      resolved: null,
      reason: "DNS lookup not available in this runtime.",
    };
  }

  try {
    await dnsMod.resolve(host, "A");
    return { resolved: true, reason: null };
  } catch (e: any) {
    if (e.code === "ENOTFOUND" || e.code === "NXDOMAIN" || e.code === "EAI_NONAME") {
      return { resolved: false, reason: "Domain does not exist (NXDOMAIN)." };
    }
    return { resolved: null, reason: `DNS lookup failed: ${e.code ?? e.message}` };
  }
}

/* ================================================================
   Registrable domain (tldts-lite stand-in until tldts is installed)
   ================================================================ */

export const PUBLIC_SUFFIXES = new Set([
  "com","org","net","edu","gov","mil","int","co","io","ai","app","dev",
  "uk","us","ca","au","de","fr","jp","in","br","za","ng","ke","gh",
  "co.uk",
  "com.ng","gov.ng","edu.ng","mil.ng","net.ng","org.ng",
  "site","xyz","top","click","buzz","online","icu","win","gq","tk",
  "download","loan","review","country","stream","racing","gdn",
  "work","date","men","party","biz",
]);

export function getRegistrableDomain(host: string): string | null {
  const labels = host.toLowerCase().split(".");
  if (labels.length < 2) return null;
  // Find the LONGEST public-suffix match (check longer suffixes first).
  // e.g. for "nmap.gov.ng" match "gov.ng" (not just "ng"), so the
  // registrable domain is "nmap.gov.ng", not "gov.ng".
  for (let i = 1; i < labels.length; i++) {
    const suffix = labels.slice(i).join(".");
    if (PUBLIC_SUFFIXES.has(suffix)) {
      const start = Math.max(0, i - 1);
      return labels.slice(start).join(".");
    }
  }
  // Fallback: last two labels.
  return labels.slice(-2).join(".");
}

/* ================================================================
   Trusted-domain allowlist
   ================================================================ */

export const ALLOWLIST = new Set([
  "jw.org",
  "google.com",
  "microsoft.com",
  "github.com",
  "apple.com",
  "paypal.com",
  "amazon.com",
  "netflix.com",
  "wikipedia.org",
  "linkedin.com",
  "twitter.com",
  "x.com",
  "instagram.com",
  "whatsapp.com",
  "facebook.com",
  "cac.gov.ng",
  "gov.ng",
]);

export function isAllowlisted(host: string): boolean {
  const reg = getRegistrableDomain(host);
  return Boolean(reg && ALLOWLIST.has(reg));
}

// Known user-content hosts: anyone can publish content here, so these must
// NOT receive the trusted-site allowlist score cap even when their
// registrable domain is otherwise allowlisted (e.g. sites.google.com).
export const USER_CONTENT_DOMAINS = new Set([
  "github.io",
  "github.com", // username.github.io is handled via github.io below
  "blogspot.com",
  "blogspot.co.uk",
  "blogspot.in",
  "wordpress.com",
  "wixsite.com",
  "weebly.com",
  "medium.com",
  "substack.com",
]);

function isUserContentSubdomain(host: string): boolean {
  const lower = host.toLowerCase();
  // Known user-content subdomains of otherwise-trusted domains.
  const known = [
    "sites.google.com",
    "docs.google.com",
    "drive.google.com",
    "script.google.com",
    "sheets.google.com",
    "slides.google.com",
    "forms.google.com",
    "myaccount.google.com",
  ];
  if (known.includes(lower)) return true;
  // *.github.io, *.blogspot.com, etc.
  const suffixes = [".github.io", ".blogspot.com", ".blogspot.co.uk", ".blogspot.in"];
  return suffixes.some((s) => lower.endsWith(s));
}

export function isUserContentHost(host: string): boolean {
  if (!host) return false;
  const lower = host.toLowerCase();
  if (isUserContentSubdomain(lower)) return true;
  const reg = getRegistrableDomain(lower);
  return Boolean(reg && USER_CONTENT_DOMAINS.has(reg));
}

/* ================================================================
   Robust fetching
   ================================================================ */

export const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Accept":
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

const FETCH_TIMEOUT_MS = 12000;
const FETCH_RETRIES = 2;
const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 500 * 1024;

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/* ================================================================
   SSRF protection: refuse to fetch private/internal addresses
   ================================================================ */

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isPrivateIpv4(ip: string): boolean {
  const m = ip.match(IPV4_RE);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true; // 10/8
  if (a === 127) return true; // 127/8 loopback
  if (a === 169 && b === 254) return true; // 169.254/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::1") return true; // loopback
  // fc00::/7 unique local (fc00:: - fdff::)
  const hextets = lower.split(":");
  const first = hextets[0];
  if (first === "fc" || first === "fd") return true;
  // fe80::/10 link-local
  const linkLocal = ["fe8", "fe9", "fea", "feb"];
  if (linkLocal.includes(first)) return true;
  return false;
}

export function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) return isPrivateIpv6(ip);
  return isPrivateIpv4(ip);
}

export async function resolveHostIps(host: string): Promise<string[]> {
  // If the host is already a literal IP, check it directly.
  if (IPV4_RE.test(host) || host.includes(":")) {
    return [host];
  }
  let dnsMod: typeof import("node:dns/promises") | null = null;
  try {
    dnsMod = await import("node:dns/promises");
  } catch {
    return [];
  }
  const ips: string[] = [];
  try {
    for (const ip of await dnsMod.resolve4(host)) {
      ips.push(ip);
    }
  } catch {
    /* ignore A failures */
  }
  try {
    for (const ip of await dnsMod.resolve6(host)) {
      ips.push(ip);
    }
  } catch {
    /* ignore AAAA failures */
  }
  return ips;
}

interface SingleRequest {
  status: number | null;
  headers: Headers;
  body: string | null;
  error: Error | null;
  timedOut: boolean;
  finalUrl: string;
}

async function requestOnce(
  fetchImpl: typeof fetch,
  url: string,
  method: "HEAD" | "GET",
): Promise<SingleRequest> {
  let lastError: Error | null = null;
  let timedOut = false;

  for (let attempt = 0; attempt <= FETCH_RETRIES; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method,
        headers: BROWSER_HEADERS,
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      } as any);

      let body: string | null = null;
      if (method === "GET" && res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (total < MAX_BODY_BYTES) {
          const { done, value } = await reader.read();
          if (!value || done) break;
          chunks.push(value);
          total += value.length;
        }
        reader.releaseLock();
        body = new TextDecoder().decode(Buffer.concat(chunks));
      }

      return {
        status: res.status,
        headers: res.headers,
        body,
        error: null,
        timedOut: false,
        finalUrl: res.url,
      };
    } catch (e: any) {
      lastError = e;
      if (e.name === "AbortError") timedOut = true;
      if (attempt < FETCH_RETRIES) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      break;
    }
  }

  return {
    status: null,
    headers: new Headers(),
    body: null,
    error: lastError ?? new Error("request failed"),
    timedOut,
    finalUrl: url,
  };
}

export interface PageFetch {
  ok: boolean;
  status: number | null;
  finalUrl: string;
  redirectChain: string[];
  body: string;
  contentType: string | null;
  error: string | null;
  timedOut: boolean;
  blocked: boolean;
  ssrfBlocked: boolean;
  ssrfBlockedHost: string | null;
}

export async function fetchPage(
  fetchImpl: typeof fetch,
  inputUrl: string,
): Promise<PageFetch> {
  const chain: string[] = [];
  let url = inputUrl;
  let finalStatus: number | null = null;
  let resolvedUrl: string | null = null;
  let finalBody = "";
  let finalContentType: string | null = null;
  let error: string | null = null;
  let timedOut = false;
  let blocked = false;
  let ssrfBlocked = false;
  let ssrfBlockedHost: string | null = null;

  async function ssrfCheck(targetUrl: string): Promise<boolean> {
    const host = parseHostFromUrl(targetUrl);
    if (!host) return false;
    const ips = await resolveHostIps(host);
    if (ips.length > 0 && ips.some((ip) => isPrivateIp(ip))) {
      ssrfBlocked = true;
      ssrfBlockedHost = host;
      return true;
    }
    return false;
  }

  // SSRF check on the initial URL before any fetch.
  if (await ssrfCheck(inputUrl)) {
    return {
      ok: false,
      status: null,
      finalUrl: inputUrl,
      redirectChain: [inputUrl],
      body: "",
      contentType: null,
      error: null,
      timedOut: false,
      blocked: false,
      ssrfBlocked: true,
      ssrfBlockedHost,
    };
  }

  const head = await requestOnce(fetchImpl, url, "HEAD");
  timedOut = timedOut || head.timedOut;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    chain.push(url);
    // Re-check SSRF on every redirect hop target.
    if (hop > 0 || head.status !== null) {
      if (await ssrfCheck(url)) {
        break;
      }
    }
    const res = await requestOnce(fetchImpl, url, "GET");
    finalStatus = res.status;
    resolvedUrl = res.finalUrl;
    timedOut = timedOut || res.timedOut;

    if (res.error) {
      error = res.error.message;
      break;
    }

    finalContentType = res.headers.get("content-type") ?? null;

    if (
      finalStatus !== null &&
      finalStatus >= 300 &&
      finalStatus < 400
    ) {
      const loc = res.headers.get("location");
      if (loc && hop < MAX_REDIRECTS) {
        try {
          url = new URL(loc, url).href;
          continue;
        } catch {
          break;
        }
      }
      break;
    }

    finalBody = res.body ?? "";
    break;
  }

  if (finalStatus === 403 || finalStatus === 429 || finalStatus === 503) {
    blocked = true;
  }

  return {
    ok: !error && !ssrfBlocked,
    status: finalStatus,
    finalUrl: resolvedUrl ?? url,
    redirectChain: chain,
    body: finalBody,
    contentType: finalContentType,
    error,
    timedOut,
    blocked,
    ssrfBlocked,
    ssrfBlockedHost,
  };
}

/* ================================================================
   Reputation checks (8s each)
   ================================================================ */

export async function checkGoogleSafeBrowsing(
  fetchImpl: typeof fetch,
  url: string,
  deps: AnalyzeDeps,
): Promise<ReputationResult> {
  const key = getEnv(deps, "GOOGLE_SAFE_BROWSING_API_KEY");
  if (!key) {
    return {
      listed: false,
      detail: "Google Safe Browsing: no API key configured.",
      available: false,
    };
  }
  try {
    const res = await fetchImpl(
      `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(key)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client: { clientId: "phishguard-lite", clientVersion: "1.0" },
          threatInfo: {
            threatTypes: [
              "MALWARE",
              "SOCIAL_ENGINEERING",
              "UNWANTED_SOFTWARE",
              "POTENTIALLY_HARMFUL_APPLICATION",
            ],
            platformTypes: ["ANY_PLATFORM"],
            threatEntryTypes: ["URL"],
            threatEntries: [{ url }],
          },
        }),
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!res.ok) {
      return {
        listed: false,
        detail: `Google Safe Browsing unavailable (HTTP ${res.status}).`,
        available: true,
      };
    }
    const json = await res.json();
    const matches = json.matches ?? [];
    if (matches.length > 0) {
      const types = [...new Set(matches.map((m: any) => m.threatType))].join(", ");
      return { listed: true, detail: `Google Safe Browsing flagged: ${types}.`, available: true };
    }
    return { listed: false, detail: "Google Safe Browsing: clean.", available: true };
  } catch {
    return {
      listed: false,
      detail: "Safe Browsing check unavailable.",
      available: false,
    };
  }
}

export async function checkUrlhaus(
  fetchImpl: typeof fetch,
  url: string,
  deps: AnalyzeDeps,
): Promise<ReputationResult> {
  const key = getEnv(deps, "URLHAUS_API_KEY");
  if (!key) {
    return {
      listed: false,
      detail: "URLhaus: no Auth-Key configured.",
      available: false,
    };
  }
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return { listed: false, detail: "URLhaus: invalid URL.", available: false };
  }
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
    };
    if (key) headers["Auth-Key"] = key;

    const res = await fetchImpl("https://urlhaus-api.abuse.ch/v1/host/", {
      method: "POST",
      headers,
      body: `host=${encodeURIComponent(host)}`,
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      return {
        listed: false,
        detail: `URLhaus unavailable (HTTP ${res.status}).`,
        available: true,
      };
    }
    const json = await res.json();
    if (json.query_status === "ok" && json.blacklist) {
      return {
        listed: true,
        detail: `URLhaus lists this host as malicious (${json.blacklist?.threat ?? "unknown threat"}).`,
        available: true,
      };
    }
    return { listed: false, detail: "URLhaus: clean (not listed).", available: true };
  } catch {
    return {
      listed: false,
      detail: key ? "URLhaus check unavailable." : "URLhaus: no Auth-Key configured.",
      available: false,
    };
  }
}

/* ================================================================
   Live page inspection (content evidence only)
   ================================================================ */

export const CREDENTIAL_FIELDS = [
  /bank/i, /bvn/i, /password/i, /pin/i, /atm/i, /credit\s*card/i, /ssn/i, /social\s*security/i,
];

export const SCAM_PHISHING_KEYWORDS = [
  "share with", "whatsapp", "cash out", "no bvn required",
  "human verification", "claim your reward", "account suspended",
  "verify your bvn", "enter your pin", "verify your account",
  "confirm your identity", "urgent action required", "limited time",
  "act now", "winner selected", "congratulations", "instant giveaway",
  "claim your prize", "countdown", "limited time offer",
];

export const IMPERSONATION_KEYWORDS = [
  "bank", "central bank", "federal", "government", "ministry",
  "revenue service", "police", "court", "immigration", "passport",
  "tax", "customs", "social security", "stimulus", "relief fund",
  "grant", "loan scheme", "empowerment", "palliative",
];

export const LOGIN_CREDENTIAL_KEYWORDS = [
  "login", "verify", "password", "signin", "sign-in", "account",
];

export interface PageInspection {
  finalUrl: string;
  finalHost: string | null;
  redirectedCrossDomain: boolean;
  statusCode: number | null;
  redirectCount: number;
  title: string | null;
  bodyText: string;
  forms: Array<{
    action: string | null;
    method: string;
    inputs: Array<{ type: string; name: string | null; placeholder: string | null }>;
    postsToDifferentDomain: boolean;
  }>;
  hasCredentialForm: boolean;
  scamPatterns: string[];
  impersonationSignals: string[];
  fetchError: string | null;
  https: boolean;
  timedOut: boolean;
  blocked: boolean;
}

export function parseHostFromUrl(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export async function inspectPage(
  fetchResult: PageFetch,
  originalHost: string | null,
): Promise<PageInspection> {
  const base: PageInspection = {
    finalUrl: fetchResult.finalUrl,
    finalHost: parseHostFromUrl(fetchResult.finalUrl),
    redirectedCrossDomain: false,
    statusCode: fetchResult.status,
    redirectCount: Math.max(0, fetchResult.redirectChain.length - 1),
    title: null,
    bodyText: "",
    forms: [],
    hasCredentialForm: false,
    scamPatterns: [],
    impersonationSignals: [],
    fetchError: fetchResult.error ?? null,
    https: fetchResult.finalUrl.toLowerCase().startsWith("https://"),
    timedOut: fetchResult.timedOut,
    blocked: fetchResult.blocked,
  };

  if (
    originalHost &&
    base.finalHost &&
    originalHost.toLowerCase() !== base.finalHost.toLowerCase()
  ) {
    base.redirectedCrossDomain = true;
  }

  if (!fetchResult.ok || !fetchResult.body) {
    return base;
  }

  const html = fetchResult.body;
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  base.title = titleMatch ? titleMatch[1].trim() : null;

  const lowerHtml = html.toLowerCase();

  const formMatches = html.match(/<form[\s\S]*?<\/form>/gi) ?? [];
  for (const formHtml of formMatches) {
    const actionMatch = formHtml.match(/action=["']([^"']*)["']/i);
    const methodMatch = formHtml.match(/method=["']([^"']*)["']/i);
    const action = actionMatch ? actionMatch[1] : null;
    const method = (methodMatch ? methodMatch[1] : "get").toLowerCase();

    const inputs: Array<{ type: string; name: string | null; placeholder: string | null }> = [];
    const inputMatches = formHtml.match(/<input[\s\S]*?>/gi) ?? [];
    for (const inp of inputMatches) {
      const typeMatch = inp.match(/type=["']([^"']*)["']/i);
      const nameMatch = inp.match(/name=["']([^"']*)["']/i);
      const placeholderMatch = inp.match(/placeholder=["']([^"']*)["']/i);
      inputs.push({
        type: typeMatch ? typeMatch[1].toLowerCase() : "text",
        name: nameMatch ? nameMatch[1] : null,
        placeholder: placeholderMatch ? placeholderMatch[1] : null,
      });
    }

    let postsToDifferentDomain = false;
    if (action) {
      try {
        const actionHost = new URL(action, base.finalUrl).hostname.toLowerCase();
        if (base.finalHost && actionHost !== base.finalHost.toLowerCase()) {
          postsToDifferentDomain = true;
        }
      } catch {
        /* ignore */
      }
    }

    base.forms.push({ action, method, inputs, postsToDifferentDomain });

    if (CREDENTIAL_FIELDS.some((re) => re.test(formHtml.toLowerCase()))) {
      base.hasCredentialForm = true;
    }
  }

  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  base.bodyText = stripped.slice(0, 3500);

  const lowerText = base.bodyText.toLowerCase();
  const lowerTitle = (base.title ?? "").toLowerCase();

  for (const keyword of SCAM_PHISHING_KEYWORDS) {
    if (lowerText.includes(keyword) || lowerTitle.includes(keyword)) {
      base.scamPatterns.push(keyword);
    }
  }
  for (const keyword of IMPERSONATION_KEYWORDS) {
    if (lowerText.includes(keyword) || lowerTitle.includes(keyword)) {
      base.impersonationSignals.push(keyword);
    }
  }

  return base;
}

/* ================================================================
   Typosquatting detection
   ================================================================ */

export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = [];
  for (let i = 0; i <= m; i++) dp[i] = [i];
  for (let j = 0; j <= n; j++) dp[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i]![j] = Math.min(
        dp[i - 1]![j] + 1,
        dp[i]![j - 1] + 1,
        dp[i - 1]![j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[m]![n]!;
}

export const PROTECTED_DOMAINS = [
  "jw.org", "google.com", "microsoft.com", "apple.com", "paypal.com",
  "facebook.com", "instagram.com", "whatsapp.com", "amazon.com",
  "netflix.com", "linkedin.com", "github.com",
];

export function detectTyposquatting(host: string | null): {
  isTyposquat: boolean;
  targetDomain: string | null;
  distance: number;
  reason: string;
} {
  if (!host) {
    return { isTyposquat: false, targetDomain: null, distance: 0, reason: "" };
  }

  const registrableRoot = getRegistrableDomain(host) ?? host;
  const hasNonAscii = /[^\x00-\x7F]/.test(host) || host.toLowerCase().includes("xn--");

  for (const pd of PROTECTED_DOMAINS) {
    const dist = levenshteinDistance(registrableRoot, pd);
    if (dist >= 1 && dist <= 2) {
      return {
        isTyposquat: true,
        targetDomain: pd,
        distance: dist,
        reason: `Registrable domain "${registrableRoot}" is ${dist} character(s) away from protected brand "${pd}"`,
      };
    }
  }

  if (!hasNonAscii) {
    const normalizedRoot = registrableRoot
      .replace(/0/g, "o")
      .replace(/1/g, "l")
      .replace(/rn/g, "m")
      .replace(/vv/g, "w");

    for (const pd of PROTECTED_DOMAINS) {
      if (normalizedRoot === pd && normalizedRoot !== registrableRoot) {
        return {
          isTyposquat: true,
          targetDomain: pd,
          distance: 1,
          reason: `Registrable domain "${registrableRoot}" matches protected brand "${pd}" after lookalike digit substitution`,
        };
      }
    }
  }

  return { isTyposquat: false, targetDomain: null, distance: 0, reason: "" };
}

/* ================================================================
   Rule-based risk calculation (evidence only)
   ================================================================ */

interface RiskSignal {
  points: number;
  detail: string;
}

export function calculateRiskSignals({
  host,
  normalizedUrl,
  page,
  typo,
  safeBrowsing,
  urlhaus,
  allowlisted,
}: {
  host: string | null;
  normalizedUrl: string;
  page: PageInspection;
  typo: { isTyposquat: boolean; targetDomain: string | null; reason: string };
  safeBrowsing: ReputationResult;
  urlhaus: ReputationResult;
  allowlisted: boolean;
}): { score: number; signals: RiskSignal[] } {
  const signals: RiskSignal[] = [];
  let score = 0;

  const add = (points: number, detail: string) => {
    score += points;
    signals.push({ points, detail });
  };

  if (urlhaus.listed || safeBrowsing.listed) {
    add(
      90,
      `Listed in a threat-intelligence database (${(urlhaus.listed ? urlhaus.detail : "")} ${(safeBrowsing.listed ? safeBrowsing.detail : "")}).`,
    );
  }

  if (typo.isTyposquat && typo.targetDomain) {
    add(60, `Typosquatting: "${host}" impersonates protected brand "${typo.targetDomain}".`);
  }

  if (host && /\b\d{1,3}(\.\d{1,3}){3}\b/.test(host)) {
    add(40, "URL uses a raw IP address instead of a domain name.");
  }

  if (host && (/[^\x00-\x7F]/.test(host) || host.toLowerCase().includes("xn--"))) {
    add(30, "Hostname contains non-ASCII / punycode (homoglyph) characters.");
  }

  if (normalizedUrl.includes("@")) {
    add(30, "URL contains an '@' sign (often used to obfuscate the real host).");
  }

  if (host) {
    const subdomainCount = host.split(".").length - 2;
    if (subdomainCount > 3) {
      add(15, `Excessive subdomains (${subdomainCount}).`);
    }
  }

  const highRiskTlds = [".site",".xyz",".top",".click",".buzz",".online",".icu",".win",".gq",".tk",".download",".loan",".review",".country",".stream",".racing",".gdn",".work",".date",".men",".party",".biz"];
  if (host && highRiskTlds.some((t) => host.endsWith(t))) {
    add(15, `${host} uses a high-risk TLD often abused by phishers.`);
  }

  if (host && !allowlisted) {
    const knownBrands = ["paypal","amazon","microsoft","apple","google","facebook","netflix","dhl","fedex"];
    const normalizedHost = host
      .replace(/0/g,"o").replace(/1/g,"l").replace(/rn/g,"m").replace(/vv/g,"w");
    const brandMatch = knownBrands.find((b) =>
      normalizedHost.includes(b) && !normalizedHost.endsWith(`${b}.com`) && !normalizedHost.endsWith(`${b}.org`) && !normalizedHost.endsWith(`${b}.net`),
    );
    if (brandMatch) {
      add(40, `Hostname contains "${brandMatch}" but is not on the official domain.`);
    }
  }

  if (normalizedUrl.length > 120) {
    add(10, `URL is unusually long (${normalizedUrl.length} characters).`);
  }

  if (host && !allowlisted) {
    const low = normalizedUrl.toLowerCase();
    const hasCredentialKeyword = LOGIN_CREDENTIAL_KEYWORDS.some((k) => low.includes(k));
    if (hasCredentialKeyword) {
      add(20, "URL contains login/verify/password language on an unknown (non-trusted) domain.");
    }
  }

  if (page.hasCredentialForm) {
    const postsElsewhere = page.forms.some((f) => f.postsToDifferentDomain);
    if (postsElsewhere) {
      add(40, "Credential form submits to a different domain than the page host.");
    } else if (page.forms.length > 0) {
      add(10, "Page contains a credential/harvesting form.");
    }
  }

  return { score: Math.min(100, score), signals };
}

export function tierFromScore(score: number): VerdictTier {
  if (score >= 80) return "Dangerous";
  if (score >= 60) return "Suspicious";
  if (score >= 30) return "Low Risk";
  return "Safe";
}

/* ================================================================
   Core analysis (no persistence / auth) — testable entry point
   ================================================================ */

export async function runAnalysis(
  inputUrl: string,
  deps: AnalyzeDeps = {},
): Promise<AnalysisResult> {
  const fetchImpl = myFetch(deps);
  const { url: normalizedUrl, host, error } = normalizeUrl(inputUrl);

  if (error) {
    return {
      url: inputUrl,
      normalizedUrl: "",
      finalUrl: null,
      redirectChain: [],
      verdict: "Inconclusive",
      riskScore: 0,
      explanation: error,
      recommendedAction: "Please enter a valid URL and try again.",
      dnsResolved: null,
      contributingSignals: [],
      checks: [{ name: "Input", status: "fail", detail: error }],
    };
  }

  const dns = await checkDns(host);
  const typo = detectTyposquatting(host);

  const [sbResult, urlhausResult] = await Promise.allSettled([
    checkGoogleSafeBrowsing(fetchImpl, normalizedUrl, deps),
    checkUrlhaus(fetchImpl, normalizedUrl, deps),
  ]);
  const safeBrowsing =
    sbResult.status === "fulfilled" ? sbResult.value : { listed: false, detail: "Safe Browsing check unavailable.", available: false };
  const urlhaus =
    urlhausResult.status === "fulfilled" ? urlhausResult.value : { listed: false, detail: "URLhaus check unavailable.", available: false };

  const pageFetch = await fetchPage(fetchImpl, normalizedUrl);
  const page = await inspectPage(pageFetch, host);

  const allowlisted = isAllowlisted(host);
  const userContent = isUserContentHost(host);
  const reputationListed = safeBrowsing.listed || urlhaus.listed;
  const hasPageContent = pageFetch.ok && Boolean(page.statusCode) && Boolean(page.bodyText);

  const risk = calculateRiskSignals({
    host,
    normalizedUrl,
    page,
    typo,
    safeBrowsing,
    urlhaus,
    allowlisted,
  });

  let finalScore = risk.score;
  let isKnownSite = false;
  // Known-site cap does NOT apply to user-content hosts (anyone can publish there).
  if (allowlisted && !reputationListed && !userContent) {
    isKnownSite = true;
    finalScore = Math.min(finalScore, 15);
  }

  let verdict: VerdictTier;
  let explanation: string;
  let recommendedAction: string;

  const noReputationData = !safeBrowsing.available && !urlhaus.available;
  if (!hasPageContent && noReputationData && !reputationListed) {
    verdict = "Inconclusive";
    if (pageFetch.ssrfBlocked) {
      explanation =
        "Page not fetched (private/internal address). Result based on URL and reputation checks only.";
    } else {
      explanation =
        "We couldn't load this site (it may block automated tools). Result based on URL and reputation checks only.";
    }
    recommendedAction =
      "Proceed with caution. The site could not be reached, so this is based on the URL structure only.";
  } else if (isKnownSite) {
    verdict = "Safe";
    explanation =
      `Known site (${host}) on the trusted allowlist, with no threat-feed listing. Score capped at 15/100.`;
    recommendedAction =
      "This is a recognized, trusted domain. Proceed with normal caution.";
  } else {
    verdict = tierFromScore(finalScore);
    const signalDescriptions = risk.signals.map((s) => s.detail).join(" ");
    explanation =
      risk.signals.length > 0
        ? `Risk score ${finalScore}/100. ${signalDescriptions}`
        : `Risk score ${finalScore}/100. No phishing signals detected.`;
    if (finalScore >= 80) {
      recommendedAction = "Avoid this URL. Do not enter any credentials.";
    } else if (finalScore >= 60) {
      recommendedAction = "Proceed with caution — verify the site independently before use.";
    } else if (finalScore >= 30) {
      recommendedAction = "Low risk — proceed with normal caution.";
    } else {
      recommendedAction = "Proceed with normal caution.";
    }
  }

  const checks: AnalysisCheck[] = [];
  checks.push({
    name: "Input validation",
    status: "pass",
    detail: `Normalized to ${normalizedUrl}`,
  });

  if (dns.resolved === true) {
    checks.push({ name: "DNS resolution", status: "pass", detail: `Host "${host}" resolves (domain exists).` });
  } else if (dns.resolved === false) {
    checks.push({ name: "DNS resolution", status: "warn", detail: dns.reason ?? "Domain does not exist." });
  } else {
    checks.push({ name: "DNS resolution", status: "unavailable", detail: dns.reason ?? "Could not verify DNS." });
  }

  checks.push({
    name: "Google Safe Browsing",
    status: safeBrowsing.listed ? "fail" : safeBrowsing.available ? "pass" : "unavailable",
    detail: safeBrowsing.detail,
  });
  checks.push({
    name: "URLhaus",
    status: urlhaus.listed ? "fail" : urlhaus.available ? "pass" : "unavailable",
    detail: urlhaus.detail,
  });

  if (typo.isTyposquat) {
    checks.push({ name: "Typosquatting", status: "fail", detail: typo.reason });
  } else {
    checks.push({ name: "Typosquatting", status: "pass", detail: "No typosquatting against protected brands." });
  }

  if (pageFetch.ssrfBlocked) {
    checks.push({
      name: "Live page fetch",
      status: "unavailable",
      detail: `Page not fetched (private/internal address: ${pageFetch.ssrfBlockedHost}). No risk added.`,
    });
  } else if (page.blocked) {
    checks.push({
      name: "HTTP block",
      status: "unavailable",
      detail: `Site returned HTTP ${page.statusCode} (blocked). No risk added.`,
    });
  } else if (page.timedOut || page.fetchError) {
    checks.push({ name: "Live page fetch", status: "unavailable", detail: page.fetchError ?? "Page fetch timed out. No risk added." });
  } else if (pageFetch.ok) {
    checks.push({
      name: "Live page fetch",
      status: "pass",
      detail: `HTTP ${page.statusCode} — ${page.finalUrl}`,
    });
    if (page.redirectedCrossDomain) {
      checks.push({ name: "Cross-domain redirect", status: "warn", detail: `Redirected to ${page.finalHost}.` });
    }
    if (page.hasCredentialForm) {
      checks.push({
        name: "Credential form",
        status: "warn",
        detail: page.forms.some((f) => f.postsToDifferentDomain)
          ? "Credential form posts to a different domain."
          : "Credential form present on the page.",
      });
    }
    if (page.scamPatterns.length > 0) {
      checks.push({ name: "Scam language", status: "warn", detail: `Detected: ${page.scamPatterns.join(", ")}.` });
    }
    if (page.impersonationSignals.length > 0) {
      checks.push({ name: "Impersonation signals", status: "warn", detail: `Claims: ${page.impersonationSignals.join(", ")}.` });
    }
    if (!page.https) {
      checks.push({ name: "HTTPS", status: "warn", detail: "Not served over an encrypted connection." });
    }
  }

  if (allowlisted && !reputationListed) {
    checks.push({ name: "Trusted allowlist", status: "pass", detail: `Known site (${getRegistrableDomain(host)}) — score capped at 15.` });
  }

  return {
    url: inputUrl,
    normalizedUrl,
    finalUrl: page.finalUrl,
    redirectChain: pageFetch.redirectChain,
    verdict,
    riskScore: finalScore,
    explanation,
    recommendedAction,
    dnsResolved: dns.resolved,
    contributingSignals: risk.signals.map((s) => `${s.detail} (+${s.points})`),
    checks,
  };
}
