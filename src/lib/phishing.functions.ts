import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { generateText } from "ai";
import { z } from "zod";

const AnalyzeInput = z.object({
  url: z.string().trim().min(3).max(2048),
});

export type AnalysisResult = {
  url: string;
  verdict: "Safe" | "Suspicious" | "Dangerous";
  riskScore: number;
  explanation: string;
  recommendedAction: string;
  checks: { name: string; status: "pass" | "warn" | "fail"; detail: string }[];
};

/* -------------------------------------------------------------
   Helpers
------------------------------------------------------------- */

function parseHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------
   Levenshtein distance (for typosquat detection)
------------------------------------------------------------- */

function levenshteinDistance(a: string, b: string): number {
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

// Major global and Nigerian domains to protect against typosquatting.
const PROTECTED_DOMAINS = [
  "jw.org",
  "google.com",
  "microsoft.com",
  "apple.com",
  "paypal.com",
  "facebook.com",
  "instagram.com",
  "whatsapp.com",
  "gtbank.com",
  "accessbankplc.com",
  "zenithbank.com",
  "firstbanknigeria.com",
  "ubagroup.com",
  "opayweb.com",
  "moniepoint.com",
  "flutterwave.com",
  "paystack.com",
  "cac.gov.ng",
  "gov.ng",
];

// Homoglyph / lookalike character substitutions used in typosquatting.
const LOOKALIKE_MAP: Record<string, string[]> = {
  o: ["0", "о"], // Latin o vs digit zero / Cyrillic small o
  i: ["1", "l", "ı", "ӏ"], // Latin i vs digit one / lowercase L / dotless i
  l: ["1", "I"], // lowercase L vs digit one / capital i
  a: ["а", "@"], // Latin a vs Cyrillic small a / at-sign
  e: ["е", "3"], // Latin e vs Cyrillic small e / digit three
  m: ["rn", "rr", "nn"], // Latin m vs rn / rr / nn
  n: ["п", "h"], // Latin n vs Cyrillic small n / Latin h
  w: ["vv", "ԝ"], // Latin w vs vv / Cyrillic small we
};

// Suspicious / wrong TLDs commonly abused in typosquatting
const SUSPICIOUS_TLDS = [
  ".orj", ".con", ".c0m", ".om", ".co.m", ".cm",
  ".goggle.com", ".faceb00k.com", ".paypa1.com", ".micros0ft.com",
];

const COMMON_TLDS = [
  ".com", ".org", ".net", ".edu", ".gov", ".mil", ".int", ".co", ".io", ".ai",
  ".app", ".dev", ".uk", ".us", ".ca", ".au", ".de", ".fr", ".jp", ".in",
  ".br", ".za", ".ng", ".ke", ".gh",
];

const HIGH_RISK_TLDS = [
  ".site", ".xyz", ".top", ".click", ".buzz", ".online", ".icu",
  ".win", ".gq", ".tk", ".download", ".loan", ".review",
  ".country", ".stream", ".racing", ".gdn", ".work", ".date",
  ".men", ".party", ".biz",
];
const OFFICIAL_NG_TLDS = [".gov.ng", ".edu.ng", ".mil.ng", ".org.ng"];
const OFFICIAL_GOV_TLDS = [".gov", ".edu", ".mil"];

const SCAM_PHISHING_KEYWORDS = [
  "share with", "whatsapp", "cash out", "no bvn required",
  "human verification", "claim your reward", "account suspended",
  "verify your bvn", "enter your pin", "verify your account",
  "confirm your identity", "urgent action required", "limited time",
  "act now", "winner selected", "congratulations", "instant giveaway",
  "claim your prize", "countdown", "limited time offer",
];

const IMPERSONATION_KEYWORDS = [
  "bank", "central bank", "federal", "government", "ministry",
  "revenue service", "police", "court", "immigration", "passport",
  "tax", "customs", "social security", "stimulus", "relief fund",
  "grant", "loan scheme", "empowerment", "palliative",
];

const CREDENTIAL_FIELDS = [
  /bank/i,
  /bvn/i,
  /password/i,
  /pin/i,
  /atm/i,
  /credit\s*card/i,
  /ssn/i,
  /social\s*security/i,
];

/* -------------------------------------------------------------
   Threat feed checks (fast, concurrent)
------------------------------------------------------------- */

async function checkUrlhaus(url: string): Promise<{ listed: boolean; detail: string }> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const res = await fetch("https://urlhaus-api.abuse.ch/v1/url/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `url=${encodeURIComponent(url)}`,
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return { listed: false, detail: "URLhaus unreachable." };
    const json = await res.json();
    if (json.query_status === "ok") {
      return {
        listed: true,
        detail: `URLhaus lists this URL as malicious (${json.threat || "unknown threat"}).`,
      };
    }
    return { listed: false, detail: "URLhaus: clean (not listed)." };
  } catch {
    return { listed: false, detail: "URLhaus check timed out or unavailable." };
  }
}

async function checkGoogleSafeBrowsing(url: string): Promise<{ listed: boolean; detail: string }> {
  const key = process.env.GOOGLE_SAFE_BROWSING_API_KEY;
  if (!key) {
    return { listed: false, detail: "Google Safe Browsing: no API key configured." };
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(
      `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(key)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client: { clientId: "phishguard-lite", clientVersion: "1.0" },
          threatInfo: {
            threatTypes: [
              "MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION",
            ],
            platformTypes: ["ANY_PLATFORM"],
            threatEntryTypes: ["URL"],
            threatEntries: [{ url }],
          },
        }),
        signal: controller.signal,
      },
    );
    clearTimeout(timeout);
    if (!res.ok) return { listed: false, detail: "Safe Browsing unreachable." };
    const json = await res.json();
    const matches = json.matches ?? [];
    if (matches.length > 0) {
      const types = matches.map((m: any) => m.threatType).join(", ");
      return { listed: true, detail: `Google Safe Browsing flagged: ${types}.` };
    }
    return { listed: false, detail: "Google Safe Browsing: clean." };
  } catch {
    return { listed: false, detail: "Safe Browsing check timed out or unavailable." };
  }
}

/* -------------------------------------------------------------
   Live page inspection (fast, 4s max, first 15KB only)
------------------------------------------------------------- */

interface PageInspection {
  finalUrl: string;
  finalHost: string | null;
  redirectedCrossDomain: boolean;
  statusCode: number | null;
  redirectCount: number;
  title: string | null;
  metaDescription: string | null;
  bodyText: string;
  forms: Array<{
    action: string | null;
    method: string;
    inputs: Array<{ type: string; name: string | null; placeholder: string | null }>;
  }>;
  externalLinks: string[];
  externalScripts: string[];
  hasCredentialForm: boolean;
  scamPatterns: string[];
  impersonationSignals: string[];
  fetchError: string | null;
  https: boolean;
  dnsError: boolean; // true if DNS/connection error (not just timeout)
}

async function inspectPage(url: string): Promise<PageInspection> {
  const result: PageInspection = {
    finalUrl: url,
    finalHost: null,
    redirectedCrossDomain: false,
    statusCode: null,
    redirectCount: 0,
    title: null,
    metaDescription: null,
    bodyText: "",
    forms: [],
    externalLinks: [],
    externalScripts: [],
    hasCredentialForm: false,
    scamPatterns: [],
    impersonationSignals: [],
    fetchError: null,
    https: url.toLowerCase().startsWith("https://"),
    dnsError: false,
  };

  const originalHost = parseHost(url);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (PhishGuard-Lite Security Scanner; +https://phishguard.lite)",
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(4000),
    });

    result.finalUrl = res.url;
    result.finalHost = parseHost(res.url);
    result.statusCode = res.status;
    result.https = res.url.toLowerCase().startsWith("https://");

    if (originalHost && result.finalHost && originalHost !== result.finalHost) {
      result.redirectedCrossDomain = true;
    }

    // Read only the first 15 KB of HTML (enough for title, meta, forms, key text)
    const reader = res.body?.getReader();
    if (reader) {
      const chunks: Uint8Array[] = [];
      let total = 0;
      const LIMIT = 15 * 1024; // 15 KB
      while (true) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value);
        total += value.length;
        if (total >= LIMIT) break;
      }
      reader.releaseLock();
      const html = new TextDecoder().decode(Buffer.concat(chunks));

      // Extract page title
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      result.title = titleMatch ? titleMatch[1].trim() : null;

      // Extract meta description
      const metaMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i);
      result.metaDescription = metaMatch ? metaMatch[1].trim() : null;

      // Extract forms
      const formMatches = html.match(/<form[\s\S]*?<\/form>/gi) ?? [];
      for (const formHtml of formMatches) {
        const actionMatch = formHtml.match(/action=["']([^"']*)["']/i);
        const methodMatch = formHtml.match(/method=["']([^"']*)["']/i);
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
        result.forms.push({
          action: actionMatch ? actionMatch[1] : null,
          method: methodMatch ? methodMatch[1].toLowerCase() : "get",
          inputs,
        });
        const lowerForm = formHtml.toLowerCase();
        if (CREDENTIAL_FIELDS.some((re) => re.test(lowerForm))) {
          result.hasCredentialForm = true;
        }
      }

      // Extract external links
      const linkMatches = html.match(/<a[^>]+href=["']([^"']*)["']/gi) ?? [];
      for (const link of linkMatches) {
        const hrefMatch = link.match(/href=["']([^"']*)["']/i);
        if (hrefMatch) {
          const href = hrefMatch[1];
          if (href.startsWith("http")) {
            try {
              const linkHost = new URL(href).hostname;
              if (linkHost !== result.finalHost) {
                result.externalLinks.push(href);
              }
            } catch { /* ignore */ }
          }
        }
      }

      // Extract external scripts
      const scriptMatches = html.match(/<script[^>]+src=["']([^"']*)["']/gi) ?? [];
      for (const script of scriptMatches) {
        const srcMatch = script.match(/src=["']([^"']*)["']/i);
        if (srcMatch) {
          const src = srcMatch[1];
          if (src.startsWith("http")) {
            try {
              const scriptHost = new URL(src).hostname;
              if (scriptHost !== result.finalHost) {
                result.externalScripts.push(src);
              }
            } catch { /* ignore */ }
          }
        }
      }

      // Strip tags for visible body text
      const stripped = html
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<style[\s\S]*?<\/style>/gi, "")
        .replace(/<[^>]*>/g, " ")
        .replace(/&[a-z]+;/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      result.bodyText = stripped.slice(0, 3500);

      // Scam pattern detection
      const lowerText = result.bodyText.toLowerCase();
      for (const keyword of SCAM_PHISHING_KEYWORDS) {
        if (lowerText.includes(keyword.toLowerCase())) {
          result.scamPatterns.push(keyword);
        }
      }

      // Impersonation signal detection
      for (const keyword of IMPERSONATION_KEYWORDS) {
        if (lowerText.includes(keyword.toLowerCase())) {
          result.impersonationSignals.push(keyword);
        }
      }
      if (result.title) {
        const lowerTitle = result.title.toLowerCase();
        for (const keyword of IMPERSONATION_KEYWORDS) {
          if (lowerTitle.includes(keyword.toLowerCase()) && !result.impersonationSignals.includes(keyword)) {
            result.impersonationSignals.push(keyword);
          }
        }
      }
    }
  } catch (err: any) {
    const msg = err.message || "Page fetch failed.";
    const isDnsError =
      msg.includes("ENOTFOUND") ||
      msg.includes("getaddrinfo") ||
      msg.includes("network") ||
      msg.includes("connection") ||
      msg.includes("dns") ||
      err.name === "TypeError" && msg.includes("fetch");
    result.fetchError = err.name === "AbortError"
      ? "Page fetch timed out after 4 seconds."
      : msg;
    result.dnsError = isDnsError;
  }

  return result;
}

/* -------------------------------------------------------------
   Typosquatting detection (fast, before fetching)
------------------------------------------------------------- */

function detectTyposquatting(host: string | null): {
  isTyposquat: boolean;
  targetDomain: string | null;
  distance: number;
  reason: string;
} {
  if (!host) return { isTyposquat: false, targetDomain: null, distance: 0, reason: "" };

  const labels = host.split(".");
  const tld = labels.length > 1 ? labels[labels.length - 1] : "";
  const domainPart = labels.slice(0, -1).join(".");

  // Check wrong TLD (e.g. .orj, .con, .c0m)
  if (SUSPICIOUS_TLDS.some((s) => host.toLowerCase().includes(s))) {
    return {
      isTyposquat: true,
      targetDomain: null,
      distance: 0,
      reason: `Suspicious TLD ".${tld}" commonly used in typosquatting`,
    };
  }

  // Check Levenshtein distance 1-2 against protected domains
  for (const pd of PROTECTED_DOMAINS) {
    const dist = levenshteinDistance(host, pd);
    if (dist >= 1 && dist <= 2) {
      return {
        isTyposquat: true,
        targetDomain: pd,
        distance: dist,
        reason: `Hostname "${host}" is ${dist} character(s) away from "${pd}"`,
      };
    }
  }

  // Check lookalike character substitutions in domain part
  const foundLookalikes: string[] = [];
  for (const [legit, lookalikes] of Object.entries(LOOKALIKE_MAP)) {
    for (const lookalike of lookalikes) {
      if (domainPart.includes(lookalike)) {
        foundLookalikes.push(`"${lookalike}" resembles "${legit}"`);
      }
    }
  }
  if (foundLookalikes.length > 0) {
    return {
      isTyposquat: true,
      targetDomain: null,
      distance: 1,
      reason: `Domain contains lookalike substitutions: ${foundLookalikes.slice(0, 3).join(", ")}`,
    };
  }

  return { isTyposquat: false, targetDomain: null, distance: 0, reason: "" };
}

/* -------------------------------------------------------------
   Domain/TLD reputation signals
------------------------------------------------------------- */

function domainSignals(host: string | null): { checks: PageCheck[]; riskAdd: number } {
  const checks: PageCheck[] = [];
  let riskAdd = 0;
  if (!host) {
    checks.push({ name: "Domain parse", status: "fail", detail: "Could not parse hostname from URL." });
    return { checks, riskAdd: 20 };
  }

  const isOfficialNg = OFFICIAL_NG_TLDS.some((t) => host.endsWith(t));
  const isHighRiskTld = HIGH_RISK_TLDS.some((t) => host.endsWith(t));
  const isCommonTld = COMMON_TLDS.some((t) => host.endsWith(t));

  if (isOfficialNg) {
    checks.push({ name: "Official .ng domain", status: "pass", detail: `${host} is an official Nigerian government/education/military domain.` });
  } else if (isHighRiskTld) {
    checks.push({ name: "High-risk TLD", status: "warn", detail: `${host} uses a low-cost/free TLD often abused by phishers.` });
    riskAdd += 15;
  } else if (!isCommonTld) {
    checks.push({ name: "Uncommon TLD", status: "fail", detail: `TLD is not a recognized common/official TLD.` });
    riskAdd += 25;
  } else {
    checks.push({ name: "Domain TLD", status: "pass", detail: `${host} uses a standard TLD.` });
  }

  // Brand-impersonation heuristic
  const knownBrands = ["paypal", "amazon", "microsoft", "apple", "google", "facebook", "netflix", "dhl", "fedex"];
  const brandMatch = knownBrands.find((b) => host.includes(b) && !host.endsWith(`${b}.com`) && !host.endsWith(`${b}.org`) && !host.endsWith(`${b}.net`));
  if (brandMatch) {
    checks.push({ name: "Brand impersonation", status: "fail", detail: `Hostname contains "${brandMatch}" but is not on the official domain.` });
    riskAdd += 25;
  } else {
    checks.push({ name: "Brand impersonation", status: "pass", detail: "No known brand-impersonation pattern in hostname." });
  }

  // IP address instead of domain
  const isIp = /\b\d{1,3}(\.\d{1,3}){3}\b/.test(host);
  if (isIp) {
    checks.push({ name: "IP address host", status: "fail", detail: "URL uses a raw IP address instead of a domain name." });
    riskAdd += 20;
  } else {
    checks.push({ name: "Host type", status: "pass", detail: "Uses a domain name rather than a raw IP." });
  }

  return { checks, riskAdd };
}

type PageCheck = { name: string; status: "pass" | "warn" | "fail"; detail: string };

/* -------------------------------------------------------------
   Heuristic risk calculation
------------------------------------------------------------- */

function calculateHeuristicRisk({
  host,
  page,
  domainChecks,
  safeBrowsing,
  urlhaus,
}: {
  host: string | null;
  page: PageInspection;
  domainChecks: PageCheck[];
  safeBrowsing: { listed: boolean };
  urlhaus: { listed: boolean };
}): { score: number; checks: PageCheck[] } {
  const checks: PageCheck[] = [];
  let score = 0;

  if (urlhaus.listed || safeBrowsing.listed) {
    score += 90;
    checks.push({
      name: "Threat Feed",
      status: "fail",
      detail: "URL listed in URLhaus or Google Safe Browsing threat database.",
    });
  } else {
    checks.push({
      name: "Threat Feed",
      status: "pass",
      detail: "Not listed in URLhaus or Google Safe Browsing.",
    });
  }

  const highRiskTlds = [".site", ".xyz", ".top", ".click", ".buzz", ".online", ".icu", ".win", ".gq", ".tk"];
  const isHighRiskTld = host ? highRiskTlds.some((t) => host.endsWith(t)) : false;
  if (isHighRiskTld) {
    score += 25;
    checks.push({
      name: "High-Risk TLD",
      status: "warn",
      detail: `${host} uses a cheap/free TLD often abused by phishers. (+25)`,
    });
  }

  const isOfficialGov = host ? OFFICIAL_GOV_TLDS.some((t) => host.endsWith(t)) : false;
  const isOfficialNg = host ? OFFICIAL_NG_TLDS.some((t) => host.endsWith(t)) : false;
  if (isOfficialGov || isOfficialNg) {
    score = Math.max(0, score - 10);
    checks.push({
      name: "Official Domain",
      status: "pass",
      detail: `${host} is an official government/education domain.`,
    });
  }

  if (page.scamPatterns.length > 0) {
    score += 50;
    checks.push({
      name: "Scam Keywords",
      status: "fail",
      detail: `Viral scam / social-engineering language detected. (+50)`,
    });
  }

  const isOfficialDomain = isOfficialGov || isOfficialNg;
  if (page.impersonationSignals.length > 0 && !isOfficialDomain) {
    score += 45;
    checks.push({
      name: "Impersonation Signal",
      status: "fail",
      detail: `Page claims ${page.impersonationSignals.slice(0, 5).join(", ")} but domain is not official. (+45)`,
    });
  }

  if (page.hasCredentialForm && !isOfficialDomain) {
    score += 30;
    checks.push({
      name: "Credential Form",
      status: "warn",
      detail: "Page contains a form requesting sensitive credentials. (+30)",
    });
  } else if (page.hasCredentialForm && isOfficialDomain) {
    checks.push({
      name: "Credential Form",
      status: "pass",
      detail: "Credential form on an official government domain.",
    });
  }

  if (page.redirectCount > 0 || page.redirectedCrossDomain) {
    score += 10;
    checks.push({
      name: "Redirect",
      status: "warn",
      detail: page.redirectedCrossDomain
        ? `Cross-domain redirect to ${page.finalHost}. (+10)`
        : `${page.redirectCount} redirect(s) followed. (+10)`,
    });
  }

  if (!page.https) {
    score += 15;
    checks.push({
      name: "No HTTPS",
      status: "warn",
      detail: "Page is not served over an encrypted connection. (+15)",
    });
  }

  if (host && /\b\d{1,3}(\.\d{1,3}){3}\b/.test(host)) {
    score += 20;
    checks.push({
      name: "IP Address Host",
      status: "fail",
      detail: "URL uses a raw IP address instead of a domain name. (+20)",
    });
  }

  score = Math.min(100, score);
  return { score, checks };
}

/* -------------------------------------------------------------
   Main server function
------------------------------------------------------------- */

export const analyzeUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => AnalyzeInput.parse(input))
  .handler(async ({ data, context }) => {
    const inputUrl = data.url.trim();
    let urlWithScheme = inputUrl;

    if (/^ttps:\/\//i.test(urlWithScheme)) {
      urlWithScheme = `h${urlWithScheme}`;
    } else if (/^http\/\//i.test(urlWithScheme)) {
      urlWithScheme = urlWithScheme.replace(/^http\/\//i, "http://");
    }

    const normalizedUrl = /^https?:\/\//i.test(urlWithScheme)
      ? urlWithScheme
      : `https://${urlWithScheme}`;
    const host = parseHost(normalizedUrl);

    // ── STEP 1: Fast-fail typosquatting detection (before any fetching) ──
    const typo = detectTyposquatting(host);
    if (typo.isTyposquat) {
      const result: AnalysisResult = {
        url: normalizedUrl,
        verdict: "Dangerous",
        riskScore: 90,
        explanation: `Typosquatting detected: "${host}" impersonates "${typo.targetDomain ?? "a major domain"}" (${typo.reason}). This is a classic phishing technique.`,
        recommendedAction: "Do not visit this URL. It is likely a phishing site impersonating a legitimate brand.",
        checks: [
          { name: "Typosquatting", status: "fail", detail: `${typo.reason} (+50)` },
          { name: "High-Risk TLD / Lookalike", status: "fail", detail: "Domain uses a suspicious or impersonating domain name. (+40)" },
        ],
      };
      persistAnalysis(context, result).catch((e) => console.error("Persist error:", e));
      return result;
    }

    // ── STEP 2: Run threat feeds + live page fetch concurrently ──
    const [urlhausResult, safeBrowsingResult, pageResult] = await Promise.allSettled([
      checkUrlhaus(normalizedUrl),
      checkGoogleSafeBrowsing(normalizedUrl),
      inspectPage(normalizedUrl),
    ]);

    const urlhaus =
      urlhausResult.status === "fulfilled" ? urlhausResult.value : { listed: false, detail: "URLhaus check timed out or unavailable." };
    const safeBrowsing =
      safeBrowsingResult.status === "fulfilled" ? safeBrowsingResult.value : { listed: false, detail: "Safe Browsing check timed out or unavailable." };
    const page =
      pageResult.status === "fulfilled" ? pageResult.value : {
        finalUrl: normalizedUrl,
        finalHost: host,
        redirectedCrossDomain: false,
        statusCode: null,
        redirectCount: 0,
        title: null,
        metaDescription: null,
        bodyText: "",
        forms: [],
        externalLinks: [],
        externalScripts: [],
        hasCredentialForm: false,
        scamPatterns: [],
        impersonationSignals: [],
        fetchError: "Page fetch timed out or unavailable.",
        https: normalizedUrl.toLowerCase().startsWith("https://"),
        dnsError: false,
      };

    // ── STEP 3: Fast-fail dead domain (DNS/connection error) ──
    if (page.dnsError || (page.fetchError && !page.statusCode && !page.title && !page.bodyText)) {
      const result: AnalysisResult = {
        url: normalizedUrl,
        verdict: "Suspicious",
        riskScore: 60,
        explanation: `Website could not be reached or domain does not exist (${page.fetchError ?? "connection failed"}). No content was available to analyze.`,
        recommendedAction: "Do not enter any credentials on this site. The domain may be fake or no longer active.",
        checks: [
          { name: "Page Unreachable", status: "fail", detail: "Website could not be reached or domain does not exist. (+30)" },
          { name: "Domain Parsed", status: host ? "pass" : "fail", detail: host ? `Hostname resolved: ${host}` : "Could not parse hostname from URL." },
          { name: "URLhaus", status: urlhaus.listed ? "fail" : "pass", detail: urlhaus.detail },
          { name: "Google Safe Browsing", status: safeBrowsing.listed ? "fail" : "pass", detail: safeBrowsing.detail },
        ],
      };
      persistAnalysis(context, result).catch((e) => console.error("Persist error:", e));
      return result;
    }

    // ── STEP 4: Domain/TLD reputation signals ──
    const domain = domainSignals(host);

    // ── STEP 5: Build trust signals for AI ──
    const isCleanHttps =
      page.https &&
      page.statusCode === 200 &&
      !safeBrowsing.listed &&
      !urlhaus.listed &&
      page.scamPatterns.length === 0 &&
      page.impersonationSignals.length === 0 &&
      !page.hasCredentialForm &&
      !page.dnsError &&
      !typo.isTyposquat;

    const trustSignals = {
      hasValidHttps: page.https,
      httpStatus: page.statusCode,
      safeBrowsingClean: !safeBrowsing.listed,
      urlhausClean: !urlhaus.listed,
      noScamKeywords: page.scamPatterns.length === 0,
      noImpersonation: page.impersonationSignals.length === 0,
      noCredentialForm: !page.hasCredentialForm,
      notTyposquatting: !typo.isTyposquat,
      isOfficialDomain: OFFICIAL_GOV_TLDS.some((t) => host?.endsWith(t)) || OFFICIAL_NG_TLDS.some((t) => host?.endsWith(t)),
    };

    // ── STEP 6: Build evidence summary for AI ──
    const evidenceLines: string[] = [];
    evidenceLines.push(`Target URL: ${normalizedUrl}`);
    evidenceLines.push(`Final destination after redirects: ${page.finalUrl}`);
    evidenceLines.push(`HTTP status: ${page.statusCode ?? "unknown"}`);
    evidenceLines.push(`Redirects followed: ${page.redirectCount}`);
    evidenceLines.push(`Cross-domain redirect: ${page.redirectedCrossDomain ? "YES" : "No"}`);
    evidenceLines.push(`HTTPS: ${page.https ? "Yes" : "No"}`);
    evidenceLines.push(`Page title: ${page.title ?? "—"}`);
    evidenceLines.push(`Meta description: ${page.metaDescription ?? "—"}`);
    evidenceLines.push(`Visible body text: ${page.bodyText ?? "—"}`);
    evidenceLines.push(`Credential harvesting form detected: ${page.hasCredentialForm ? "YES" : "No"}`);
    if (page.forms.length > 0) {
      const formSummary = page.forms.map((f) =>
        `form(action=${f.action ?? "none"}, method=${f.method}, inputs=${f.inputs.map((i) => `${i.type}:${i.name ?? "?"}`).join(",")})`
      ).join("; ");
      evidenceLines.push(`Forms: ${formSummary}`);
    }
    evidenceLines.push(`Scam patterns found: ${page.scamPatterns.length > 0 ? page.scamPatterns.join(", ") : "None"}`);
    evidenceLines.push(`Impersonation signals: ${page.impersonationSignals.length > 0 ? page.impersonationSignals.join(", ") : "None"}`);
    evidenceLines.push(`External links: ${page.externalLinks.length > 0 ? page.externalLinks.length + " external" : "none"}`);
    evidenceLines.push(`External scripts: ${page.externalScripts.length > 0 ? page.externalScripts.length + " external" : "none"}`);
    evidenceLines.push(`Fetch error: ${page.fetchError ?? "None"}`);
    evidenceLines.push(`URLhaus: ${urlhaus.detail}`);
    evidenceLines.push(`Google Safe Browsing: ${safeBrowsing.detail}`);
    evidenceLines.push(`Domain checks: ${domain.checks.map((c) => `${c.name}: ${c.detail}`).join("; ")}`);
    evidenceLines.push(`Trust signals: HTTPS=${trustSignals.hasValidHttps}, SafeBrowsing=${trustSignals.safeBrowsingClean}, NoScam=${trustSignals.noScamKeywords}, NoImpersonation=${trustSignals.noImpersonation}, NoCredentialForm=${trustSignals.noCredentialForm}, NotTyposquatting=${trustSignals.notTyposquating}`);

    const evidence = evidenceLines.join("\n");

    // ── STEP 7: Immediate threat feed short-circuit ──
    if (urlhaus.listed || safeBrowsing.listed) {
      const result: AnalysisResult = {
        url: normalizedUrl,
        verdict: "Dangerous",
        riskScore: 95,
        explanation: `This URL is listed in a threat intelligence database (${urlhaus.listed ? urlhaus.detail : ""} ${safeBrowsing.listed ? safeBrowsing.detail : ""}).`,
        recommendedAction: "Do not visit this URL. Block or report it immediately.",
        checks: [
          { name: "Threat Feed", status: "fail", detail: urlhaus.listed ? urlhaus.detail : safeBrowsing.detail },
          ...domain.checks,
          ...(page.fetchError ? [{ name: "Live Page", status: "warn", detail: page.fetchError }] : []),
        ],
      };
      persistAnalysis(context, result).catch((e) => console.error("Persist error:", e));
      return result;
    }

    // ── STEP 8: Heuristic risk calculation ──
    const heuristic = calculateHeuristicRisk({
      host,
      page,
      domainChecks: domain.checks,
      safeBrowsing,
      urlhaus,
    });

    // ── STEP 9: AI verdict (12s timeout) ──
    let aiResult: AnalysisResult | null = null;
    let aiScore = 0;
    let aiErrorMessage: string | null = null;
    try {
      const { createAiProvider } = await import("./ai-gateway.server");
      const { provider, modelId } = createAiProvider();
      const model = provider(modelId);

      const system = `You are a cybersecurity phishing detection engine. Analyze the target URL using ONLY the verified evidence below. Base your risk score (0-100) and verdict strictly on the facts provided.

CRITICAL TRUST SIGNALS: When a domain uses valid HTTPS, resolves cleanly (HTTP 200), has NO threats in Google Safe Browsing, is NOT typosquatting another brand, contains NO phishing forms or social-engineering scams, and is NOT an IP address — classify it as SAFE (0-15/100) with a confident explanation of why it is trustworthy.

Verdicts: "Safe", "Suspicious", "Dangerous".

Scoring rules:
- Score 0–20 (Safe): Legitimate, trustworthy sites with valid HTTPS, HTTP 200, clean threat feeds, no scam/impersonation signals, no credential forms (e.g., https://jw.org, https://cac.gov.ng).
- Score 40–69 (Suspicious): Unverified domains with unusual TLDs, blocked/unfetchable pages, or mild red flags.
- Score 70–100 (Dangerous): Credential harvesting, brand/government impersonation, or viral scam patterns.

Specific risk indicators:
- Credential forms (password, email, bank, BVN, PIN, card) on non-official domains → high risk
- Brand/government impersonation on non-official domains → high risk
- Viral scam language (WhatsApp share, cash out, no BVN required, human verification, account suspended) → high risk
- High-risk TLDs (.site, .xyz, .top, .click, .buzz, .online, .icu, .win, .gq, .tk) → elevated risk
- Cross-domain redirects, no HTTPS, raw IP hosts → risk
- Scam keywords in page title or body text → high risk

Do not hallucinate threats. Cite exact signals in your explanation.
If the site is clean HTTPS with no red flags, confidently classify as Safe.

Respond ONLY with JSON:
{
  "verdict": "Safe" | "Suspicious" | "Dangerous",
  "riskScore": <integer 0-100>,
  "explanation": "<2-4 sentence factual explanation citing exact signals>",
  "recommendedAction": "<one short actionable recommendation>"
}`;

      const { text } = await (Promise.race([
        generateText({
          model,
          temperature: 0,
          maxTokens: 350,
          messages: [
            { role: "system", content: system },
            { role: "user", content: `Evidence:\n${evidence}` },
          ],
        }),
        new Promise<{ text: string }>((_, reject) =>
          setTimeout(() => reject(new Error("AI request timed out after 12s")), 12000)
        ),
      ]) as { text: string });

      const raw = text.match(/\{[\s\S]*\}/)?.[0] ?? text;
      const parsed = JSON.parse(raw);

      const verdict: AnalysisResult["verdict"] =
        parsed.verdict === "Safe" || parsed.verdict === "Suspicious" || parsed.verdict === "Dangerous"
          ? parsed.verdict
          : "Suspicious";
      aiScore = Math.max(0, Math.min(100, Math.round(Number(parsed.riskScore) || 0)));

      aiResult = {
        url: normalizedUrl,
        verdict,
        riskScore: aiScore,
        explanation: String(parsed.explanation ?? "Evidence reviewed; no specific threats confirmed."),
        recommendedAction: String(parsed.recommendedAction ?? "Proceed with normal caution."),
        checks: [
          { name: "URLhaus", status: urlhaus.listed ? "fail" : "pass", detail: urlhaus.detail },
          { name: "Google Safe Browsing", status: safeBrowsing.listed ? "fail" : "pass", detail: safeBrowsing.detail },
          ...domain.checks,
          { name: "Cross-domain redirect", status: page.redirectedCrossDomain ? "warn" : "pass", detail: page.redirectedCrossDomain ? `Redirected to ${page.finalHost}` : "No cross-domain redirect." },
          { name: "HTTPS", status: page.https ? "pass" : "fail", detail: page.https ? "Valid encrypted connection." : "No encrypted connection." },
          { name: "Credential form", status: page.hasCredentialForm ? "warn" : "pass", detail: page.hasCredentialForm ? "Form requests sensitive credentials." : "No credential harvesting form detected." },
          ...(page.scamPatterns.length > 0 ? [{ name: "Scam language", status: "warn", detail: `Detected: ${page.scamPatterns.join(", ")}` }] : []),
          ...(page.fetchError ? [{ name: "Live page fetch", status: "warn", detail: page.fetchError }] : []),
        ],
      };
    } catch (aiErr) {
      console.warn("AI verdict unavailable, using rule-based fallback:", aiErr.message);
      aiScore = 0;
      aiErrorMessage = aiErr.message;
    }

    // ── STEP 10: Rule-based fallback for clean HTTPS sites ──
    let finalScore = Math.max(heuristic.score, aiScore);
    let verdict: AnalysisResult["verdict"] =
      finalScore >= 70 ? "Dangerous" : finalScore >= 40 ? "Suspicious" : "Safe";

    // If AI timed out but the site is clean HTTPS, force Safe with low score
    if (aiErrorMessage && isCleanHttps && finalScore < 40) {
      finalScore = Math.min(finalScore, 15);
      verdict = "Safe";
    }

    const explanation = aiResult && !aiErrorMessage
      ? aiResult.explanation
      : `AI unavailable (${aiErrorMessage ?? "unknown error"}). Rule-based assessment: ${finalScore}% risk based on domain, TLD, redirect, HTTPS, form, and content signals.${page.fetchError ? " " + page.fetchError : ""}`;

    const recommendedAction = finalScore >= 70
      ? "Avoid this URL. Do not enter any credentials."
      : finalScore >= 40
        ? "Proceed with caution — verify the site independently before use."
        : "Proceed with normal caution.";

    const result: AnalysisResult = {
      url: normalizedUrl,
      verdict,
      riskScore: finalScore,
      explanation,
      recommendedAction,
      checks: [
        { name: "Heuristic Risk", status: heuristic.score >= 40 ? "fail" : heuristic.score >= 20 ? "warn" : "pass", detail: `Heuristic score: ${heuristic.score}/100` },
        { name: "URLhaus", status: urlhaus.listed ? "fail" : "pass", detail: urlhaus.detail },
        { name: "Google Safe Browsing", status: safeBrowsing.listed ? "fail" : "pass", detail: safeBrowsing.detail },
        ...heuristic.checks,
        ...domain.checks,
        { name: "Cross-domain redirect", status: page.redirectedCrossDomain ? "warn" : "pass", detail: page.redirectedCrossDomain ? `Redirected to ${page.finalHost}` : "No cross-domain redirect." },
        { name: "HTTPS", status: page.https ? "pass" : "fail", detail: page.https ? "Valid encrypted connection." : "No encrypted connection." },
        { name: "Credential form", status: page.hasCredentialForm ? "warn" : "pass", detail: page.hasCredentialForm ? "Form requests sensitive credentials." : "No credential harvesting form detected." },
        ...(page.scamPatterns.length > 0 ? [{ name: "Scam language", status: "warn", detail: `Detected: ${page.scamPatterns.join(", ")}` }] : []),
        ...(page.impersonationSignals.length > 0 ? [{ name: "Impersonation", status: "warn", detail: `Claims: ${page.impersonationSignals.join(", ")}` }] : []),
        ...(page.fetchError ? [{ name: "Live page fetch", status: "warn", detail: page.fetchError }] : []),
      ],
    };

    persistAnalysis(context, result).catch((e) => console.error("Persist error:", e));
    return result;
  });

async function persistAnalysis(context: any, result: AnalysisResult) {
  const { error } = await context.supabase.from("phishing_analyses").insert({
    user_id: context.userId,
    url: result.url,
    verdict: result.verdict,
    risk_score: result.riskScore,
    explanation: result.explanation,
    recommended_action: result.recommendedAction,
    details: { checks: result.checks } as any,
  });
  if (error) console.error("Failed to save analysis:", error.message);
}