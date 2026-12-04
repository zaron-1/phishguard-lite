import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  ShieldCheck,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Minus,
  History,
  RotateCcw,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import { analyzeUrl, type AnalysisResult, type AnalysisCheck, type VerdictTier } from "@/lib/phishing.functions";
import { getMySearchHistory, addSearchHistory } from "@/lib/rbac.functions";
import { SecurityReportDialog } from "@/components/security-report-dialog";

type VerificationStatus =
  | "Verified"
  | "Clean"
  | "Malicious"
  | "Suspicious"
  | "Inconclusive"
  | "Not configured"
  | "Access restricted"
  | "Verification incomplete";

type VerificationCoverage = "complete" | "partial" | "none";

interface RedirectHop {
  url: string;
  status: number | null;
  classification: string;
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

/**
 * Local projection of the analyzer result that includes the verification
 * fields. The shared helper adds these to AnalysisResult; keeping the view
 * here makes this route type-safe while that contract is rolling out.
 */
type AnalyzerResult = AnalysisResult & {
  threatScore?: number;
  verificationStatus?: VerificationStatus;
  verificationCoverage?: VerificationCoverage;
  verificationNotes?: string[];
  redirectVerification?: RedirectVerification;
};

export const Route = createFileRoute("/_authenticated/analyzer")({
  head: () => ({
    meta: [
      { title: "Phishing Analyzer — PhishGuard Lite" },
      {
        name: "description",
        content: "Analyze suspicious URLs and review phishing risks with PhishGuard.",
      },
      { property: "og:title", content: "Phishing Analyzer — PhishGuard Lite" },
      {
        property: "og:description",
        content: "Analyze suspicious URLs and review phishing risks with PhishGuard.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Analyzer,
});

const STATUS_ICON = {
  pass: CheckCircle2,
  warn: AlertTriangle,
  fail: XCircle,
  unavailable: Minus,
} as const;

const STATUS_COLOR = {
  pass: "text-green-500",
  warn: "text-yellow-500",
  fail: "text-destructive",
  unavailable: "text-muted-foreground",
} as const;

const VERDICT_BADGE: Record<VerdictTier, { variant: string; label: string }> = {
  Safe: { variant: "default", label: "Safe" },
  "Low Risk": { variant: "secondary", label: "Low Risk" },
  Suspicious: { variant: "secondary", label: "Suspicious" },
  Dangerous: { variant: "destructive", label: "Dangerous" },
  Inconclusive: { variant: "outline", label: "Inconclusive" },
};

const VERIFICATION_BADGE: Record<
  VerificationStatus,
  {
    label: string;
    variant: "default" | "secondary" | "destructive" | "outline";
    className: string;
  }
> = {
  Verified: {
    label: "Verified",
    variant: "default",
    className: "bg-green-600 hover:bg-green-600/80",
  },
  Clean: {
    label: "Clean",
    variant: "default",
    className: "bg-emerald-600 hover:bg-emerald-600/80",
  },
  Malicious: {
    label: "Malicious",
    variant: "destructive",
    className: "",
  },
  Suspicious: {
    label: "Suspicious",
    variant: "secondary",
    className: "bg-amber-500 hover:bg-amber-500/80 text-amber-950",
  },
  Inconclusive: {
    label: "Inconclusive",
    variant: "outline",
    className: "",
  },
  "Not configured": {
    label: "Not configured",
    variant: "outline",
    className: "text-muted-foreground",
  },
  "Access restricted": {
    label: "Access restricted",
    variant: "secondary",
    className: "bg-amber-600 hover:bg-amber-600/80 text-amber-50",
  },
  "Verification incomplete": {
    label: "Verification incomplete",
    variant: "outline",
    className: "text-amber-700 border-amber-400 bg-amber-50",
  },
};

const COVERAGE_LABEL: Record<VerificationCoverage, string> = {
  complete: "Complete",
  partial: "Partial",
  none: "None",
};

function verdictVariant(verdict: VerdictTier) {
  const v = VERDICT_BADGE[verdict];
  if (v.variant === "destructive") return "destructive";
  if (v.variant === "secondary") return "secondary";
  return "default";
}

function VerificationBadge({ status }: { status?: VerificationStatus }) {
  const resolved: VerificationStatus = status ?? "Verification incomplete";
  const v = VERIFICATION_BADGE[resolved] ?? VERIFICATION_BADGE["Verification incomplete"];
  return (
    <Badge variant={v.variant} className={v.className} title="Verification status">
      Verification: {v.label}
    </Badge>
  );
}

function Analyzer() {
  const [url, setUrl] = useState("");
  const queryClient = useQueryClient();
  const analyze = useServerFn(analyzeUrl);
  const fetchHistory = useServerFn(getMySearchHistory);
  const saveSearch = useServerFn(addSearchHistory);

  const { data: history } = useQuery({
    queryKey: ["search-history"],
    queryFn: () => fetchHistory(),
  });

  const recent = (history ?? []).filter((r) => r.searchCategory === "url").slice(0, 8);

  const mutation = useMutation<AnalysisResult, Error, string>({
    mutationFn: (value) => analyze({ data: { url: value } }),
    onSuccess: (_res, value) => {
      // Fire-and-forget: history save should never block the analysis response
      saveSearch({
        data: { searchQuery: value, searchCategory: "url", searchResultsCount: 1 },
      }).catch(() => {/* history is best-effort */});
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["search-history"] });
      queryClient.invalidateQueries({ queryKey: ["user-dashboard"] });
    },
    onError: () => toast.error("Analysis could not be completed."),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = url.trim();
    if (trimmed.length < 1) {
      toast.error("Please enter a URL.");
      return;
    }
    mutation.mutate(trimmed);
  };

  const result = mutation.data as AnalyzerResult | undefined;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold">Phishing Analyzer</h1>
      </div>
      <p className="text-sm text-muted-foreground">
        Paste a URL and we'll analyze it for phishing risk.
      </p>

      <form onSubmit={submit} className="flex gap-2">
        <Input
          type="text"
          inputMode="url"
          placeholder="https://example.com/login"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={mutation.isPending}
        />
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
          Analyze
        </Button>
      </form>

      {recent.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <History className="h-4 w-4 text-primary" /> Recent searches
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-2">
              {recent.map((r: any) => (
                <div key={r.id} className="flex max-w-full items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="max-w-full"
                    disabled={mutation.isPending}
                    onClick={() => {
                      setUrl(r.searchQuery);
                      mutation.mutate(r.searchQuery);
                    }}
                    title={`Re-analyze ${r.searchQuery}`}
                  >
                    <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{r.searchQuery}</span>
                  </Button>
                  <SecurityReportDialog url={r.searchQuery} label="Report" variant="secondary" />
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {result && (
        <Card>
          <CardHeader className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <CardTitle className="truncate text-base" title={result.normalizedUrl || result.url}>
                {result.normalizedUrl || result.url}
              </CardTitle>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                <Badge variant={verdictVariant(result.verdict)}>
                  {result.verdict}
                </Badge>
                <VerificationBadge status={result.verificationStatus} />
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>Threat score</span>
                <span>{result.threatScore ?? result.riskScore}/100</span>
              </div>
              <Progress value={result.threatScore ?? result.riskScore} />
            </div>
            <div className="text-xs text-muted-foreground">
              <span className="font-medium">Hostname:</span> {result.hostname ?? "Unavailable"}
              <span className="mx-2">·</span>
              <span className="font-medium">URL classification:</span> {result.urlClassification}
            </div>
            {result.dnsResolved !== null && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>DNS: </span>
                {result.dnsResolved === true
                  ? "Resolved"
                  : result.dnsResolved === false
                    ? "Unresolved (NXDOMAIN; expiration or maliciousness not established)"
                    : "Unavailable"}
              </div>
            )}
          </CardHeader>

          <CardContent className="space-y-4">
            <div className="rounded-lg border bg-muted/40 p-3 text-sm">
              <span className="font-medium block mb-1">Assessment</span>
              <p className="text-sm">{result.explanation}</p>
            </div>

            {result.recommendedAction && (
              <div className="rounded-lg border border-dashed bg-amber-50 p-3 text-sm">
                <span className="font-medium text-amber-800 block mb-1">Recommendation:</span>
                <span className="text-amber-800">{result.recommendedAction}</span>
              </div>
            )}

            {(result.verificationStatus || result.verificationCoverage) && (
              <div className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">Verification</span>
                  <VerificationBadge status={result.verificationStatus} />
                </div>
                {result.verificationCoverage && (
                  <div className="text-xs text-muted-foreground">
                    <span className="font-medium">Coverage:</span>{" "}
                    {COVERAGE_LABEL[result.verificationCoverage] ?? result.verificationCoverage}
                  </div>
                )}
              </div>
            )}

            {result.verificationNotes && result.verificationNotes.length > 0 && (
              <div className="rounded-lg border border-dashed bg-muted/40 p-3 text-xs text-muted-foreground">
                <span className="font-medium mb-1 block text-foreground">Verification notes</span>
                <ul className="list-disc list-inside space-y-1">
                  {result.verificationNotes.map((note, i) => (
                    <li key={i}>{note}</li>
                  ))}
                </ul>
              </div>
            )}

            {result.redirectVerification && (
              <div className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">Redirect verification</span>
                  <span className="text-xs text-muted-foreground">
                    {result.redirectVerification.completed ? "Completed" : "Incomplete"}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {result.redirectVerification.reason}
                </p>
                <div className="text-xs text-muted-foreground">
                  <span className="font-medium">Hops:</span> {result.redirectVerification.hopCount}
                  <span className="mx-2">·</span>
                  <span className="font-medium">Final URL:</span>{" "}
                  {result.redirectVerification.finalUrl ?? "Unavailable"}
                </div>
                {(result.redirectVerification.loopDetected ||
                  result.redirectVerification.limitReached ||
                  result.redirectVerification.ssrfBlocked) && (
                  <div className="flex flex-wrap gap-2 text-xs text-amber-700">
                    {result.redirectVerification.loopDetected && <span>Loop detected</span>}
                    {result.redirectVerification.limitReached && <span>Redirect limit reached</span>}
                    {result.redirectVerification.ssrfBlocked && <span>SSRF blocked</span>}
                  </div>
                )}
                {result.redirectVerification.hops.length > 0 ? (
                  <ol className="space-y-2">
                    {result.redirectVerification.hops.map((hop, i) => (
                      <li
                        key={`${hop.url}-${i}`}
                        className="rounded-md border bg-background p-2 text-xs"
                      >
                        <div className="break-all font-medium">{hop.url}</div>
                        <div className="mt-1 flex flex-wrap gap-x-3 text-muted-foreground">
                          <span>Status: {hop.status ?? "Unavailable"}</span>
                          <span>Classification: {hop.classification}</span>
                          <span>Method: {hop.method}</span>
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  result.redirectVerification.completed &&
                  result.redirectVerification.hopCount === 0 && (
                    <p className="text-xs text-muted-foreground">No redirects observed</p>
                  )
                )}
                {result.redirectVerification.chain.length > 0 && (
                  <div className="text-xs text-muted-foreground">
                    <span className="font-medium">Chain:</span>{" "}
                    <span className="break-all">
                      {result.redirectVerification.chain.join(" → ")}
                    </span>
                  </div>
                )}
              </div>
            )}

            {result.contributingSignals.length > 0 && (
              <div className="rounded-lg border bg-red-50 p-3 text-sm">
                <span className="font-medium text-red-800 block mb-1">What contributed points:</span>
                <ul className="list-disc list-inside text-red-700 space-y-1 text-xs">
                  {result.contributingSignals.map((s: string, i: number) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>
            )}

            {result.checks.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold mb-2">Checks</h3>
                <ul className="space-y-2">
                  {result.checks.map((check: AnalysisCheck, i: number) => {
                    const Icon = STATUS_ICON[check.status] ?? AlertTriangle;
                    return (
                      <li key={`${check.name}-${i}`} className="flex items-start gap-2 text-sm">
                        <Icon
                          className={`mt-0.5 h-4 w-4 shrink-0 ${STATUS_COLOR[check.status] ?? ""}`}
                        />
                        <div>
                          <span className="font-medium">{check.name}</span>
                          <span className="text-muted-foreground"> — {check.detail}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed p-3">
              <p className="text-xs text-muted-foreground">
                Need depth? Generate a full OWASP-style vulnerability assessment for this site and
                download it as PDF.
              </p>
              <SecurityReportDialog
                url={result.normalizedUrl || result.url}
                size="default"
                variant="default"
                label="Generate security report"
              />
            </div>

            <div className="flex gap-2">
              <Button
                type="button"
                onClick={() => {
                  setUrl(result.normalizedUrl || result.url);
                  mutation.mutate(result.normalizedUrl || result.url);
                }}
                disabled={mutation.isPending}
              >
                <RotateCcw className="h-4 w-4 mr-2 animate-spin" />
                Re-check
              </Button>
              <SecurityReportDialog
                url={result.normalizedUrl || result.url}
                label="Report"
                variant="secondary"
              />
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
