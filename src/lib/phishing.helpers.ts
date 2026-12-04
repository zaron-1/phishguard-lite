/* ================================================================
   PhishGuard URL analyzer — pure, testable logic.
   No react-start / supabase imports. Accepts an optional `fetch`
   implementation and `env` object so tests can run offline.
   ================================================================ */

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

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

export type ReputationStatus =
  | "clean"
  | "no_results"
  | "malicious"
  | "suspicious"
  | "authentication_failure"
  | "unavailable"
  | "not_configured"
  | "pending"
  | "not_analyzed";

export interface ReputationResult {
  listed: boolean;
  detail: string;
  available: boolean;
  status?: ReputationStatus;
  counts?: { malicious: number; suspicious: number; harmless: number; undetected: number };
  analyzedAt?: string | null;
}

export type RedirectClassification =
  | "success" | "redirect" | "forbidden" | "bot_protection" | "captcha"
  | "rate_limited" | "network_error" | "timeout" | "tls_error"
  | "server_error" | "not_found" | "blocked";

export interface RedirectHop {
  url: string;
  status: number | null;
  classification: RedirectClassification;
  method: "HEAD" | "GET";
}

export interface RedirectVerification {
  /** True when the chain reached an explicit terminal outcome (never "pending"). */
  completed: boolean;
  /** Only set when an HTTP response was actually observed at the end of the chain. */
  finalUrl: string | null;
  hopCount: number;
  loopDetected: boolean;
  limitReached: boolean;
  ssrfBlocked: boolean;
  /** A redirect was actually observed in the chain. */
  chainObserved: boolean;
  /** Every hop was followed to a terminal HTTP response with a validated destination. */
  behaviorVerified: boolean;
  /** The terminal destination was confirmed, not merely observed. */
  destinationVerified: boolean;
  /** A 403/bot/CAPTCHA/429 response was the terminal outcome. */
  accessRestricted: boolean;
  /** The chain or destination could not be fully confirmed. */
  verificationIncomplete: boolean;
  /** Always an explicit human-readable explanation of the outcome. */
  reason: string;
  hops: RedirectHop[];
  chain: string[];
}

export type VerificationStatus =
  | "Verified" | "Clean" | "Malicious" | "Suspicious" | "Inconclusive"
  | "Not configured" | "Access restricted" | "Verification incomplete";

export interface AnalysisResult {
  url: string;
  normalizedUrl: string;
  hostname: string | null;
  urlClassification: string;
  videoId: string | null;
  finalUrl: string | null;
  redirectChain: string[];
  verdict: VerdictTier;
  riskScore: number;
  /** Explicit threat-only score; always equal to riskScore (no verification penalties). */
  threatScore: number;
  verificationStatus: VerificationStatus;
  verificationCoverage: "complete" | "partial" | "none";
  verificationNotes: string[];
  redirectVerification: RedirectVerification;
  explanation: string;
  recommendedAction: string;
  dnsResolved: boolean | null;
  contributingSignals: string[];
  checks: AnalysisCheck[];
}

export interface FetchDiagnostic {
  host: string;
  method: "HEAD" | "GET";
  status: number | null;
  redirectCount: number;
  durationMs: number;
  errorType: string | null;
  errorMessage: string | null;
  timedOut: boolean;
}

export interface AnalyzeDeps {
  fetch?: typeof fetch;
  dns?: typeof import("node:dns/promises");
  env?: Record<string, string | undefined>;
  maxRedirects?: number;
  /** Explicit opt-in before submitting a user-supplied URL to VirusTotal. */
  allowVtSubmission?: boolean;
  /** Opt-in, temporary diagnostics. Receives no headers, cookies or bodies. */
  fetchLog?: (entry: FetchDiagnostic) => void;
}

/**
 * Server-only runtime env lookup. Call at request time: on Cloudflare Workers,
 * bindings are not available at module scope. Secrets reach the Worker through
 * `process.env` when nodejs_compat + nodejs_compat_populate_process_env are on
 * (default for compatibility dates >= 2025-04-01). Nitro also exposes the same
 * bindings on `globalThis.__env__` for the current request. Nothing here is
 * imported into client bundles: phishing.functions.ts is a createServerFn.
 */
function getEnv(deps: AnalyzeDeps, key: string): string | undefined {
  const fromDeps = deps.env?.[key];
  if (fromDeps) return fromDeps;
  try {
    const fromProcess = (
      globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
    ).process?.env?.[key];
    if (fromProcess) return fromProcess;
  } catch {
    /* process may not exist in every runtime */
  }
  const bindings = (globalThis as unknown as { __env__?: Record<string, unknown> }).__env__;
  const value = bindings?.[key];
  return typeof value === "string" && value ? value : undefined;
}

const myFetch = (deps: AnalyzeDeps) => deps.fetch ?? fetch;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Cloudflare Workers cannot execute node:http(s).request with the `lookup`
 * option, and Workers fetch offers no connection-level IP pinning for
 * arbitrary third-party hosts (`cf.resolveOverride` only applies inside our
 * own Cloudflare zone and takes a hostname, not a validated IP). We therefore
 * keep pre-flight DNS + SSRF validation and per-hop redirect validation, but
 * the Workers path cannot guarantee the socket uses the validated IP: a
 * DNS-rebinding race remains. Do not deploy this path against untrusted URLs
 * until an egress proxy with validated connection pinning is in place.
 */
function isCloudflareWorkers(): boolean {
  return (
    (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
    typeof (globalThis as { WebSocketPair?: unknown }).WebSocketPair === "function"
  );
}

function sanitizeDiagnosticMessage(message: string): string {
  return String(message ?? "")
    .replace(/https?:\/\/[^\s"'<>]+/g, (value) => {
      try { return new URL(value).host; } catch { return "[url]"; }
    })
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/(?:bearer|authorization|api[-_]?key|token)\s*[=:]\s*\S+/gi, "[redacted]")
    .slice(0, 200);
}

function isTlsError(error: Error | null): boolean {
  if (!error) return false;
  const code = (error as NodeJS.ErrnoException).code ?? "";
  return /CERT|TLS|SSL/i.test(code) || /certificate|\btls\b|\bssl\b/i.test(error.message);
}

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

export function recognizeYouTubeUrl(url: string): {
  classification: string;
  videoId: string | null;
} {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { classification: "Unrecognized URL", videoId: null };
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (!["youtube.com", "m.youtube.com", "youtu.be"].includes(host)) {
    return { classification: "Standard URL", videoId: null };
  }

  let videoId: string | null = null;
  if (host === "youtu.be") {
    videoId = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
  } else if (parsed.pathname === "/watch") {
    videoId = parsed.searchParams.get("v");
  } else {
    const match = parsed.pathname.match(/^\/(?:shorts|embed)\/([^/]+)/);
    videoId = match?.[1] ?? null;
  }

  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return { classification: "YouTube URL (video ID not recognized)", videoId: null };
  }

  return {
    classification: host === "youtu.be"
      ? "Recognized YouTube short link"
      : "Recognized YouTube video link",
    videoId,
  };
}

/* ================================================================
   DNS check (separate from HTTP)
   ================================================================ */

export async function checkDns(
  host: string,
  deps: AnalyzeDeps = {}
): Promise<{
  resolved: boolean | null;
  reason: string | null;
}> {
  let dnsMod: typeof import("node:dns/promises") | null = null;
  if (deps.dns) {
    dnsMod = deps.dns;
  } else {
    try {
      dnsMod = await import("node:dns/promises");
    } catch {
      return {
        resolved: null,
        reason: "DNS lookup not available in this runtime.",
      };
    }
  }

  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(":")) {
    return { resolved: true, reason: null };
  }

  try {
    const results = await Promise.allSettled([
      dnsMod!.resolve(host, "A"),
      dnsMod!.resolve(host, "AAAA"),
    ]);
    if (results.some((result) => result.status === "fulfilled")) {
      return { resolved: true, reason: null };
    }
    const errors = results
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason as { code?: string });
    if (errors.length > 0 && errors.every((e) =>
      e.code === "ENOTFOUND" || e.code === "NXDOMAIN" || e.code === "EAI_NONAME",
    )) {
      return {
        resolved: false,
        reason: "DNS returned NXDOMAIN; the hostname is currently unresolved. This alone does not establish expiration or maliciousness.",
      };
    }
    return { resolved: null, reason: "DNS lookup unavailable." };
  } catch {
    return { resolved: null, reason: "DNS lookup unavailable." };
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
  "chatgpt.com",
  "openai.com",
  "anthropic.com",
  "claude.ai",
  "google.com",
  "microsoft.com",
  "github.com",
  "apple.com",
  "amazon.com",
  "wikipedia.org",
  "linkedin.com",
  "twitter.com",
  "x.com",
  "instagram.com",
  "whatsapp.com",
  "facebook.com",
  "netflix.com",
  "paypal.com",
  "cac.gov.ng",
  "gov.ng",
  "cloudflare.com",
  "youtube.com",
  "developer.mozilla.org",
  "stackoverflow.com",
  "reddit.com",
  "nytimes.com",
  "bbc.com",
  "reuters.com",
]);

export function isAllowlisted(host: string): boolean {
  if (isUserContentHost(host)) return false;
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
/** Only a small slice of a 403 body is inspected for bot/CAPTCHA markers. */
const MAX_INSPECTION_BYTES = 8 * 1024;

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function getMaxRedirects(deps: AnalyzeDeps): number {
  const configured = deps.maxRedirects ??
    Number(getEnv(deps, "URL_ANALYZER_MAX_REDIRECTS") ?? MAX_REDIRECTS);
  return Number.isFinite(configured)
    ? Math.max(0, Math.min(10, Math.floor(configured)))
    : MAX_REDIRECTS;
}

function emptyRedirectVerification(reason: string): RedirectVerification {
  return {
    completed: true,
    finalUrl: null,
    hopCount: 0,
    loopDetected: false,
    limitReached: false,
    ssrfBlocked: false,
    chainObserved: false,
    behaviorVerified: false,
    destinationVerified: false,
    accessRestricted: false,
    verificationIncomplete: true,
    reason,
    hops: [],
    chain: [],
  };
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

export function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) {
    const lower = ip.toLowerCase();
    if (lower === "::" || lower === "::1" || lower.startsWith("fc") ||
      lower.startsWith("fd") || /^(?:fe[89ab])/.test(lower) || lower.startsWith("ff") ||
      lower.startsWith("2001:db8:")) return true;
    const mapped = lower.match(/::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return isPrivateIpv4(mapped[1]);
    const [firstLabel, secondLabel] = lower.split(":");
    const first = Number.parseInt(firstLabel || "0", 16);
    const second = Number.parseInt(secondLabel || "0", 16);
    if (
      first === 0x2001 && second <= 0x01ff ||
      first === 0x2002 ||
      first === 0x3fff && second <= 0x000f
    ) return true;
    return first < 0x2000 || first > 0x3fff;
  }
  const m = ip.match(IPV4_RE);
  if (!m || m.slice(1).some((part) => Number(part) > 255)) return true;
  const [a, b, c] = m.slice(1).map(Number);
  if (isPrivateIpv4(ip)) return true;
  return a === 0 || a === 100 && b >= 64 && b <= 127 ||
    a === 192 && b === 0 || a === 192 && b === 0 && c === 2 ||
    a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) ||
    a === 203 && b === 0 && c === 113 || a >= 224;
}

export async function resolveHostIps(
  host: string,
  deps: AnalyzeDeps = {},
): Promise<string[]> {
  const resolvedHost = host.replace(/^\[|\]$/g, "");
  // If the host is already a literal IP, check it directly.
  if (IPV4_RE.test(resolvedHost) || resolvedHost.includes(":")) {
    return [resolvedHost];
  }
  let dnsMod = deps.dns;
  if (!dnsMod) {
    try {
      dnsMod = await import("node:dns/promises");
    } catch {
      return [];
    }
  }
  const results = await Promise.allSettled([
    dnsMod.resolve4(resolvedHost),
    dnsMod.resolve6(resolvedHost),
  ]);
  return results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
}

interface SingleRequest {
  status: number | null;
  headers: Headers;
  body: string | null;
  error: Error | null;
  timedOut: boolean;
  finalUrl: string;
  tlsVerified: boolean | null;
}

async function requestOnce(
  fetchImpl: typeof fetch,
  url: string,
  method: "HEAD" | "GET",
  pinnedIp: string,
  useNativeTransport: boolean,
): Promise<SingleRequest> {
  let lastError: Error | null = null;
  let timedOut = false;
  const maxRetries = method === "HEAD" ? 0 : FETCH_RETRIES;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (useNativeTransport) {
        return await nativeRequest(url, method, pinnedIp);
      }
      const res = await fetchImpl(url, {
        method,
        headers: BROWSER_HEADERS,
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      let body: string | null = null;
      if (method === "GET" && res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (!value || done) break;
          const remaining = MAX_BODY_BYTES - total;
          chunks.push(value.subarray(0, remaining));
          total += Math.min(value.length, remaining);
          if (value.length > remaining) {
            await reader.cancel();
            break;
          }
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
        tlsVerified: null,
      };
    } catch (e) {
      lastError = e instanceof Error ? e : new Error("request failed");
      if (
        lastError.name === "AbortError" ||
        lastError.name === "TimeoutError" ||
        (lastError as NodeJS.ErrnoException).code === "ABORT_ERR"
      ) {
        timedOut = true;
      }
      if (attempt < maxRetries) {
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
    tlsVerified: isTlsError(lastError) ? false : null,
  };
}

async function nativeRequest(
  address: string,
  method: "HEAD" | "GET",
  pinnedIp: string,
): Promise<SingleRequest> {
  const url = new URL(address);
  const family = pinnedIp.includes(":") ? 6 : 4;
  const pinnedLookup = (
    _hostname: string,
    _options: import("node:dns").LookupOptions,
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | import("node:dns").LookupAddress[],
      family?: number,
    ) => void,
  ) => callback(null, pinnedIp, family);
  return await new Promise<SingleRequest>((resolve, reject) => {
    const requestOptions = {
      hostname: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port || undefined,
      path: `${url.pathname}${url.search}`,
      method,
      headers: BROWSER_HEADERS,
      lookup: pinnedLookup,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      autoSelectFamily: false,
    };
    const onResponse = (res: import("node:http").IncomingMessage) => {
      const chunks: Buffer[] = [];
      let total = 0;
      let completed = false;
      const finish = (truncate = false) => {
        if (completed) return;
        completed = true;
        if (truncate) res.destroy();
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) headers.set(key, value.join(", "));
          else if (value) headers.set(key, value);
        }
        resolve({
          status: res.statusCode ?? null,
          headers,
          body: method === "GET" ? Buffer.concat(chunks).toString("utf8") : null,
          error: null,
          timedOut: false,
          finalUrl: address,
          tlsVerified: url.protocol === "https:" ? true : null,
        });
      };
      res.on("error", (error) => {
        if (!completed) reject(error);
      });
      res.on("data", (chunk: Buffer | string) => {
        if (method !== "GET" || total >= MAX_BODY_BYTES) return;
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const accepted = bytes.subarray(0, MAX_BODY_BYTES - total);
        chunks.push(accepted);
        total += accepted.length;
        if (accepted.length < bytes.length || total === MAX_BODY_BYTES) finish(true);
      });
      res.on("end", () => finish());
    };
    const req = url.protocol === "https:"
      ? httpsRequest({
        ...requestOptions,
        servername: url.hostname.includes(":") ? undefined : url.hostname,
      }, onResponse)
      : httpRequest(requestOptions, onResponse);
    req.on("error", reject);
    req.end();
  });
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
  failureKind: "timeout" | "blocked" | "http" | "dns" | "fetch" | "redirect" | "tls" | null;
  statusClass:
    | "success"
    | "redirect"
    | "forbidden"
    | "not_found"
    | "rate_limited"
    | "server_error"
    | "http_error"
    | "timeout"
    | "tls_error"
    | "network_error"
    | null;
  tlsVerified: boolean | null;
}

export async function fetchPage(
  fetchImpl: typeof fetch,
  inputUrl: string,
  deps: AnalyzeDeps = {},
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
  let failureKind: PageFetch["failureKind"] = null;
  let statusClass: PageFetch["statusClass"] = null;
  let tlsVerified: boolean | null = null;
  const maxRedirects = getMaxRedirects(deps);
  // Workers use standard fetch; native node:http(s) rejects `lookup` there.
  // DNS/SSRF validation below still runs for every hop in both transports.
  const useNativeTransport =
    !isCloudflareWorkers() && deps.fetch === undefined && fetchImpl === globalThis.fetch;

  function logRequest(
    method: "HEAD" | "GET",
    targetUrl: string,
    started: number,
    res: SingleRequest,
  ): void {
    deps.fetchLog?.({
      host: parseHostFromUrl(targetUrl) ?? "",
      method,
      status: res.status,
      redirectCount: chain.length,
      durationMs: Date.now() - started,
      errorType: res.error?.name ?? null,
      errorMessage: res.error ? sanitizeDiagnosticMessage(res.error.message) : null,
      timedOut: res.timedOut,
    });
  }

  async function resolveAndValidate(targetUrl: string): Promise<string | null> {
    const host = parseHostFromUrl(targetUrl);
    if (!host) {
      failureKind = "redirect";
      return null;
    }
    const ips = await resolveHostIps(host, deps);
    if (ips.length === 0) {
      failureKind = "dns";
      error = "Destination DNS could not be verified.";
      return null;
    }
    if (ips.some((ip) => isPrivateIp(ip))) {
      ssrfBlocked = true;
      ssrfBlockedHost = host;
      failureKind = "blocked";
      return null;
    }
    return ips[0];
  }

  const firstIp = await resolveAndValidate(inputUrl);
  if (!firstIp) {
    return {
      ok: false,
      status: null,
      finalUrl: inputUrl,
      redirectChain: [],
      body: "",
      contentType: null,
      error: failureKind === "dns" ? "Destination DNS could not be verified." : null,
      timedOut: false,
      blocked: failureKind === "blocked",
      ssrfBlocked,
      ssrfBlockedHost,
      failureKind,
      statusClass: null,
      tlsVerified: null,
    };
  }

  const headStarted = Date.now();
  logRequest("HEAD", url, headStarted, await requestOnce(fetchImpl, url, "HEAD", firstIp, useNativeTransport));

  for (let hop = 0; hop <= maxRedirects; hop++) {
    chain.push(url);
    const pinnedIp = hop === 0 ? firstIp : await resolveAndValidate(url);
    if (!pinnedIp) break;
    const getStarted = Date.now();
    const res = await requestOnce(fetchImpl, url, "GET", pinnedIp, useNativeTransport);
    logRequest("GET", url, getStarted, res);
    finalStatus = res.status;
    resolvedUrl = res.finalUrl;
    timedOut = res.timedOut;
    tlsVerified = res.tlsVerified;

    if (res.error) {
      error = sanitizeDiagnosticMessage(res.error.message);
      if (res.timedOut) {
        failureKind = "timeout";
        statusClass = "timeout";
      } else if (isTlsError(res.error)) {
        failureKind = "tls";
        statusClass = "tls_error";
      } else {
        failureKind = "fetch";
        statusClass = "network_error";
      }
      break;
    }

    finalContentType = res.headers.get("content-type") ?? null;

    if (finalStatus !== null && REDIRECT_STATUSES.has(finalStatus)) {
      const loc = res.headers.get("location");
      if (loc && hop < maxRedirects) {
        try {
          const nextUrl = new URL(loc, url);
          if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
            failureKind = "redirect";
            statusClass = "redirect";
            break;
          }
          url = nextUrl.href;
          continue;
        } catch {
          failureKind = "redirect";
          statusClass = "redirect";
          break;
        }
      }
      failureKind = "redirect";
      statusClass = "redirect";
      break;
    }

    finalBody = res.body ?? "";

    if (finalStatus === 200) {
      statusClass = "success";
    } else if (finalStatus === 403) {
      // Forbidden / bot protection means unverified, never malicious by itself.
      blocked = true;
      failureKind = "blocked";
      statusClass = "forbidden";
      error = "Access forbidden (possible bot protection).";
    } else if (finalStatus === 404) {
      failureKind = "http";
      statusClass = "not_found";
      error = "Page not found.";
    } else if (finalStatus === 429) {
      blocked = true;
      failureKind = "blocked";
      statusClass = "rate_limited";
      error = "Rate limited by destination.";
    } else if (finalStatus !== null && finalStatus >= 500) {
      failureKind = "http";
      statusClass = "server_error";
      error = "Remote server error.";
    } else if (finalStatus !== null && finalStatus >= 400) {
      failureKind = "http";
      statusClass = "http_error";
      error = `HTTP ${finalStatus}.`;
    }
    break;
  }

  if (timedOut && !failureKind) {
    failureKind = "timeout";
    statusClass = "timeout";
  }

  return {
    ok: !error && !ssrfBlocked && !failureKind,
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
    failureKind,
    statusClass,
    tlsVerified,
  };
}

/* ================================================================
   Redirect verification (independent of the page-body fetch)
   ================================================================ */

const CAPTCHA_MARKERS = [
  /captcha/i, /recaptcha/i, /hcaptcha/i, /turnstile/i,
  /verify you(?:'re| are) human/i,
];

const BOT_MARKERS = [
  ...CAPTCHA_MARKERS,
  /cf-browser-verification/i, /cf_chl_/i, /challenge/i,
  /access denied/i, /unusual traffic/i, /are you a robot/i,
  /human verification/i, /checking your browser/i,
  /ddos protection/i, /request blocked/i,
];

function classifyForbiddenBody(body: string | null): RedirectClassification {
  const text = (body ?? "").slice(0, MAX_INSPECTION_BYTES);
  if (CAPTCHA_MARKERS.some((marker) => marker.test(text))) return "captcha";
  if (BOT_MARKERS.some((marker) => marker.test(text))) return "bot_protection";
  return "forbidden";
}

function classifyRedirectStatus(status: number | null): RedirectClassification {
  if (status === null) return "network_error";
  if (status >= 300 && status < 400) return "redirect";
  if (status >= 200 && status < 300) return "success";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server_error";
  if (status === 403) return "forbidden";
  return "blocked";
}

/** Fragments never affect a request, so they are ignored when spotting loops. */
function redirectLoopKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url;
  }
}

function describeRedirectOutcome(
  classification: RedirectClassification,
  status: number | null,
  url: string,
): string {
  const at = `at ${url}`;
  switch (classification) {
    case "success":
      return `Verified HTTP ${status} ${at}.`;
    case "captcha":
      return `HTTP 403 ${at} served a CAPTCHA challenge; access restricted, no risk added.`;
    case "bot_protection":
      return `HTTP 403 ${at} served a bot-protection challenge; access restricted, no risk added.`;
    case "forbidden":
      return `HTTP 403 ${at}; access forbidden, destination not verified, no risk added.`;
    case "rate_limited":
      return `HTTP 429 ${at}; rate limited, destination not verified, no risk added.`;
    case "not_found":
      return `HTTP 404 ${at}; destination not found.`;
    case "server_error":
      return `HTTP ${status} ${at}; remote server error.`;
    case "timeout":
      return `Request timed out ${at}; destination not verified.`;
    case "tls_error":
      return `TLS certificate validation failed ${at}; destination not verified.`;
    case "network_error":
      return `Network error ${at}; destination not verified.`;
    case "blocked":
      return status === null
        ? `Request to ${url} was blocked before connecting (prohibited address or invalid URL).`
        : `HTTP ${status} ${at}; destination request blocked.`;
    case "redirect":
      return `HTTP ${status} ${at} is a redirect without a usable destination.`;
  }
}

/**
 * Follows redirects with manual handling and per-hop DNS/SSRF validation.
 * This is deliberately independent of `fetchPage`: a failed page-body fetch
 * must still produce a completed, explicit redirect verdict. Standard fetch
 * is used in every runtime (including Cloudflare Workers); no node:https
 * `lookup`/connection pinning is introduced here and TLS verification stays
 * enabled by the platform fetch implementation.
 */
export async function verifyRedirects(
  fetchImpl: typeof fetch,
  inputUrl: string,
  deps: AnalyzeDeps = {},
): Promise<RedirectVerification> {
  const chain: string[] = [];
  const hops: RedirectHop[] = [];
  const seen = new Set<string>();
  const maxRedirects = getMaxRedirects(deps);
  let finalUrl: string | null = null;
  let loopDetected = false;
  let limitReached = false;
  let ssrfBlocked = false;
  let reason = "Redirect verification did not produce a result.";

  function logRequest(
    method: "HEAD" | "GET",
    targetUrl: string,
    started: number,
    res: SingleRequest,
  ): void {
    deps.fetchLog?.({
      host: parseHostFromUrl(targetUrl) ?? "",
      method,
      status: res.status,
      redirectCount: chain.length,
      durationMs: Date.now() - started,
      errorType: res.error?.name ?? null,
      errorMessage: res.error ? sanitizeDiagnosticMessage(res.error.message) : null,
      timedOut: res.timedOut,
    });
  }

  async function resolveAndValidate(targetUrl: string): Promise<{
    ok: boolean;
    ip: string | null;
    ssrfBlocked: boolean;
    reason: string;
  }> {
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return { ok: false, ip: null, ssrfBlocked: false, reason: `Invalid redirect URL: ${targetUrl}.` };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        ok: false,
        ip: null,
        ssrfBlocked: false,
        reason: `Unsupported URL protocol "${parsed.protocol}"; only http and https are followed.`,
      };
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) {
      return { ok: false, ip: null, ssrfBlocked: false, reason: "Destination URL has no hostname." };
    }
    const ips = await resolveHostIps(host, deps);
    if (ips.length === 0) {
      return {
        ok: false,
        ip: null,
        ssrfBlocked: false,
        reason: `Destination DNS could not be verified for "${host}".`,
      };
    }
    if (ips.some((ip) => isPrivateIp(ip))) {
      return {
        ok: false,
        ip: null,
        ssrfBlocked: true,
        reason: `Redirect destination "${host}" resolves to a prohibited private, loopback, or link-local address.`,
      };
    }
    return { ok: true, ip: ips[0] ?? null, ssrfBlocked: false, reason: "" };
  }

  let url = inputUrl;
  let redirectsFollowed = 0;

  for (;;) {
    const key = redirectLoopKey(url);
    if (seen.has(key)) {
      loopDetected = true;
      reason = `Redirect loop detected: "${url}" was already visited in the chain (${chain.join(" → ")}). Verification stopped.`;
      break;
    }
    seen.add(key);
    chain.push(url);

    const validated = await resolveAndValidate(url);
    if (!validated.ok) {
      if (validated.ssrfBlocked) ssrfBlocked = true;
      hops.push({
        url,
        status: null,
        classification: validated.ssrfBlocked ? "blocked" : "network_error",
        method: "HEAD",
      });
      reason = validated.reason;
      break;
    }

    const headStarted = Date.now();
    // `false` keeps every hop on standard fetch (Workers-compatible) while the
    // DNS/SSRF checks above still gate each destination.
    const head = await requestOnce(fetchImpl, url, "HEAD", validated.ip ?? "", false);
    logRequest("HEAD", url, headStarted, head);

    if (head.error) {
      const classification: RedirectClassification = head.timedOut
        ? "timeout"
        : isTlsError(head.error)
          ? "tls_error"
          : "network_error";
      hops.push({ url, status: head.status, classification, method: "HEAD" });
      reason = describeRedirectOutcome(classification, head.status, url);
      break;
    }

    const status = head.status;

    if (status === 403) {
      // Do not abandon on 403: a bounded GET of the SAME validated URL can
      // distinguish bot/CAPTCHA interstitials from a plain access denial.
      const getStarted = Date.now();
      const inspect = await requestOnce(fetchImpl, url, "GET", validated.ip ?? "", false);
      logRequest("GET", url, getStarted, inspect);
      const classification = inspect.error ? "forbidden" : classifyForbiddenBody(inspect.body);
      hops.push({ url, status, classification, method: "GET" });
      finalUrl = url;
      reason = describeRedirectOutcome(classification, status, url);
      break;
    }

    const classification = classifyRedirectStatus(status);
    hops.push({ url, status, classification, method: "HEAD" });

    if (classification === "redirect") {
      const loc = head.headers.get("location");
      if (!loc) {
        reason = `HTTP ${status} ${url} had no Location header; redirect could not be followed.`;
        break;
      }
      if (redirectsFollowed >= maxRedirects) {
        limitReached = true;
        reason = `Redirect limit of ${maxRedirects} reached at "${url}"; chain could not be fully verified.`;
        break;
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(loc, url);
      } catch {
        reason = `Invalid redirect Location "${loc}" returned by "${url}".`;
        break;
      }
      if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
        reason = `Redirect to unsupported protocol "${nextUrl.protocol}" from "${url}" was not followed.`;
        break;
      }
      url = nextUrl.href;
      redirectsFollowed++;
      continue;
    }

    // A terminal HTTP response was observed — this is the real destination.
    finalUrl = url;
    reason = describeRedirectOutcome(classification, status, url);
    break;
  }

  const chainObserved = chain.length > 0;
  const terminal = hops[hops.length - 1] ?? null;
  const accessRestricted =
    terminal?.classification === "forbidden" ||
    terminal?.classification === "bot_protection" ||
    terminal?.classification === "captcha" ||
    terminal?.classification === "rate_limited";
  // A 403 is an observed response, not proof that redirect behaviour or the
  // destination was verified. Only a terminal success response confirms both.
  const behaviorVerified =
    chainObserved &&
    !loopDetected &&
    !limitReached &&
    !ssrfBlocked &&
    terminal?.status !== null &&
    terminal?.classification === "success";
  const destinationVerified = behaviorVerified && finalUrl !== null;

  return {
    completed: true,
    finalUrl,
    hopCount: hops.length,
    loopDetected,
    limitReached,
    ssrfBlocked,
    chainObserved,
    behaviorVerified,
    destinationVerified,
    accessRestricted,
    verificationIncomplete: !behaviorVerified || !destinationVerified,
    reason,
    hops,
    chain,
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
      status: "not_configured",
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
      const authenticationFailure = res.status === 401 || res.status === 403;
      return {
        listed: false,
        detail: authenticationFailure
          ? `Google Safe Browsing authentication failed (HTTP ${res.status}).`
          : `Google Safe Browsing unavailable (HTTP ${res.status}).`,
        available: false,
        status: authenticationFailure ? "authentication_failure" : "unavailable",
      };
    }
    const json = await res.json();
    const matches = json.matches ?? [];
    if (matches.length > 0) {
      const types = [...new Set(matches.map((m: any) => m.threatType))].join(", ");
      return {
        listed: true,
        detail: `Google Safe Browsing flagged: ${types}.`,
        available: true,
        status: "malicious",
      };
    }
    return {
      listed: false,
      detail: "Google Safe Browsing: clean.",
      available: true,
      status: "clean",
    };
  } catch {
    return {
      listed: false,
      detail: "Safe Browsing check unavailable.",
      available: false,
      status: "unavailable",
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
      status: "not_configured",
    };
  }
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return { listed: false, detail: "URLhaus: invalid URL.", available: false, status: "unavailable" };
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
      const authenticationFailure = res.status === 401 || res.status === 403;
      return {
        listed: false,
        detail: authenticationFailure
          ? `URLhaus authentication failed (HTTP ${res.status}).`
          : `URLhaus unavailable (HTTP ${res.status}).`,
        available: false,
        status: authenticationFailure ? "authentication_failure" : "unavailable",
      };
    }
    const json = await res.json();
    // URLhaus "no_results" is a successful query with no matching records,
    // distinct from a clean report returned for a known host.
    if (json.query_status !== "ok" && json.query_status !== "no_results") {
      return {
        listed: false,
        detail: `URLhaus unavailable (query status: ${json.query_status ?? "unknown"}).`,
        available: false,
        status: "unavailable",
      };
    }
    if (json.blacklist) {
      return {
        listed: true,
        detail: `URLhaus lists this host as malicious (${json.blacklist?.threat ?? "unknown threat"}).`,
        available: true,
        status: "malicious",
      };
    }
    if (json.query_status === "no_results") {
      return {
        listed: false,
        detail: "URLhaus: no results for this host.",
        available: true,
        status: "no_results",
      };
    }
    return {
      listed: false,
      detail: "URLhaus: clean; host is not listed.",
      available: true,
      status: "clean",
    };
  } catch {
    return {
      listed: false,
      detail: key ? "URLhaus check unavailable." : "URLhaus: no Auth-Key configured.",
      available: false,
      status: key ? "unavailable" : "not_configured",
    };
  }
}

const VT_API = "https://www.virustotal.com/api/v3";

function vtUnavailable(detail: string, status: ReputationStatus = "unavailable"): ReputationResult {
  // Never treat an unavailable/error response as a malicious verdict.
  return { listed: false, detail, available: false, status };
}

type VtCounts = { malicious: number; suspicious: number; harmless: number; undetected: number };

function vtTimestamp(value: unknown): string | null {
  if (typeof value === "number" && value > 0) return new Date(value * 1000).toISOString();
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function vtStatsFrom(attributes: unknown): VtCounts | null {
  const attrs = attributes as { last_analysis_stats?: unknown; stats?: unknown } | undefined;
  const stats = attrs?.last_analysis_stats ?? attrs?.stats;
  if (!stats || typeof stats !== "object") return null;
  const values = stats as Record<string, unknown>;
  return {
    malicious: Number(values.malicious) || 0,
    suspicious: Number(values.suspicious) || 0,
    harmless: Number(values.harmless) || 0,
    undetected: Number(values.undetected) || 0,
  };
}

function vtResultFromStats(stats: VtCounts, attributes?: unknown): ReputationResult {
  const attrs = attributes as { last_analysis_date?: unknown; date?: unknown } | undefined;
  const analyzedAt = vtTimestamp(attrs?.last_analysis_date ?? attrs?.date);
  const counts = `Counts: ${stats.malicious} malicious, ${stats.suspicious} suspicious, ${stats.harmless} harmless, ${stats.undetected} undetected`;
  const when = analyzedAt ? ` Analysis: ${analyzedAt}.` : ".";
  if (stats.malicious >= 2) {
    return {
      listed: true,
      available: true,
      status: "malicious",
      counts: stats,
      analyzedAt,
      detail: `VirusTotal flagged this URL as malicious (${stats.malicious} malicious, ${stats.suspicious} suspicious engines). ${counts}${when}`,
    };
  }
  if (stats.malicious > 0 || stats.suspicious > 0) {
    return {
      listed: true,
      available: true,
      status: "suspicious",
      counts: stats,
      analyzedAt,
      detail: `VirusTotal returned suspicious detections (${stats.malicious} malicious, ${stats.suspicious} suspicious engines); reputation is not confirmed malicious. ${counts}${when}`,
    };
  }
  return {
    listed: false,
    available: true,
    status: "clean",
    counts: stats,
    analyzedAt,
    detail: `VirusTotal: no detections in the returned report. ${counts}${when}`,
  };
}

/**
 * VirusTotal v3 URL reputation. Reads only the server-side secret
 * VIRUSTOTAL_API_KEY. Report lookup, submission and analysis polling are all
 * server-side; the key never enters a response, log or client bundle.
 */
export async function checkVirusTotal(
  fetchImpl: typeof fetch,
  url: string,
  deps: AnalyzeDeps,
): Promise<ReputationResult> {
  const key = getEnv(deps, "VIRUSTOTAL_API_KEY");
  if (!key) return vtUnavailable("VirusTotal: no API key configured.", "not_configured");

  const headers = { "x-apikey": key, Accept: "application/json" };
  const request = (target: string, init?: RequestInit) =>
    fetchImpl(target, { ...init, headers: { ...headers, ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(8000) });

  const credentialError = (status: number) =>
    status === 401 || status === 403
      ? vtUnavailable(
        "VirusTotal: invalid API credentials or insufficient permissions.",
        "authentication_failure",
      )
      : status === 429
        ? vtUnavailable("VirusTotal: rate limited; no verdict from this provider.")
        : null;

  try {
    const urlId = Buffer.from(url).toString("base64url");
    const report = await request(`${VT_API}/urls/${urlId}`);
    const reportError = credentialError(report.status);
    if (reportError) return reportError;

    if (report.status === 404) {
      // A 404 means the URL has not been analyzed yet; it is not a clean result.
      // Never submit a user-supplied URL to a third party without explicit opt-in.
      if (!deps.allowVtSubmission) {
        return vtUnavailable("VirusTotal: URL not yet analyzed; no submission was made.", "not_analyzed");
      }
      const submission = await request(`${VT_API}/urls`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ url }).toString(),
      });
      const submitError = credentialError(submission.status);
      if (submitError) return submitError;
      if (!submission.ok) {
        return vtUnavailable(`VirusTotal submission unavailable (HTTP ${submission.status}).`);
      }
      const submitted = (await submission.json()) as { data?: { id?: unknown } };
      const analysisId = submitted?.data?.id;
      if (typeof analysisId !== "string" || !analysisId) {
        return vtUnavailable("VirusTotal returned no analysis ID.");
      }
      let lastAnalysisStatus = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) await sleep(attempt === 1 ? 1500 : 3000);
        const polling = await request(`${VT_API}/analyses/${encodeURIComponent(analysisId)}`);
        const pollError = credentialError(polling.status);
        if (pollError) return pollError;
        if (polling.status === 404) return vtUnavailable("VirusTotal analysis not found.");
        if (!polling.ok) {
          return vtUnavailable(`VirusTotal analysis unavailable (HTTP ${polling.status}).`);
        }
        const polled = (await polling.json()) as {
          data?: { attributes?: { status?: unknown } & Record<string, unknown> };
        };
        const attributes = polled?.data?.attributes;
        lastAnalysisStatus = String(attributes?.status ?? "");
        if (lastAnalysisStatus === "completed") {
          const stats = vtStatsFrom(attributes);
          return stats
            ? vtResultFromStats(stats, attributes)
            : vtUnavailable("VirusTotal returned no usable analysis report.");
        }
      }
      return vtUnavailable(
        `VirusTotal analysis pending${lastAnalysisStatus ? ` (${lastAnalysisStatus})` : ""}; no verdict yet.`,
        "pending",
      );
    }

    if (!report.ok) return vtUnavailable(`VirusTotal unavailable (HTTP ${report.status}).`);
    const reported = (await report.json()) as { data?: { attributes?: unknown } };
    const attributes = reported?.data?.attributes;
    const stats = vtStatsFrom(attributes);
    return stats
      ? vtResultFromStats(stats, attributes)
      : vtUnavailable("VirusTotal returned no usable analysis report.");
  } catch {
    return vtUnavailable("VirusTotal check unavailable.");
  }
}

/* ================================================================
   Live page inspection (content evidence only)
   ================================================================ */

// A form is only a credential form when it actually collects a password.
// Search boxes, plain text fields, and newsletter/contact forms never match.
const PASSWORD_FIELD_RE = /password|passwd|pwd/i;

/** Only a real password input or a password-named field counts. */
export function isPasswordField(input: {
  type: string;
  name: string | null;
  id: string | null;
  autocomplete: string | null;
}): boolean {
  if (input.type === "password") return true;
  return [input.name, input.id, input.autocomplete].some(
    (value) => value != null && PASSWORD_FIELD_RE.test(value),
  );
}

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
  redirectedSameSite: boolean;
  statusCode: number | null;
  redirectCount: number;
  title: string | null;
  bodyText: string;
  forms: Array<{
    action: string | null;
    method: string;
    inputs: Array<{
      type: string;
      name: string | null;
      id: string | null;
      autocomplete: string | null;
      placeholder: string | null;
    }>;
    isCredentialForm: boolean;
    postsToDifferentDomain: boolean;
    postsToDifferentRegistrableDomain: boolean;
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
    return new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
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
    redirectedSameSite: false,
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
    const originalReg = getRegistrableDomain(originalHost);
    const finalReg = getRegistrableDomain(base.finalHost);
    // jw.org → www.jw.org is the same site; only different registrable
    // domains count as a cross-domain redirect.
    if (originalReg && finalReg && originalReg === finalReg) {
      base.redirectedSameSite = true;
    } else {
      base.redirectedCrossDomain = true;
    }
  }

  if (!fetchResult.ok || !fetchResult.body) {
    return base;
  }

  const html = fetchResult.body;
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  base.title = titleMatch ? titleMatch[1].trim() : null;

  const formMatches = html.match(/<form[\s\S]*?<\/form>/gi) ?? [];
  for (const formHtml of formMatches) {
    const actionMatch = formHtml.match(/action=["']([^"']*)["']/i);
    const methodMatch = formHtml.match(/method=["']([^"']*)["']/i);
    const action = actionMatch ? actionMatch[1] : null;
    const method = (methodMatch ? methodMatch[1] : "get").toLowerCase();

    const inputs: Array<{
      type: string;
      name: string | null;
      id: string | null;
      autocomplete: string | null;
      placeholder: string | null;
    }> = [];
    const inputMatches = formHtml.match(/<input[\s\S]*?>/gi) ?? [];
    for (const inp of inputMatches) {
      const typeMatch = inp.match(/type=["']([^"']*)["']/i);
      const nameMatch = inp.match(/name=["']([^"']*)["']/i);
      const idMatch = inp.match(/id=["']([^"']*)["']/i);
      const autocompleteMatch = inp.match(/autocomplete=["']([^"']*)["']/i);
      const placeholderMatch = inp.match(/placeholder=["']([^"']*)["']/i);
      inputs.push({
        type: typeMatch ? typeMatch[1].toLowerCase() : "text",
        name: nameMatch ? nameMatch[1] : null,
        id: idMatch ? idMatch[1] : null,
        autocomplete: autocompleteMatch ? autocompleteMatch[1] : null,
        placeholder: placeholderMatch ? placeholderMatch[1] : null,
      });
    }

    let postsToDifferentDomain = false;
    let postsToDifferentRegistrableDomain = false;
    if (action) {
      try {
        const actionUrl = new URL(action, base.finalUrl);
        // javascript:, data:, and other non-http schemes are never a cross-site POST.
        if (actionUrl.protocol === "http:" || actionUrl.protocol === "https:") {
          const actionHost = actionUrl.hostname.toLowerCase();
          if (base.finalHost && actionHost !== base.finalHost.toLowerCase()) {
            postsToDifferentDomain = true;
          }
          const actionReg = getRegistrableDomain(actionHost);
          const pageReg = base.finalHost ? getRegistrableDomain(base.finalHost) : null;
          if (actionReg && pageReg && actionReg !== pageReg) {
            postsToDifferentRegistrableDomain = true;
          }
        }
      } catch {
        /* malformed action — treat as same-site, never throw */
      }
    }

    const isCredentialForm = inputs.some(isPasswordField);
    base.forms.push({
      action,
      method,
      inputs,
      isCredentialForm,
      postsToDifferentDomain,
      postsToDifferentRegistrableDomain,
    });
    if (isCredentialForm) base.hasCredentialForm = true;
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

function splitTld(domain: string): { sld: string; tld: string } {
  const parts = domain.toLowerCase().split(".");
  if (parts.length < 2) return { sld: domain, tld: "" };
  return { sld: parts.slice(0, -1).join("."), tld: parts[parts.length - 1]! };
}

export function detectTyposquatting(host: string | null): {
  isTyposquat: boolean;
  targetDomain: string | null;
  distance: number;
  points: number;
  reason: string;
} {
  if (!host) {
    return { isTyposquat: false, targetDomain: null, distance: 0, points: 0, reason: "" };
  }

  const registrableRoot = getRegistrableDomain(host) ?? host;
  const { sld: candidateSld, tld: candidateTld } = splitTld(registrableRoot);
  const under8 = registrableRoot.length < 8;
  const hasNonAscii = /[^\x00-\x7F]/.test(host) || host.toLowerCase().includes("xn--");

  const strongConditions = (pdSld: string, candidateLength: number, brandLength: number) =>
    candidateLength > brandLength || candidateSld.includes(pdSld);

  for (const pd of PROTECTED_DOMAINS) {
    const { sld: pdSld, tld: pdTld } = splitTld(pd);
    const sameTld = candidateTld === pdTld;
    const lookalikeTld = levenshteinDistance(candidateTld, pdTld) === 1;
    const dist = levenshteinDistance(registrableRoot, pd);

    if (dist === 1) {
      // Under-8-char registrable domains: only flag distance 1 with same/lookalike TLD.
      if (under8 && !sameTld && !lookalikeTld) continue;
      const strong = strongConditions(pdSld, registrableRoot.length, pd.length);
      if (strong) {
        return {
          isTyposquat: true,
          targetDomain: pd,
          distance: 1,
          points: sameTld ? 60 : 40,
          reason: `Registrable domain "${registrableRoot}" is 1 character away from protected brand "${pd}"`,
        };
      }
      // Weak distance-1 match (same length, brand not inside hostname) → not flagged.
      continue;
    }

    if (dist === 2 && sameTld && !under8) {
      return {
        isTyposquat: true,
        targetDomain: pd,
        distance: 2,
        points: 20,
        reason: `Registrable domain "${registrableRoot}" is 2 characters away from protected brand "${pd}"`,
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
          points: 40,
          reason: `Registrable domain "${registrableRoot}" matches protected brand "${pd}" after lookalike digit substitution`,
        };
      }
    }
  }

  return { isTyposquat: false, targetDomain: null, distance: 0, points: 0, reason: "" };
}

/**
 * Returns the protected domain with the smallest edit distance to the candidate,
 * used for "Did you mean X?" suggestions on nonexistent domains.
 */
export function findClosestProtectedBrand(host: string): string | null {
  if (!host) return null;
  const reg = getRegistrableDomain(host) ?? host;
  let closest: string | null = null;
  let minDist = Infinity;
  for (const pd of PROTECTED_DOMAINS) {
    const dist = levenshteinDistance(reg, pd);
    if (dist < minDist) {
      minDist = dist;
      closest = pd;
    }
  }
  return minDist <= 2 ? closest : null;
}

interface HostnameSignal {
  points: number;
  detail: string;
}

const INFRASTRUCTURE_SUFFIXES = [
  {
    suffix: "trycloudflare.com",
    points: 18,
    detail: "Temporary Cloudflare Tunnel infrastructure",
    temporaryTunnel: true,
  },
  {
    suffix: "ngrok-free.app",
    points: 18,
    detail: "temporary ngrok tunnel infrastructure",
    temporaryTunnel: true,
  },
  {
    suffix: "ngrok-free.dev",
    points: 18,
    detail: "temporary ngrok tunnel infrastructure",
    temporaryTunnel: true,
  },
  {
    suffix: "ngrok.io",
    points: 18,
    detail: "ngrok tunnel infrastructure",
    temporaryTunnel: true,
  },
  {
    suffix: "loca.lt",
    points: 18,
    detail: "temporary localtunnel infrastructure",
    temporaryTunnel: true,
  },
  {
    suffix: "localtunnel.me",
    points: 18,
    detail: "temporary localtunnel infrastructure",
    temporaryTunnel: true,
  },
  { suffix: "duckdns.org", points: 12, detail: "dynamic DNS infrastructure" },
  { suffix: "no-ip.org", points: 12, detail: "dynamic DNS infrastructure" },
  { suffix: "ddns.net", points: 12, detail: "dynamic DNS infrastructure" },
  { suffix: "dynu.net", points: 12, detail: "dynamic DNS infrastructure" },
  { suffix: "hopto.org", points: 12, detail: "dynamic DNS infrastructure" },
  { suffix: "zapto.org", points: 12, detail: "dynamic DNS infrastructure" },
  { suffix: "github.io", points: 8, detail: "user-controlled free hosting infrastructure" },
  { suffix: "pages.dev", points: 8, detail: "user-controlled free hosting infrastructure" },
  { suffix: "workers.dev", points: 8, detail: "user-controlled free hosting infrastructure" },
  { suffix: "vercel.app", points: 8, detail: "user-controlled free hosting infrastructure" },
  { suffix: "netlify.app", points: 8, detail: "user-controlled free hosting infrastructure" },
  { suffix: "web.app", points: 8, detail: "user-controlled free hosting infrastructure" },
  { suffix: "firebaseapp.com", points: 8, detail: "user-controlled free hosting infrastructure" },
] as const;

function isTemporaryTunnelHost(host: string | null): boolean {
  if (!host) return false;
  const lowerHost = host.toLowerCase();
  return INFRASTRUCTURE_SUFFIXES.some(
    (infrastructure) =>
      "temporaryTunnel" in infrastructure &&
      infrastructure.temporaryTunnel &&
      (lowerHost === infrastructure.suffix ||
        lowerHost.endsWith(`.${infrastructure.suffix}`)),
  );
}

const SHORTENER_DOMAINS = new Set([
  "bit.ly",
  "t.co",
  "tinyurl.com",
  "is.gd",
  "cutt.ly",
  "rebrand.ly",
  "shorturl.at",
]);

function hostnameEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const character of value) {
    counts.set(character, (counts.get(character) ?? 0) + 1);
  }
  return [...counts.values()].reduce((entropy, count) => {
    const probability = count / value.length;
    return entropy - probability * Math.log2(probability);
  }, 0);
}

function detectHostnameSignals(host: string | null): HostnameSignal[] {
  if (!host) return [];
  const lowerHost = host.toLowerCase().replace(/\.$/, "");
  const signals: HostnameSignal[] = [];

  if (/[^\x00-\x7F]/.test(host) || lowerHost.includes("xn--")) {
    signals.push({
      points: 30,
      detail: "Hostname contains non-ASCII or punycode characters that may conceal a lookalike domain.",
    });
  }

  const infrastructure = INFRASTRUCTURE_SUFFIXES.find(
    ({ suffix }) => lowerHost !== suffix && lowerHost.endsWith(`.${suffix}`),
  );
  if (infrastructure) {
    signals.push({
      points: infrastructure.points,
      detail: `Hostname uses ${infrastructure.detail} (${infrastructure.suffix}); the provider itself is not evidence that the site is malicious.`,
    });
  }

  const bareHost = lowerHost.replace(/^www\./, "");
  if (SHORTENER_DOMAINS.has(bareHost)) {
    signals.push({
      points: 8,
      detail: `URL uses the ${bareHost} shortening service, so its destination must be verified; the service itself is not evidence of malicious content.`,
    });
  }

  // Tunnel and free-hosting providers generate a slug for every project, so
  // treating that slug as suspicious double-counts the infrastructure signal.
  // Only the provider signal is scored for these hosts.
  if (!infrastructure) {
    const registrableDomain = getRegistrableDomain(lowerHost) ?? lowerHost;
    const subdomainLabels = lowerHost === registrableDomain
      ? []
      : lowerHost.slice(0, -(registrableDomain.length + 1)).split(".");
    const registrableLabel = registrableDomain.split(".")[0] ?? registrableDomain;
    const analyzedLabels = [...subdomainLabels, registrableLabel];
    const patternDetails: string[] = [];
    let patternPoints = 0;

    if (subdomainLabels.length > 3) {
      patternPoints = Math.max(patternPoints, 10);
      patternDetails.push(`excessive subdomain depth (${subdomainLabels.length} labels)`);
    }

    const generatedSlug = subdomainLabels.some((label) => {
      const words = label.split("-").filter(Boolean);
      return words.length >= 3 && words.every((word) => /^[a-z]{2,12}$/i.test(word));
    });
    if (generatedSlug) {
      patternPoints = Math.max(patternPoints, 20);
      patternDetails.push("multiword generated-looking subdomain slug");
    }

    const highEntropyLabel = analyzedLabels.find((label) => {
      const compact = label.replace(/-/g, "");
      return !label.includes("-") &&
        compact.length >= 12 &&
        new Set(compact).size >= 8 &&
        hostnameEntropy(compact) >= 3.5;
    });
    if (highEntropyLabel && !generatedSlug) {
      patternPoints = Math.max(patternPoints, 20);
      patternDetails.push("high-entropy hostname label");
    }

    if (patternDetails.length > 0) {
      signals.push({
        points: patternPoints,
        detail: `Hostname structure is unusual: ${patternDetails.join(", ")}. These correlated structure signals are scored once.`,
      });
    }
  }

  return signals;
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
  virusTotal,
  allowlisted,
}: {
  host: string | null;
  normalizedUrl: string;
  page: PageInspection;
  typo: { isTyposquat: boolean; targetDomain: string | null; reason: string; points: number };
  safeBrowsing: ReputationResult;
  urlhaus: ReputationResult;
  virusTotal: ReputationResult;
  allowlisted: boolean;
}): { score: number; signals: RiskSignal[] } {
  const signals: RiskSignal[] = [];
  let score = 0;

  const add = (points: number, detail: string) => {
    score += points;
    signals.push({ points, detail });
  };

  const reputationResults = [safeBrowsing, urlhaus, virusTotal];
  const confirmedMalicious = reputationResults.filter(
    (result) => result.listed && result.status !== "suspicious",
  );
  const suspiciousReputation = reputationResults.filter(
    (result) => result.listed && result.status === "suspicious",
  );
  if (confirmedMalicious.length > 0) {
    add(
      90,
      `Confirmed malicious listing in a threat-intelligence database (${confirmedMalicious.map((result) => result.detail).join(" ")}).`,
    );
  } else if (suspiciousReputation.length > 0) {
    add(
      45,
      `Suspicious reputation results, not a confirmed malicious listing (${suspiciousReputation.map((result) => result.detail).join(" ")}).`,
    );
  }

  if (typo.isTyposquat && typo.targetDomain && typo.points) {
    add(typo.points, `Typosquatting: "${host}" impersonates protected brand "${typo.targetDomain}".`);
  }

  const hostnameSignals = detectHostnameSignals(host);
  for (const signal of hostnameSignals) add(signal.points, signal.detail);

  if (host && /\b\d{1,3}(\.\d{1,3}){3}\b/.test(host)) {
    add(40, "URL uses a raw IP address instead of a domain name.");
  }

  if (normalizedUrl.includes("@")) {
    add(30, "URL contains an '@' sign (often used to obfuscate the real host).");
  }

  const highRiskTlds = [".site",".xyz",".top",".click",".buzz",".online",".icu",".win",".gq",".tk",".download",".loan",".review",".country",".stream",".racing",".gdn",".work",".date",".men",".party",".biz"];
  if (host && highRiskTlds.some((t) => host.endsWith(t))) {
    add(15, `${host} uses a high-risk TLD often abused by phishers.`);
  }

  if (host && !allowlisted) {
    const knownBrands = ["paypal","amazon","microsoft","apple","google","facebook","netflix","dhl","fedex"];
    const normalizedHost = host
      .replace(/0/g,"o").replace(/1/g,"l").replace(/rn/g,"m").replace(/vv/g,"w");
    const registrableRoot = getRegistrableDomain(host) ?? host;
    const brandMatch = typo.isTyposquat
      ? undefined
      : knownBrands.find((brand) => {
        const officialDomain = registrableRoot === brand || registrableRoot.startsWith(`${brand}.`);
        return normalizedHost.includes(brand) && !officialDomain;
      });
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
    const crossSite = page.forms.some(
      (f) => f.isCredentialForm && f.postsToDifferentRegistrableDomain,
    );
    if (crossSite) {
      add(40, "Password form submits to a different site than the page host.");
    } else {
      // Same-site login forms are normal. Only count them alongside other risk
      // signals (brand mismatch, typosquat, etc.), excluding login keyword noise.
      const otherSignals = signals.filter(
        (s) =>
          !s.detail.startsWith("Password form") &&
          !s.detail.startsWith("URL contains login/verify/password language"),
      );
      if (otherSignals.length > 0) {
        add(10, "Password form present alongside other risk signals.");
      }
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
      hostname: null,
      urlClassification: "Unrecognized URL",
      videoId: null,
      finalUrl: null,
      redirectChain: [],
      verdict: "Inconclusive",
      riskScore: 0,
      threatScore: 0,
      verificationStatus: "Inconclusive",
      verificationCoverage: "none",
      verificationNotes: [`Redirect verification was not attempted: ${error}`],
      redirectVerification: emptyRedirectVerification(
        `Redirect verification was not attempted because the input URL is invalid: ${error}`,
      ),
      explanation: error,
      recommendedAction: "Please enter a valid URL and try again.",
      dnsResolved: null,
      contributingSignals: [],
      checks: [
        { name: "Input", status: "fail", detail: error },
        { name: "Redirect assessment", status: "unavailable", detail: "Redirect verification was not attempted because the input URL is invalid." },
        { name: "Verification coverage", status: "unavailable", detail: "Coverage: none. No verification was attempted for an invalid URL." },
      ],
    };
  }

  const dns = await checkDns(host, deps);
  const youtube = recognizeYouTubeUrl(normalizedUrl);
  const dnsUnresolved = dns.resolved === false;

  const typo = detectTyposquatting(host);
  const hostnameSignals = detectHostnameSignals(host);

  const [sbResult, urlhausResult, virusTotalResult] = await Promise.allSettled([
    checkGoogleSafeBrowsing(fetchImpl, normalizedUrl, deps),
    checkUrlhaus(fetchImpl, normalizedUrl, deps),
    checkVirusTotal(fetchImpl, normalizedUrl, deps),
  ]);
  const safeBrowsing =
    sbResult.status === "fulfilled" ? sbResult.value : { listed: false, detail: "Safe Browsing check unavailable.", available: false, status: "unavailable" as const };
  const urlhaus =
    urlhausResult.status === "fulfilled" ? urlhausResult.value : { listed: false, detail: "URLhaus check unavailable.", available: false, status: "unavailable" as const };
  const virusTotal =
    virusTotalResult.status === "fulfilled" ? virusTotalResult.value : { listed: false, detail: "VirusTotal check unavailable.", available: false, status: "unavailable" as const };

  const unavailablePageFetch: PageFetch = {
    ok: false,
    status: null,
    finalUrl: normalizedUrl,
    redirectChain: [],
    body: "",
    contentType: null,
    error: null,
    timedOut: false,
    blocked: false,
    ssrfBlocked: false,
    ssrfBlockedHost: null,
    failureKind: null,
    statusClass: null,
    tlsVerified: null,
  };

  // Redirect verification runs in its own lane: a failed page-body fetch never
  // leaves the redirect chain in a pending or unknown state.
  const [pageFetch, redirectVerification] = await Promise.all([
    dnsUnresolved ? Promise.resolve(unavailablePageFetch) : fetchPage(fetchImpl, normalizedUrl, deps),
    verifyRedirects(fetchImpl, normalizedUrl, deps),
  ]);
  const page = await inspectPage(pageFetch, host);

  const allowlisted = isAllowlisted(host);
  const userContent = isUserContentHost(host);
  const reputationListed = safeBrowsing.listed || urlhaus.listed || virusTotal.listed;
  const reputationConfirmedMalicious = [safeBrowsing, urlhaus, virusTotal].some(
    (result) => result.listed && result.status !== "suspicious",
  );
  const hasPageContent = pageFetch.ok && Boolean(page.statusCode) && Boolean(pageFetch.body);

  const risk = calculateRiskSignals({
    host,
    normalizedUrl,
    page,
    typo,
    safeBrowsing,
    urlhaus,
    virusTotal,
    allowlisted,
  });
  const hostImpersonationSignal = risk.signals.find((signal) =>
    /^(?:Typosquatting|Hostname contains)/.test(signal.detail),
  );

  // Only actual evidence may add threat points. A verified redirect destination
  // is checked separately: a listed destination or a typosquat destination is
  // evidence, whereas 403/429/bot blocks, timeouts and missing API keys are not.
  const destinationHost = redirectVerification.finalUrl
    ? parseHostFromUrl(redirectVerification.finalUrl)
    : null;
  const destinationDiffers = Boolean(destinationHost && destinationHost !== host.toLowerCase());
  let destinationReputationListed = false;
  let destinationReputationConfirmedMalicious = false;
  let destinationReputationDetail = "";
  if (destinationDiffers && redirectVerification.finalUrl) {
    const destinationUrl = redirectVerification.finalUrl;
    const [destSb, destUh, destVt] = await Promise.allSettled([
      checkGoogleSafeBrowsing(fetchImpl, destinationUrl, deps),
      checkUrlhaus(fetchImpl, destinationUrl, deps),
      checkVirusTotal(fetchImpl, destinationUrl, deps),
    ]);
    const listed = [destSb, destUh, destVt]
      .filter((result): result is PromiseFulfilledResult<ReputationResult> => result.status === "fulfilled")
      .map((result) => result.value)
      .filter((result) => result.listed);
    if (listed.length > 0) {
      destinationReputationListed = true;
      destinationReputationConfirmedMalicious = listed.some(
        (result) => result.status !== "suspicious",
      );
      destinationReputationDetail = listed.map((result) => result.detail).join(" ");
    }
  }

  const destinationTypo = destinationHost && destinationDiffers
    ? detectTyposquatting(destinationHost)
    : null;
  if (destinationTypo?.isTyposquat && destinationTypo.points > 0) {
    risk.signals.push({
      points: destinationTypo.points,
      detail: `Redirect destination typosquatting: "${destinationHost}" impersonates protected brand "${destinationTypo.targetDomain}".`,
    });
    risk.score = Math.min(100, risk.score + destinationTypo.points);
  }
  if (destinationReputationListed) {
    const points = destinationReputationConfirmedMalicious ? 90 : 45;
    risk.signals.push({
      points,
      detail: destinationReputationConfirmedMalicious
        ? `Redirect destination has a confirmed malicious reputation listing: ${destinationReputationDetail}`
        : `Redirect destination has suspicious reputation results, not a confirmed malicious listing: ${destinationReputationDetail}`,
    });
    risk.score = Math.min(100, risk.score + points);
  }

  const lastHop = redirectVerification.hops[redirectVerification.hops.length - 1] ?? null;
  const accessRestricted =
    redirectVerification.accessRestricted ||
    (!lastHop && (pageFetch.statusClass === "forbidden" || pageFetch.statusClass === "rate_limited"));
  const redirectsVerified =
    redirectVerification.completed &&
    redirectVerification.behaviorVerified &&
    redirectVerification.destinationVerified;
  const verificationFailure = !redirectsVerified && !accessRestricted;
  const providersAvailable = safeBrowsing.available || urlhaus.available || virusTotal.available;
  const noProvidersConfigured = !getEnv(deps, "GOOGLE_SAFE_BROWSING_API_KEY") &&
    !getEnv(deps, "URLHAUS_API_KEY") &&
    !getEnv(deps, "VIRUSTOTAL_API_KEY");

  let finalScore = risk.score;
  let isKnownSite = false;
  let capApplied = false;
  // Known-site cap does NOT apply to user-content hosts (anyone can publish
  // there) or when the verified redirect destination carries threat evidence.
  if (
    allowlisted && !reputationListed && !destinationReputationListed &&
    !destinationTypo?.isTyposquat && !typo.isTyposquat &&
    hostnameSignals.length === 0 && !hostImpersonationSignal &&
    !userContent && dns.resolved === true
  ) {
    isKnownSite = true;
    if (risk.score > 15) {
      capApplied = true;
      finalScore = 15;
    } else {
      finalScore = risk.score;
    }
  }

  const hasRiskSignals = risk.signals.length > 0;
  const incompleteVerification = !hasPageContent && !reputationListed &&
    (!hasRiskSignals || finalScore < 30) && !dnsUnresolved;

  let verificationStatus: VerificationStatus;
  if (reputationConfirmedMalicious || destinationReputationConfirmedMalicious) {
    verificationStatus = "Malicious";
  } else if (finalScore >= 30) {
    verificationStatus = "Suspicious";
  } else if (accessRestricted) {
    verificationStatus = "Access restricted";
  } else if (verificationFailure) {
    verificationStatus = "Verification incomplete";
  } else if (noProvidersConfigured) {
    verificationStatus = "Not configured";
  } else if (hasPageContent && redirectsVerified && providersAvailable) {
    verificationStatus = "Clean";
  } else if (hasPageContent && redirectsVerified) {
    verificationStatus = "Verified";
  } else {
    verificationStatus = "Inconclusive";
  }

  const verificationCoverage: AnalysisResult["verificationCoverage"] =
    hasPageContent && redirectsVerified
      ? "complete"
      : hasPageContent || redirectsVerified || providersAvailable || dns.resolved === true
        ? "partial"
        : "none";

  const verificationNotes: string[] = [
    `Redirect verification: ${redirectVerification.reason}`,
    `Redirect chain ${redirectVerification.chainObserved ? "observed" : "not observed"}; behavior ${redirectVerification.behaviorVerified ? "fully verified" : "not fully verified"}; destination ${redirectVerification.destinationVerified ? "verified" : "not verified"}; access ${redirectVerification.accessRestricted ? "restricted" : "not restricted"}; verification ${redirectVerification.verificationIncomplete ? "incomplete" : "complete"}.`,
  ];
  if (redirectVerification.chain.length > 0) {
    verificationNotes.push(`Observed redirect chain: ${redirectVerification.chain.join(" → ")}.`);
  }
  if (accessRestricted) {
    verificationNotes.push(
      `Access restricted (${lastHop?.classification ?? "HTTP block"}); no threat points added and no safety confirmation.`,
    );
  }
  if (!hasPageContent) {
    verificationNotes.push("Live page content was not available; no threat points added for the fetch outcome.");
  }
  if (!providersAvailable) {
    verificationNotes.push(noProvidersConfigured
      ? "No reputation provider is configured; absence of a listing is not a safety confirmation."
      : "No reputation provider returned a usable result; this is not a safety confirmation.");
  }

  let verdict: VerdictTier;
  let explanation: string;
  let recommendedAction: string;

  // NXDOMAIN indicates an unresolved destination, not that it is harmless or malicious.
  if (dnsUnresolved && finalScore < 60) {
    const suggestion = findClosestProtectedBrand(host);
    verdict = "Inconclusive";
    const detectedSignals = risk.signals.map((signal) => signal.detail).join(" ");
    explanation =
      `DNS returned NXDOMAIN; the hostname is currently unresolved and may be expired or unavailable. ` +
      `${detectedSignals ? `Detected indicators: ${detectedSignals} ` : "No suspicious URL or hostname indicators were detected. "}` +
      `DNS failure alone does not establish phishing or safety.${suggestion ? ` Did you mean ${suggestion}?` : ""}`;
    recommendedAction = detectedSignals
      ? "Do not enter credentials. Verify the destination through an independent, trusted source."
      : "Check the URL and retry later; an unresolved domain alone is not evidence of phishing.";
  } else if (dnsUnresolved) {
    verdict = tierFromScore(finalScore);
    const signalDescriptions = risk.signals.map((signal) => signal.detail).join(" ");
    explanation =
      `DNS returned NXDOMAIN, but independent risk indicators were detected (score ${finalScore}/100): ${signalDescriptions} ` +
      "The destination may be expired; this score reflects suspicious characteristics, not confirmed malicious content.";
    recommendedAction = "Avoid entering credentials and verify the destination through an independent, trusted source.";
  } else if (isKnownSite) {
    verdict = "Safe";
    if (risk.signals.length === 0) {
      explanation = "Recognized domain. No reputation threats detected in the checks performed. Page verification is incomplete.";
    } else if (capApplied) {
      explanation = `Recognized domain — score capped at 15 (raw score ${risk.score} reduced).`;
    } else {
      explanation = `Recognized domain (${getRegistrableDomain(host)}).`;
    }
    recommendedAction =
      "This is a recognized, trusted domain. Proceed with normal caution.";
  } else if (accessRestricted && !reputationListed && !destinationReputationListed && !hasRiskSignals) {
    // 403/bot/CAPTCHA/429 is never malicious on its own, and never a safe verdict.
    verdict = "Inconclusive";
    explanation = "No risk signals found in URL, DNS and reputation checks. Page content could not be checked.";
    recommendedAction = "Verify the site independently; access restriction is not a safety confirmation.";
  } else if (incompleteVerification && !hasRiskSignals) {
    verdict = "Inconclusive";
    explanation = "No risk signals found in URL, DNS and reputation checks. Page content could not be checked.";
    recommendedAction = "Proceed with caution until the redirect destination and live page can be verified.";
  } else if (incompleteVerification) {
    verdict = "Inconclusive";
    // Verification failures add no threat points: only evidence does.
    explanation = pageFetch.ssrfBlocked || redirectVerification.ssrfBlocked
      ? "The request was blocked because a redirect destination resolves to a prohibited address. The page was not verified."
      : pageFetch.blocked
        ? "The destination blocked the live-page request. The page could not be verified."
        : `${dns.resolved === true
          ? "Partially verified: the hostname resolves, but the redirect destination and live page could not be verified."
          : "Partially verified: DNS resolution, the redirect destination, and the live page could not be verified."} ${
          providersAvailable
            ? "Available reputation checks did not report a threat; this is not a safety confirmation."
            : "No reputation provider returned a result."
        }`;
    explanation += ` Redirect verification: ${redirectVerification.reason}`;
    recommendedAction = "Proceed with caution until the redirect destination and live page can be verified.";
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

  if (dnsUnresolved && isTemporaryTunnelHost(host)) {
    recommendedAction =
      "This link is inactive. Temporary tunnel links are often used in short-lived phishing campaigns. If you received it unexpectedly, do not try to open it later and report the sender.";
  }

  const checks: AnalysisCheck[] = [];
  checks.push({
    name: "URL classification",
    status: "pass",
    detail: youtube.videoId
      ? `${youtube.classification} (video ID: ${youtube.videoId}).`
      : youtube.classification,
  });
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
  checks.push({
    name: "VirusTotal",
    status: virusTotal.listed ? "fail" : virusTotal.available ? "pass" : "unavailable",
    detail: virusTotal.detail,
  });
  const hopDetails = redirectVerification.hops.map(
    (hop) => `${hop.method} ${hop.url} → ${hop.status ?? "no response"} (${hop.classification})`,
  );
  checks.push({
    name: "Redirect assessment",
    // Always reports the completed verification or an explicit failure state.
    status: redirectsVerified
      ? "pass"
      : accessRestricted || redirectVerification.ssrfBlocked ||
        redirectVerification.loopDetected || redirectVerification.limitReached
        ? "warn"
        : "unavailable",
    detail: `Redirect verification ${redirectsVerified ? "completed" : "incomplete"}: ${redirectVerification.reason} ` +
      `Chain: ${redirectVerification.chain.length > 0 ? redirectVerification.chain.join(" → ") : "none observed"}. ` +
      `Hops (${redirectVerification.hopCount}): ${hopDetails.length > 0 ? hopDetails.join("; ") : "none"}. ` +
      `Final destination: ${redirectVerification.finalUrl ?? "not established"}.`,
  });

  if (typo.isTyposquat) {
    checks.push({ name: "Typosquatting", status: "fail", detail: typo.reason });
  } else {
    checks.push({ name: "Typosquatting", status: "pass", detail: "No protected-domain typosquatting detected." });
  }
  checks.push({
    name: "Brand impersonation",
    status: hostImpersonationSignal ? "warn" : "pass",
    detail: hostImpersonationSignal
      ? `Detected: ${hostImpersonationSignal.detail}`
      : "No protected-brand impersonation indicators detected.",
  });

  checks.push({
    name: "Hostname analysis",
    status: hostnameSignals.length > 0 ? "warn" : "pass",
    detail: hostnameSignals.length > 0
      ? hostnameSignals.map((signal) => `${signal.detail} (+${signal.points})`).join(" ")
      : "No suspicious hosting or hostname-structure indicators detected.",
  });

  if (dnsUnresolved) {
    checks.push({
      name: "Live page fetch",
      status: "unavailable",
      detail: "Not fetched because DNS returned NXDOMAIN; the domain may be expired or temporarily unresolved.",
    });
  } else if (pageFetch.ssrfBlocked) {
    checks.push({
      name: "Live page fetch",
      status: "unavailable",
      detail: "Page not fetched (prohibited private, loopback, or link-local address).",
    });
  } else if (page.blocked || pageFetch.failureKind === "blocked") {
    checks.push({
      name: "HTTP block",
      status: "unavailable",
      detail: pageFetch.statusClass === "forbidden"
        ? `Site returned HTTP 403 (access forbidden or bot protection). No risk added.`
        : pageFetch.statusClass === "rate_limited"
          ? `Site returned HTTP 429 (rate limited). No risk added.`
          : `Site returned HTTP ${page.statusCode} (blocked). No risk added.`,
    });
  } else if (pageFetch.failureKind === "dns") {
    checks.push({ name: "Live page fetch", status: "unavailable", detail: "Fetch blocked because the destination DNS could not be verified." });
  } else if (pageFetch.failureKind === "redirect") {
    checks.push({ name: "Live page fetch", status: "unavailable", detail: "Redirect chain could not be fully verified." });
  } else if (pageFetch.failureKind === "tls" || pageFetch.statusClass === "tls_error") {
    checks.push({ name: "TLS certificate", status: "warn", detail: "Secure connection failed; TLS certificate could not be validated." });
  } else if (pageFetch.failureKind === "timeout" || pageFetch.statusClass === "timeout") {
    checks.push({ name: "Live page fetch", status: "unavailable", detail: "Request timed out." });
  } else if (pageFetch.statusClass === "not_found") {
    checks.push({ name: "Live page fetch", status: "unavailable", detail: "Page not found (HTTP 404)." });
  } else if (pageFetch.statusClass === "server_error") {
    checks.push({ name: "Live page fetch", status: "unavailable", detail: `Remote server error (HTTP ${page.statusCode}).` });
  } else if (pageFetch.failureKind === "fetch" || page.timedOut || page.fetchError) {
    checks.push({ name: "Live page fetch", status: "unavailable", detail: "Request failed; no page content was received." });
  } else if (pageFetch.failureKind === "http") {
    checks.push({ name: "Live page fetch", status: "unavailable", detail: `HTTP error ${page.statusCode} — ${page.finalUrl}` });
  } else if (pageFetch.ok) {
    checks.push({
      name: "Live page fetch",
      status: "pass",
      detail: `HTTP ${page.statusCode} — ${page.finalUrl}`,
    });
    if (page.redirectedCrossDomain) {
      checks.push({ name: "Cross-domain redirect", status: "warn", detail: `Redirected to ${page.finalHost}.` });
    } else if (page.redirectedSameSite) {
      checks.push({ name: "Redirect", status: "pass", detail: `Redirected to ${page.finalHost} (same site).` });
    }
    if (pageFetch.tlsVerified !== null) {
      checks.push({
        name: "TLS certificate",
        status: pageFetch.tlsVerified ? "pass" : "warn",
        detail: pageFetch.tlsVerified
          ? "TLS certificate validated by the HTTPS client."
          : "TLS certificate could not be validated.",
      });
    }
    if (page.hasCredentialForm) {
      const counted = risk.signals.some((s) => s.detail.startsWith("Password form"));
      const crossSite = page.forms.some(
        (f) => f.isCredentialForm && f.postsToDifferentRegistrableDomain,
      );
      checks.push({
        name: "Credential form",
        status: counted ? "warn" : "pass",
        detail: crossSite
          ? "Password form submits to a different site."
          : counted
            ? "Password form present alongside other risk signals."
            : "Login form on the same site (no risk added).",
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

  if (allowlisted && !reputationListed && !destinationReputationListed && !destinationTypo?.isTyposquat) {
    if (risk.signals.length === 0) {
      checks.push({ name: "Trusted allowlist", status: "pass", detail: "Recognized domain. No reputation threats detected in the checks performed. Page verification is incomplete." });
    } else if (capApplied) {
      checks.push({ name: "Trusted allowlist", status: "pass", detail: `Known site — score capped at 15 (raw score ${risk.score} reduced).` });
    } else {
      checks.push({ name: "Trusted allowlist", status: "pass", detail: `Known site (${getRegistrableDomain(host)}).` });
    }
  }

  checks.push({
    name: "Threat assessment",
    status: finalScore >= 60 ? "fail" : finalScore >= 30 ? "warn" : "pass",
    detail: `Risk score ${finalScore}/100 from ${risk.signals.length} evidence signal(s): ${
      risk.signals.length > 0
        ? risk.signals.map((s) => `${s.detail} (+${s.points})`).join(" ")
        : "no listed reputation, hosting, hostname, typosquat, URL-structure or content evidence"
    }. Fetch failures, access restrictions and missing provider keys add no threat points.`,
  });
  checks.push({
    name: "Verification coverage",
    status: verificationCoverage === "complete" ? "pass" : verificationCoverage === "partial" ? "warn" : "unavailable",
    detail: `Coverage: ${verificationCoverage}. ${explanation} ${verificationNotes.join(" ")}`,
  });

  return {
    url: inputUrl,
    normalizedUrl,
    hostname: host,
    urlClassification: youtube.classification,
    videoId: youtube.videoId,
    finalUrl: redirectVerification.finalUrl ?? page.finalUrl,
    redirectChain: redirectVerification.chain.length > 0
      ? redirectVerification.chain
      : pageFetch.redirectChain,
    verdict,
    riskScore: finalScore,
    threatScore: finalScore,
    verificationStatus,
    verificationCoverage,
    verificationNotes,
    redirectVerification,
    explanation,
    recommendedAction,
    dnsResolved: dns.resolved,
    // Evidence only: verification failures never become threat signals.
    contributingSignals: risk.signals.map((s) => `${s.detail} (+${s.points})`),
    checks,
  };
}
