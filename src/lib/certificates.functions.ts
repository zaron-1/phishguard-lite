import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { certificateFilename, bytesToBase64 } from "@/lib/certificates/download";
import {
  buildVerificationUrl,
  consumeRateLimit,
  normalizeCertificateId,
  normalizeShortCode,
  resolvePublicCertificate,
  sampleCertificateRecord,
  toCertificatePdfData,
  type CertificatePdfData,
  type CertificateRecord,
  type ClientCertificate,
  type PublicCertificateResult,
  type RateLimitBucket,
} from "@/lib/certificates/core";
import { buildCertificatePdf } from "@/lib/certificates/pdf";
import {
  assertAdminUser,
  getCertificateDashboardData,
  getMyCertificate,
  getProfileDisplayName,
  getPublicCertificateByCode,
  getPublicCertificateById,
  getValidCertificateForPdf,
  issueAdminTestCertificate,
  issueStudentCertificate,
  listAdminCertificates,
  listMyCertificates,
  revokeCertificate,
  type CertificateDashboardData,
} from "@/lib/certificates/service.server";

const CertificateIdInput = z.object({
  certificateId: z.string().min(8).max(200),
});

const CourseCertificateInput = z.object({
  courseSlug: z.string().min(1).max(120),
  name: z.string().min(1).max(200).optional(),
});

const ShortCodeInput = z.object({
  shortCode: z.string().min(4).max(40),
});

const verificationBuckets = new Map<string, RateLimitBucket>();
const pdfCache = new Map<string, { base64: string; filename: string; expiresAt: number }>();
const PDF_CACHE_MS = 15 * 60_000;

async function requestMetadata(): Promise<{ origin: string; ip: string }> {
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    const request = getRequest();
    if (request?.headers) {
      const originHeader = request.headers.get("origin");
      const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
      const isLocal =
        host.startsWith("localhost") ||
        host.startsWith("127.0.0.1") ||
        host.startsWith("[::1]");
      const protocol =
        request.headers.get("x-forwarded-proto") ?? (isLocal ? "http" : "https");
      const origin =
        originHeader && /^https?:\/\//i.test(originHeader)
          ? originHeader
          : host
            ? `${protocol}://${host}`
            : (process.env.APP_URL ?? "https://phishguard.app");
      const forwarded = request.headers.get("x-forwarded-for");
      const ip =
        request.headers.get("cf-connecting-ip") ??
        forwarded?.split(",")[0]?.trim() ??
        request.headers.get("x-real-ip") ??
        "unknown";
      return { origin: origin.replace(/\/$/, ""), ip };
    }
  } catch {
    // Offline/test environments have no request context.
  }
  return {
    origin: (process.env.APP_URL ?? "https://phishguard.app").replace(/\/$/, ""),
    ip: "unknown",
  };
}

async function enforceVerificationLimit(): Promise<void> {
  const { ip } = await requestMetadata();
  if (!consumeRateLimit(verificationBuckets, `verify:${ip}`, Date.now(), 30, 60_000)) {
    throw new Error("Too many verification attempts. Please wait a minute and try again.");
  }
}

function pdfData(
  record: CertificateRecord,
  origin: string,
  options: { isSample?: boolean; revoked?: boolean } = {},
): CertificatePdfData {
  return toCertificatePdfData(record, buildVerificationUrl(origin, record.id), options);
}

async function renderPdf(data: CertificatePdfData): Promise<{ base64: string; filename: string }> {
  const cacheKey = `${data.certificateId}:${data.verificationUrl}:${data.isSample ? "sample" : data.isTest ? "test" : "real"}:${data.revoked ? "revoked" : "valid"}`;
  const cached = pdfCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached;
  const { bytes } = await buildCertificatePdf(data);
  const result = {
    base64: bytesToBase64(bytes),
    filename: certificateFilename(data.courseTitle),
    expiresAt: Date.now() + PDF_CACHE_MS,
  };
  pdfCache.set(cacheKey, result);
  if (pdfCache.size > 200) {
    const oldest = pdfCache.keys().next().value;
    if (oldest) pdfCache.delete(oldest);
  }
  return { base64: result.base64, filename: result.filename };
}

export const getCertificateDashboard = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<CertificateDashboardData> => {
    return getCertificateDashboardData(context.userId);
  });


export const issueCourseCertificate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => CourseCertificateInput.parse(input))
  .handler(async ({ context, data }): Promise<ClientCertificate> => {
    return issueStudentCertificate(context.userId, data.courseSlug, data.name ?? "");
  });

export const issueTestCertificate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ courseSlug: z.string().min(1).max(120) }).parse(input),
  )
  .handler(async ({ context, data }): Promise<ClientCertificate> => {
    return issueAdminTestCertificate(context.userId, data.courseSlug);
  });

export const getMyCertificateFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => CertificateIdInput.parse(input))
  .handler(async ({ context, data }): Promise<ClientCertificate | null> => {
    return getMyCertificate(context.userId, data.certificateId);
  });

export const listMyCertificatesFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ClientCertificate[]> => {
    return listMyCertificates(context.userId);
  });

export const listAdminCertificatesFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ClientCertificate[]> => {
    return listAdminCertificates(context.userId);
  });

export const revokeCertificateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => CertificateIdInput.parse(input))
  .handler(async ({ context, data }): Promise<ClientCertificate> => {
    return revokeCertificate(context.userId, data.certificateId);
  });

export const verifyCertificate = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => CertificateIdInput.parse(input))
  .handler(async ({ data }): Promise<PublicCertificateResult> => {
    await enforceVerificationLimit();
    const certificateId = normalizeCertificateId(data.certificateId);
    if (!certificateId) return { found: false };
    const record = await getPublicCertificateById(certificateId);
    return resolvePublicCertificate(record, certificateId);
  });

export const verifyCertificateByCode = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => ShortCodeInput.parse(input))
  .handler(async ({ data }): Promise<PublicCertificateResult> => {
    await enforceVerificationLimit();
    const shortCode = normalizeShortCode(data.shortCode);
    if (!shortCode) return { found: false };
    const record = await getPublicCertificateByCode(shortCode);
    return resolvePublicCertificate(record, record?.id);
  });

export const getCertificatePdf = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => CertificateIdInput.parse(input))
  .handler(async ({ data }): Promise<{ base64: string; filename: string }> => {
    const certificateId = normalizeCertificateId(data.certificateId);
    if (!certificateId) throw new Error("Certificate not found or revoked.");
    const record = await getValidCertificateForPdf(certificateId);
    if (!record) throw new Error("Certificate not found or revoked.");
    const { origin } = await requestMetadata();
    return renderPdf(pdfData(record, origin, { revoked: false }));
  });

export const getSampleCertificatePdf = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ base64: string; filename: string }> => {
    await assertAdminUser(context.userId);
    const displayName = (await getProfileDisplayName(context.userId)) ?? "Administrator";
    const sample = sampleCertificateRecord(displayName);
    const { origin } = await requestMetadata();
    return renderPdf(pdfData(sample, origin, { isSample: true }));
  });


