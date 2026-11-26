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
    const result = await runAnalysis(data.url, {
      fetch: globalThis.fetch,
      env: process.env as unknown as Record<string, string | undefined>,
    } as AnalyzeDeps);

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
    details: {
      checks: result.checks,
      normalizedUrl: result.normalizedUrl,
      finalUrl: result.finalUrl,
      redirectChain: result.redirectChain,
      dnsResolved: result.dnsResolved,
      contributingSignals: result.contributingSignals,
    } as any,
  });
  if (error) console.error("Failed to save analysis:", error.message);
}
