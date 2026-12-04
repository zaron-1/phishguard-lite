/**
 * Certificate domain rules shared by the server, UI and offline tests.
 *
 * This module intentionally has no Supabase, DOM or PDF imports so the
 * completion, privacy, idempotency and rate-limit rules can be tested without
 * a database or a browser.
 */

export type CertificateStatus = "valid" | "revoked";

export type CertificateRecord = {
  id: string;
  shortCode: string;
  userId: string;
  courseId: string;
  studentName: string;
  courseTitle: string;
  issuedAt: string;
  startedAt: string;
  completedAt: string;
  studySeconds: number;
  status: CertificateStatus;
  isTest: boolean;
  revokedAt: string | null;
};

export type ClientCertificate = Omit<CertificateRecord, "userId">;

export type PublicCertificate = {
  certificateId: string;
  status: CertificateStatus;
  studentName: string;
  courseTitle: string;
  completionDate: string;
  timeTaken: string;
  issueDate: string;
};

export type PublicCertificateResult =
  | { found: true; certificate: PublicCertificate }
  | { found: false };

export type CertificateDraft = {
  userId: string;
  courseId: string;
  studentName: string;
  courseTitle: string;
  issuedAt: string;
  startedAt: string;
  completedAt: string;
  studySeconds: number;
};

export type CertificatePdfData = {
  certificateId: string;
  shortCode: string;
  studentName: string;
  courseTitle: string;
  completionDate: string;
  issueDate: string;
  timeTaken: string;
  verificationUrl: string;
  isSample?: boolean;
  isTest?: boolean;
  revoked?: boolean;
};

export type CourseCompletionInput = {
  lessonIds: string[];
  completedLessonIds: string[];
  moduleIndexes: number[];
  passedModuleIndexes: number[];
};

export type CourseCompletionResult = {
  eligible: boolean;
  missingLessons: string[];
  missingAssessments: number[];
};

export const SAMPLE_CERTIFICATE_ID = "SAMPLE-PREVIEW";
export const SAMPLE_SHORT_CODE = "PG-SAMP-LE00";
export const CERTIFICATE_APP_NAME = "PhishGuard";

const CERTIFICATE_ID_BYTES = 32; // 256 bits, comfortably above the 128-bit minimum.
const CERTIFICATE_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const SHORT_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const SHORT_CODE_PATTERN = /^PG-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

export class CertificateConflictError extends Error {
  constructor(message = "A certificate with this code already exists.") {
    super(message);
    this.name = "CertificateConflictError";
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 256-bit URL-safe certificate id. Never sequential and never guessable. */
export function randomCertificateId(): string {
  const bytes = new Uint8Array(CERTIFICATE_ID_BYTES);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/** Short human-friendly code in the requested PG-XXXX-XXXX shape. */
export function randomShortCode(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (byte) => SHORT_CODE_ALPHABET[byte & 31]);
  return `PG-${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

export function isPlausibleCertificateId(value: string): boolean {
  return CERTIFICATE_ID_PATTERN.test(value.trim());
}

export function isPlausibleShortCode(value: string): boolean {
  return SHORT_CODE_PATTERN.test(normalizeShortCode(value) ?? "");
}

export function normalizeCertificateId(value: string): string | null {
  const trimmed = value.trim();
  return isPlausibleCertificateId(trimmed) ? trimmed : null;
}

export function normalizeShortCode(value: string): string | null {
  let body = value
    .trim()
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "");
  if (body.startsWith("PG")) body = body.slice(2);
  if (body.length !== 8) return null;
  const code = `PG-${body.slice(0, 4)}-${body.slice(4)}`;
  return SHORT_CODE_PATTERN.test(code) ? code : null;
}

export function isSampleCertificateId(value: string): boolean {
  return value.trim().toUpperCase().startsWith("SAMPLE");
}

export function buildVerificationPath(certificateId: string): string {
  return `/verify/${encodeURIComponent(certificateId)}`;
}

export function buildVerificationUrl(origin: string, certificateId: string): string {
  return `${origin.replace(/\/$/, "")}${buildVerificationPath(certificateId)}`;
}

export function normalizeStudentName(value: string): string {
  const name = value.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 120) {
    throw new Error("Enter the name exactly as it should appear (2–120 characters).");
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error("The certificate name contains unsupported characters.");
  }
  return name;
}

export function formatCertificateDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function formatStudyTime(seconds: number): string {
  if (seconds < 60) return "less than a minute of study";
  if (seconds < 3600) {
    const minutes = Math.max(1, Math.round(seconds / 60));
    return `about ${minutes} minute${minutes === 1 ? "" : "s"} of study`;
  }
  const hours = seconds / 3600;
  const rounded = hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10;
  return `about ${rounded} hour${rounded === 1 ? "" : "s"} of study`;
}

export function formatTimeTaken(
  startedAt: string,
  completedAt: string,
  studySeconds = 0,
): string {
  const start = Date.parse(startedAt);
  const end = Date.parse(completedAt);
  const totalMinutes =
    Number.isFinite(start) && Number.isFinite(end)
      ? Math.max(0, Math.floor((end - start) / 60_000))
      : 0;
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} day${days === 1 ? "" : "s"}`);
  if (hours > 0) parts.push(`${hours} hour${hours === 1 ? "" : "s"}`);
  if (minutes > 0) {
    parts.push(`${minutes} minute${minutes === 1 ? "" : "s"}`);
  }
  const elapsed = parts.length > 0 ? parts.join(", ") : "less than a minute";
  const study = studySeconds > 0 ? ` (${formatStudyTime(studySeconds)})` : "";
  return `Completed in ${elapsed}${study}`;
}

/**
 * Public verification is deliberately an allow-list. Adding a field to the
 * database must never automatically expose it on the public page.
 */
export function toPublicCertificate(record: CertificateRecord): PublicCertificate {
  return {
    certificateId: record.id,
    status: record.status,
    studentName: record.studentName,
    courseTitle: record.courseTitle,
    completionDate: formatCertificateDate(record.completedAt),
    timeTaken: formatTimeTaken(record.startedAt, record.completedAt, record.studySeconds),
    issueDate: formatCertificateDate(record.issuedAt),
  };
}

export function resolvePublicCertificate(
  record: CertificateRecord | null,
  requestedId?: string,
): PublicCertificateResult {
  if (!record) return { found: false };
  if (requestedId && isSampleCertificateId(requestedId)) return { found: false };
  return { found: true, certificate: toPublicCertificate(record) };
}

export function toClientCertificate(record: CertificateRecord): ClientCertificate {
  const { userId: _userId, ...client } = record;
  return client;
}

export function toCertificatePdfData(
  record: CertificateRecord,
  verificationUrl: string,
  options: { isSample?: boolean; revoked?: boolean } = {},
): CertificatePdfData {
  return {
    certificateId: record.id,
    shortCode: record.shortCode,
    studentName: record.studentName,
    courseTitle: record.courseTitle,
    completionDate: formatCertificateDate(record.completedAt),
    issueDate: formatCertificateDate(record.issuedAt),
    timeTaken: formatTimeTaken(record.startedAt, record.completedAt, record.studySeconds),
    verificationUrl,
    isSample: options.isSample,
    isTest: record.isTest,
    revoked: options.revoked,
  };
}

export function evaluateCourseCompletion(input: CourseCompletionInput): CourseCompletionResult {
  const completed = new Set(input.completedLessonIds);
  const passed = new Set(input.passedModuleIndexes);
  const missingLessons = input.lessonIds.filter((id) => !completed.has(id));
  const missingAssessments = input.moduleIndexes.filter((index) => !passed.has(index));
  return {
    eligible: missingLessons.length === 0 && missingAssessments.length === 0,
    missingLessons,
    missingAssessments,
  };
}

export function isAdminRole(roles: readonly string[]): boolean {
  return roles.includes("admin");
}

/** Server-side gate for the dashboard preview card. */
export function adminCertificatePreview(
  isAdmin: boolean,
  sample: CertificateRecord | null,
): ClientCertificate | null {
  if (!isAdmin || !sample) return null;
  return toClientCertificate(sample);
}

export function computeAcademyAccess(isAdmin: boolean) {
  return {
    isAdmin,
    copyProtection: !isAdmin,
    allCoursesUnlocked: isAdmin,
    assessmentGateBypassed: isAdmin,
  };
}

export type RateLimitBucket = {
  count: number;
  resetAt: number;
};

/** Small per-instance sliding-window limiter used by public verification. */
export function consumeRateLimit(
  buckets: Map<string, RateLimitBucket>,
  key: string,
  now = Date.now(),
  limit = 30,
  windowMs = 60_000,
): boolean {
  const current = buckets.get(key);
  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (current.count >= limit) return false;
  current.count += 1;
  return true;
}

export function sampleCertificateRecord(
  studentName: string,
  now = new Date(),
): CertificateRecord {
  const issued = now.toISOString();
  const started = new Date(now.getTime() - (3 * 24 * 60 + 4 * 60 + 12) * 60_000).toISOString();
  return {
    id: SAMPLE_CERTIFICATE_ID,
    shortCode: SAMPLE_SHORT_CODE,
    userId: "sample-preview",
    courseId: "sample-preview",
    studentName: studentName.trim() || "Administrator",
    courseTitle: "Cyber Safety Essentials",
    issuedAt: issued,
    startedAt: started,
    completedAt: issued,
    studySeconds: 5 * 3600,
    status: "valid",
    isTest: false,
    revokedAt: null,
  };
}

export function newCertificateRecord(
  draft: CertificateDraft,
  options: { isTest?: boolean } = {},
): CertificateRecord {
  return {
    id: randomCertificateId(),
    shortCode: randomShortCode(),
    userId: draft.userId,
    courseId: draft.courseId,
    studentName: draft.studentName,
    courseTitle: draft.courseTitle,
    issuedAt: draft.issuedAt,
    startedAt: draft.startedAt,
    completedAt: draft.completedAt,
    studySeconds: Math.max(0, Math.round(draft.studySeconds)),
    status: "valid",
    isTest: options.isTest ?? false,
    revokedAt: null,
  };
}

export type CertificateStore = {
  findReal: (userId: string, courseId: string) => Promise<CertificateRecord | null>;
  insert: (record: CertificateRecord) => Promise<CertificateRecord>;
};

/**
 * Idempotent real-certificate issuance. The partial unique index in Postgres is
 * the final guard; this loop also handles a race where two requests insert at
 * the same time.
 */
export async function issueCertificateWithStore(
  store: CertificateStore,
  draft: CertificateDraft,
): Promise<{ certificate: CertificateRecord; created: boolean }> {
  const existing = await store.findReal(draft.userId, draft.courseId);
  if (existing) return { certificate: existing, created: false };

  let lastConflict: CertificateConflictError | null = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const record = newCertificateRecord(draft);
    try {
      const certificate = await store.insert(record);
      return { certificate, created: true };
    } catch (error) {
      if (!(error instanceof CertificateConflictError)) throw error;
      lastConflict = error;
      const raced = await store.findReal(draft.userId, draft.courseId);
      if (raced) return { certificate: raced, created: false };
    }
  }
  throw lastConflict ?? new Error("Could not allocate a unique certificate code. Please try again.");
}

/** Retry helper for intentionally non-idempotent admin test certificates. */
export async function insertTestCertificateWithStore(
  store: Pick<CertificateStore, "insert">,
  draft: CertificateDraft,
): Promise<CertificateRecord> {
  let lastConflict: CertificateConflictError | null = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      return await store.insert(newCertificateRecord(draft, { isTest: true }));
    } catch (error) {
      if (!(error instanceof CertificateConflictError)) throw error;
      lastConflict = error;
    }
  }
  throw lastConflict ?? new Error("Could not allocate a unique certificate code. Please try again.");
}
