import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { PATHS, courseLessons, getCourse } from "@/lib/academy/catalog";
import {
  CertificateConflictError,
  adminCertificatePreview,
  evaluateCourseCompletion,
  insertTestCertificateWithStore,
  isSampleCertificateId,
  issueCertificateWithStore,
  normalizeStudentName,
  sampleCertificateRecord,
  toClientCertificate,
  type CertificateDraft,
  type CertificateRecord,
  type CertificateStore,
  type ClientCertificate,
} from "./core";

export type CourseCompletionState = {
  eligible: boolean;
  missingLessons: string[];
  missingAssessments: number[];
  suggestedName: string | null;
  startedAt: string;
  completedAt: string;
  studySeconds: number;
  existing: CertificateRecord | null;
};

export type CertificateCourseOption = {
  slug: string;
  title: string;
  pathTitle: string;
};

export type CertificateDashboardData = {
  isAdmin: boolean;
  sample: ClientCertificate | null;
  courses: CertificateCourseOption[];
};

export function mapCertificateRow(row: any): CertificateRecord {
  return {
    id: row.id,
    shortCode: row.short_code,
    userId: row.user_id,
    courseId: row.course_id,
    studentName: row.student_name,
    courseTitle: row.course_title,
    issuedAt: row.issued_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    studySeconds: row.study_seconds,
    status: row.status === "revoked" ? "revoked" : "valid",
    isTest: !!row.is_test,
    revokedAt: row.revoked_at ?? null,
  };
}

function certificateInsert(record: CertificateRecord) {
  return {
    id: record.id,
    short_code: record.shortCode,
    user_id: record.userId,
    course_id: record.courseId,
    student_name: record.studentName,
    course_title: record.courseTitle,
    issued_at: record.issuedAt,
    started_at: record.startedAt,
    completed_at: record.completedAt,
    study_seconds: record.studySeconds,
    status: record.status,
    is_test: record.isTest,
    revoked_at: record.revokedAt,
  };
}

export async function isAdminUser(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "admin")
    .maybeSingle();
  return !error && !!data;
}

export async function assertAdminUser(userId: string): Promise<void> {
  if (!(await isAdminUser(userId))) {
    throw new Error("Access denied: administrator privileges required.");
  }
}

export async function getProfileDisplayName(userId: string): Promise<string | null> {
  const { data } = await supabaseAdmin
    .from("profiles")
    .select("display_name")
    .eq("user_id", userId)
    .maybeSingle();
  const name = data?.display_name?.trim();
  return name || null;
}

export async function findRealCertificate(
  userId: string,
  courseId: string,
): Promise<CertificateRecord | null> {
  const { data, error } = await supabaseAdmin
    .from("certificates")
    .select("*")
    .eq("user_id", userId)
    .eq("course_id", courseId)
    .eq("is_test", false)
    .maybeSingle();
  if (error) throw new Error("Could not load the certificate.");
  return data ? mapCertificateRow(data) : null;
}

async function insertCertificate(record: CertificateRecord): Promise<CertificateRecord> {
  const { data, error } = await supabaseAdmin
    .from("certificates")
    .insert(certificateInsert(record))
    .select("*")
    .single();
  if (error) {
    if (error.code === "23505") throw new CertificateConflictError();
    throw new Error("Could not save the certificate.");
  }
  if (!data) throw new Error("Could not save the certificate.");
  return mapCertificateRow(data);
}

const store: CertificateStore = {
  findReal: findRealCertificate,
  insert: insertCertificate,
};

export async function loadCourseCompletion(
  userId: string,
  courseSlug: string,
): Promise<CourseCompletionState> {
  const entry = getCourse(courseSlug);
  if (!entry) throw new Error("That course does not exist.");
  const lessons = courseLessons(courseSlug);
  const moduleIndexes = entry.course.modules.map((_, index) => index);
  const finalModuleIndex = moduleIndexes[moduleIndexes.length - 1] ?? 0;

  const [progressRes, moduleRes, finalAttemptRes, profileRes, existing] = await Promise.all([
    supabaseAdmin
      .from("academy_progress")
      .select("lesson_id, completed, listened_seconds, created_at, completed_at")
      .eq("user_id", userId)
      .eq("course_slug", courseSlug),
    supabaseAdmin
      .from("academy_module_progress")
      .select("module_index, assessment_passed, assessment_score")
      .eq("user_id", userId)
      .eq("course_slug", courseSlug),
    supabaseAdmin
      .from("academy_assessment_attempts")
      .select("created_at")
      .eq("user_id", userId)
      .eq("course_slug", courseSlug)
      .eq("module_index", finalModuleIndex)
      .eq("passed", true)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from("profiles")
      .select("display_name")
      .eq("user_id", userId)
      .maybeSingle(),
    findRealCertificate(userId, courseSlug),
  ]);

  const progress = progressRes.data ?? [];
  const modules = moduleRes.data ?? [];
  const completion = evaluateCourseCompletion({
    lessonIds: lessons.map((lesson) => lesson.id),
    completedLessonIds: progress.filter((row) => row.completed).map((row) => row.lesson_id),
    moduleIndexes,
    passedModuleIndexes: modules
      .filter((row) => row.assessment_passed)
      .map((row) => row.module_index),
  });

  const starts = progress
    .map((row) => Date.parse(row.created_at))
    .filter((value) => Number.isFinite(value));
  const lessonCompletions = progress
    .map((row) => (row.completed_at ? Date.parse(row.completed_at) : Number.NaN))
    .filter((value) => Number.isFinite(value));
  const finalAttemptAt = finalAttemptRes.data?.created_at
    ? Date.parse(finalAttemptRes.data.created_at)
    : Number.NaN;
  const now = Date.now();
  const startedAtMs = starts.length > 0 ? Math.min(...starts) : now;
  const completedAtMs = Number.isFinite(finalAttemptAt)
    ? finalAttemptAt
    : lessonCompletions.length > 0
      ? Math.max(...lessonCompletions)
      : now;
  const studySeconds = progress.reduce((total, row) => total + (row.listened_seconds ?? 0), 0);

  return {
    eligible: completion.eligible,
    missingLessons: completion.missingLessons,
    missingAssessments: completion.missingAssessments,
    suggestedName: profileRes.data?.display_name?.trim() || null,
    startedAt: new Date(startedAtMs).toISOString(),
    completedAt: new Date(completedAtMs).toISOString(),
    studySeconds,
    existing,
  };
}

export async function issueStudentCertificate(
  userId: string,
  courseSlug: string,
  rawName: string,
): Promise<ClientCertificate> {
  const entry = getCourse(courseSlug);
  if (!entry) throw new Error("That course does not exist.");
  const completion = await loadCourseCompletion(userId, courseSlug);
  if (completion.existing) return toClientCertificate(completion.existing);
  if (!completion.eligible) {
    throw new Error(
      "Complete every lesson and pass every module assessment before issuing a certificate.",
    );
  }
  const studentName = normalizeStudentName(rawName || completion.suggestedName || "");
  const draft: CertificateDraft = {
    userId,
    courseId: courseSlug,
    studentName,
    courseTitle: entry.course.title,
    issuedAt: new Date().toISOString(),
    startedAt: completion.startedAt,
    completedAt: completion.completedAt,
    studySeconds: completion.studySeconds,
  };
  const { certificate } = await issueCertificateWithStore(store, draft);
  return toClientCertificate(certificate);
}

export async function issueAdminTestCertificate(
  adminId: string,
  courseSlug: string,
): Promise<ClientCertificate> {
  await assertAdminUser(adminId);
  const entry = getCourse(courseSlug);
  if (!entry) throw new Error("That course does not exist.");
  const studentName = (await getProfileDisplayName(adminId)) ?? "Administrator";
  const now = new Date().toISOString();
  const certificate = await insertTestCertificateWithStore(
    { insert: insertCertificate },
    {
      userId: adminId,
      courseId: courseSlug,
      studentName,
      courseTitle: entry.course.title,
      issuedAt: now,
      startedAt: now,
      completedAt: now,
      studySeconds: 0,
    },
  );
  return toClientCertificate(certificate);
}

export async function getMyCertificate(
  userId: string,
  certificateId: string,
): Promise<ClientCertificate | null> {
  const { data, error } = await supabaseAdmin
    .from("certificates")
    .select("*")
    .eq("id", certificateId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("Could not load the certificate.");
  return data ? toClientCertificate(mapCertificateRow(data)) : null;
}

export async function listMyCertificates(userId: string): Promise<ClientCertificate[]> {
  const { data, error } = await supabaseAdmin
    .from("certificates")
    .select("*")
    .eq("user_id", userId)
    .order("issued_at", { ascending: false })
    .limit(100);
  if (error) throw new Error("Could not load your certificates.");
  return (data ?? []).map((row) => toClientCertificate(mapCertificateRow(row)));
}

export async function listAdminCertificates(adminId: string): Promise<ClientCertificate[]> {
  await assertAdminUser(adminId);
  const { data, error } = await supabaseAdmin
    .from("certificates")
    .select("*")
    .order("issued_at", { ascending: false })
    .limit(500);
  if (error) throw new Error("Could not load certificates.");
  return (data ?? []).map((row) => toClientCertificate(mapCertificateRow(row)));
}

export async function revokeCertificate(
  adminId: string,
  certificateId: string,
): Promise<ClientCertificate> {
  await assertAdminUser(adminId);
  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from("certificates")
    .update({ status: "revoked", revoked_at: now, revoked_by: adminId })
    .eq("id", certificateId)
    .select("*")
    .single();
  if (error || !data) throw new Error("Could not revoke that certificate.");
  await supabaseAdmin.from("admin_actions").insert({
    admin_id: adminId,
    action: "revoke_certificate",
    target_user_id: data.user_id,
    details: { certificate_id: certificateId },
  });
  return toClientCertificate(mapCertificateRow(data));
}

export async function getPublicCertificateById(
  certificateId: string,
): Promise<CertificateRecord | null> {
  if (isSampleCertificateId(certificateId)) return null;
  const { data, error } = await supabaseAdmin
    .from("certificates")
    .select("*")
    .eq("id", certificateId)
    .maybeSingle();
  if (error) throw new Error("Could not verify the certificate.");
  return data ? mapCertificateRow(data) : null;
}

export async function getPublicCertificateByCode(
  shortCode: string,
): Promise<CertificateRecord | null> {
  const { data, error } = await supabaseAdmin
    .from("certificates")
    .select("*")
    .eq("short_code", shortCode)
    .maybeSingle();
  if (error) throw new Error("Could not verify the certificate.");
  return data ? mapCertificateRow(data) : null;
}

export async function getValidCertificateForPdf(
  certificateId: string,
): Promise<CertificateRecord | null> {
  const record = await getPublicCertificateById(certificateId);
  if (!record || record.status !== "valid") return null;
  return record;
}

export async function getCertificateDashboardData(
  userId: string,
): Promise<CertificateDashboardData> {
  const isAdmin = await isAdminUser(userId);
  if (!isAdmin) return { isAdmin: false, sample: null, courses: [] };
  const displayName = (await getProfileDisplayName(userId)) ?? "Administrator";
  const sample = sampleCertificateRecord(displayName);
  const courses = PATHS.flatMap((path) =>
    path.courses.map((course) => ({
      slug: course.slug,
      title: course.title,
      pathTitle: path.title,
    })),
  );
  return { isAdmin: true, sample: adminCertificatePreview(true, sample), courses };
}
