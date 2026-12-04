import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import {
  runAnalysis,
  type AnalysisResult,
  type AnalysisCheck,
  type AnalyzeDeps,
  type VerdictTier,
} from "@/lib/phishing.helpers";

export type { AnalysisResult, AnalysisCheck, VerdictTier };

const AnalyzeInput = z.object({
  url: z.string().min(1).max(4096),
});

export const analyzeUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => AnalyzeInput.parse(input))
  .handler(async ({ data, context }) => {
    const referenceId = (typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2)) as string;
    try {
      const result = await runAnalysis(data.url, {
        env: process.env as unknown as Record<string, string | undefined>,
      } as AnalyzeDeps);

      persistAnalysis(context, result).catch((e) => console.error("Persist error:", e));
      return result;
    } catch (e) {
      // Log reference server-side only; never leak internal error text or reference IDs to the client.
      console.error(`[phishing-analysis:${referenceId}] Internal error:`, e);
      // Return an Inconclusive result instead of throwing (auth errors propagate via middleware).
      return {
        url: data.url,
        normalizedUrl: data.url,
        hostname: null,
        urlClassification: "Unrecognized URL",
        videoId: null,
        finalUrl: null,
        redirectChain: [],
        verdict: "Inconclusive" as VerdictTier,
        riskScore: 0,
        threatScore: 0,
        verificationStatus: "Verification incomplete",
        verificationCoverage: "none",
        verificationNotes: ["Analysis could not be completed; no verification was performed."],
        redirectVerification: {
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
          reason: "Analysis could not be completed; redirect verification was not performed.",
          hops: [],
          chain: [],
        },
        explanation: "Analysis could not be completed; the URL remains unverified.",
        recommendedAction: "Proceed with caution until verification is complete.",
        dnsResolved: null,
        contributingSignals: [],
        checks: [{ name: "Input", status: "fail", detail: "Page could not be loaded." }],
      } as AnalysisResult;
    }
  });

async function persistAnalysis(context: any, result: AnalysisResult) {
  const { error } = await context.supabase.from("phishing_analyses").insert({
    user_id: context.userId,
    url: result.url,
    verdict: result.verdict,
    risk_score: result.riskScore,
    explanation: result.explanation,
    recommended_action: result.recommendedAction,
    details: {
      checks: result.checks,
      normalizedUrl: result.normalizedUrl,
      hostname: result.hostname,
      urlClassification: result.urlClassification,
      videoId: result.videoId,
      finalUrl: result.finalUrl,
      redirectChain: result.redirectChain,
      dnsResolved: result.dnsResolved,
      contributingSignals: result.contributingSignals,
    } as any,
  });
  if (error) console.error("Failed to save analysis:", error.message);
}
