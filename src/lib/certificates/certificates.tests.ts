/* ================================================================
   Certificate tests — offline, no database, no browser.
   Run with:
     node --experimental-strip-types src/lib/certificates/certificates.tests.ts
   ================================================================ */

import { Buffer } from "node:buffer";
import { inflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import {
  CertificateConflictError,
  SAMPLE_CERTIFICATE_ID,
  adminCertificatePreview,
  buildVerificationUrl,
  computeAcademyAccess,
  consumeRateLimit,
  evaluateCourseCompletion,
  formatStudyTime,
  formatTimeTaken,
  isAdminRole,
  isPlausibleCertificateId,
  isPlausibleShortCode,
  isSampleCertificateId,
  issueCertificateWithStore,
  normalizeCertificateId,
  normalizeShortCode,
  randomCertificateId,
  randomShortCode,
  resolvePublicCertificate,
  sampleCertificateRecord,
  toCertificatePdfData,
  toPublicCertificate,
  type CertificateRecord,
  type CertificateStore,
} from "./core.ts";
import { buildCertificatePdf } from "./pdf.ts";

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`PASS  | ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  | ${name}${detail ? " — " + detail : ""}`);
  }
}

function makeRecord(overrides: Partial<CertificateRecord> = {}): CertificateRecord {
  return {
    id: randomCertificateId(),
    shortCode: randomShortCode(),
    userId: "user-secret-id",
    courseId: "cybersecurity-foundations",
    studentName: "Ada Lovelace",
    courseTitle: "Cybersecurity Foundations",
    issuedAt: "2026-12-04T10:00:00.000Z",
    startedAt: "2026-12-01T06:00:00.000Z",
    completedAt: "2026-12-04T10:00:00.000Z",
    studySeconds: 5 * 3600,
    status: "valid",
    isTest: false,
    revokedAt: null,
    ...overrides,
  };
}

/** pdf-lib stores page text as hex-encoded strings inside Flate streams. */
function extractPdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("latin1");
  const chunks: string[] = [];
  const streamPattern = /stream\r?\n/g;
  let match: RegExpExecArray | null = streamPattern.exec(raw);
  while (match) {
    const start = match.index + match[0].length;
    const end = raw.indexOf("endstream", start);
    if (end > start) {
      const compressed = Buffer.from(raw.slice(start, end).replace(/\r?\n$/, ""), "latin1");
      try {
        chunks.push(inflateSync(compressed).toString("latin1"));
      } catch {
        // Ignore non-Flate streams.
      }
    }
    match = streamPattern.exec(raw);
  }
  const content = chunks.join("\n");
  const decoded = content.replace(/<([0-9A-Fa-f]+)>\s*Tj/g, (_match, hex: string) =>
    Buffer.from(hex, "hex").toString("latin1"),
  );
  return `${content}\n${decoded}`;
}

async function main() {
  console.log("\n=== IDs, short codes and sample rejection ===");
  {
    const id = randomCertificateId();
    const secondId = randomCertificateId();
    check("certificate id is 256 bits of hex (64 chars)", id.length === 64 && /^[0-9a-f]{64}$/.test(id), id);
    check("certificate id is not sequential", id !== secondId);
    check("certificate id passes plausibility check", isPlausibleCertificateId(id));
    check("short code matches PG-XXXX-XXXX", /^PG-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(randomShortCode()));
    check("short code normalizes without prefix", normalizeShortCode("abcd1234") === "PG-ABCD-1234");
    check("short code normalizes with prefix", normalizeShortCode("PG-ABCD-1234") === "PG-ABCD-1234");
    check("invalid short code is rejected", normalizeShortCode("nope") === null);
    check("plausible short code helper", isPlausibleShortCode("PG-ABCD-1234"));
    check("sample id is recognized", isSampleCertificateId(SAMPLE_CERTIFICATE_ID));
    check("random textual id is rejected", normalizeCertificateId("short") === null);
    check("random 64-char id is accepted by the input check", !!normalizeCertificateId(id));
  }

  console.log("\n=== Completion gate ===");
  {
    const all = evaluateCourseCompletion({
      lessonIds: ["a", "b", "c"],
      completedLessonIds: ["a", "b"],
      moduleIndexes: [0, 1],
      passedModuleIndexes: [0, 1],
    });
    check("missing lesson blocks certificate", !all.eligible && all.missingLessons.includes("c"));
    const noFinal = evaluateCourseCompletion({
      lessonIds: ["a", "b", "c"],
      completedLessonIds: ["a", "b", "c"],
      moduleIndexes: [0, 1],
      passedModuleIndexes: [0],
    });
    check("missing final assessment blocks certificate", !noFinal.eligible && noFinal.missingAssessments.includes(1));
    const done = evaluateCourseCompletion({
      lessonIds: ["a", "b", "c"],
      completedLessonIds: ["a", "b", "c"],
      moduleIndexes: [0, 1],
      passedModuleIndexes: [0, 1],
    });
    check("all lessons plus all assessments is eligible", done.eligible);
  }

  console.log("\n=== Idempotent issuance ===");
  {
    const rows = new Map<string, CertificateRecord>();
    let inserts = 0;
    const store: CertificateStore = {
      findReal: async (userId, courseId) =>
        [...rows.values()].find(
          (row) => row.userId === userId && row.courseId === courseId && !row.isTest,
        ) ?? null,
      insert: async (record) => {
        inserts += 1;
        if ([...rows.values()].some((row) => row.shortCode === record.shortCode)) {
          throw new CertificateConflictError();
        }
        rows.set(record.id, record);
        return record;
      },
    };
    const draft = {
      userId: "student-1",
      courseId: "cybersecurity-foundations",
      studentName: "Ada Lovelace",
      courseTitle: "Cybersecurity Foundations",
      issuedAt: "2026-12-04T10:00:00.000Z",
      startedAt: "2026-12-01T06:00:00.000Z",
      completedAt: "2026-12-04T10:00:00.000Z",
      studySeconds: 18_000,
    };
    const first = await issueCertificateWithStore(store, draft);
    const second = await issueCertificateWithStore(store, draft);
    check("first issuance creates a certificate", first.created && rows.size === 1);
    check("second request returns the same certificate", !second.created && second.certificate.id === first.certificate.id);
    check("second request does not insert again", inserts === 1, `inserts=${inserts}`);
  }

  console.log("\n=== Concurrent insert race ===");
  {
    const existing = makeRecord({ userId: "student-2", courseId: "cloud-security" });
    let insertedOnce = false;
    const store: CertificateStore = {
      findReal: async (userId, courseId) =>
        insertedOnce && userId === existing.userId && courseId === existing.courseId
          ? existing
          : null,
      insert: async () => {
        insertedOnce = true;
        throw new CertificateConflictError();
      },
    };
    const result = await issueCertificateWithStore(store, {
      userId: "student-2",
      courseId: "cloud-security",
      studentName: "Grace Hopper",
      courseTitle: "Cloud Security",
      issuedAt: existing.issuedAt,
      startedAt: existing.startedAt,
      completedAt: existing.completedAt,
      studySeconds: 0,
    });
    check("unique-constraint race returns the other request's certificate", !result.created && result.certificate.id === existing.id);
  }

  console.log("\n=== Public verification allow-list ===");
  {
    const record = makeRecord();
    const publicRecord = toPublicCertificate(record);
    const keys = Object.keys(publicRecord).sort();
    check(
      "public view exposes only allowed fields",
      JSON.stringify(keys) ===
        JSON.stringify([
          "certificateId",
          "completionDate",
          "courseTitle",
          "issueDate",
          "status",
          "studentName",
          "timeTaken",
        ]),
      keys.join(","),
    );
    const serialized = JSON.stringify(publicRecord);
    check("public view does not leak user id", !serialized.includes(record.userId));
    check("public view does not leak short code", !serialized.includes(record.shortCode));
    check("public view does not leak test flag", !serialized.includes("isTest"));

    const revoked = toPublicCertificate(makeRecord({ status: "revoked", revokedAt: "2026-12-04T11:00:00.000Z" }));
    check("revoked certificate is shown as revoked", revoked.status === "revoked");
    check("missing certificate returns not found", resolvePublicCertificate(null).found === false);
    check(
      "sample certificate id can never resolve as real",
      resolvePublicCertificate(sampleCertificateRecord("Admin"), SAMPLE_CERTIFICATE_ID).found === false,
    );
    check(
      "random valid-format id returns not found when absent",
      resolvePublicCertificate(null, randomCertificateId()).found === false,
    );
  }

  console.log("\n=== Time taken wording ===");
  {
    const wording = formatTimeTaken(
      "2026-12-01T00:00:00.000Z",
      "2026-12-04T04:00:00.000Z",
      5 * 3600,
    );
    check(
      "uses days, hours and real study time",
      wording === "Completed in 3 days, 4 hours (about 5 hours of study)",
      wording,
    );
    check(
      "falls back to minutes when under an hour",
      formatTimeTaken("2026-12-04T10:00:00.000Z", "2026-12-04T10:45:00.000Z") ===
        "Completed in 45 minutes",
      formatTimeTaken("2026-12-04T10:00:00.000Z", "2026-12-04T10:45:00.000Z"),
    );
    check("study time formatting is human readable", formatStudyTime(18_000) === "about 5 hours of study");
  }

  console.log("\n=== Verification rate limiting ===");
  {
    const buckets = new Map();
    let allowed = 0;
    for (let i = 0; i < 30; i += 1) {
      if (consumeRateLimit(buckets, "ip:1", 1_000, 30, 60_000)) allowed += 1;
    }
    check("30 requests per minute are allowed", allowed === 30);
    check("31st request is blocked", consumeRateLimit(buckets, "ip:1", 1_000, 30, 60_000) === false);
    check(
      "limit resets after the window",
      consumeRateLimit(buckets, "ip:1", 61_001, 30, 60_000) === true,
    );
  }

  console.log("\n=== Admin-only access and copy protection ===");
  {
    check("admin role is detected from role list", isAdminRole(["user", "admin"]));
    check("non-admin role is not admin", !isAdminRole(["user"]));
    const student = computeAcademyAccess(false);
    const admin = computeAcademyAccess(true);
    check(
      "non-admin keeps copy protection and locked gates",
      student.copyProtection && !student.allCoursesUnlocked && !student.assessmentGateBypassed,
    );
    check(
      "admin gets unlocked courses and copy protection off",
      !admin.copyProtection && admin.allCoursesUnlocked && admin.assessmentGateBypassed,
    );
    const sample = sampleCertificateRecord("Admin User");
    check("sample preview uses the admin name", sample.studentName === "Admin User");
    check("non-admin receives no sample preview", adminCertificatePreview(false, sample) === null);
    check(
      "admin receives the sample preview",
      adminCertificatePreview(true, sample)?.studentName === "Admin User",
    );
  }

  console.log("\n=== PDF generation speed, layout and contents ===");
  {
    const record = makeRecord();
    const pdfData = toCertificatePdfData(
      record,
      buildVerificationUrl("https://phishguard.example", record.id),
    );
    const started = performance.now();
    const result = await buildCertificatePdf(pdfData);
    const elapsed = performance.now() - started;
    check("PDF generates in under 3 seconds", elapsed < 3000, `${Math.round(elapsed)}ms`);
    check("PDF has real bytes", result.bytes.length > 5_000, `${result.bytes.length} bytes`);
    check("QR code has modules", result.qrModuleCount >= 21, `count=${result.qrModuleCount}`);

    const document = await PDFDocument.load(result.bytes);
    const page = document.getPage(0);
    const { width, height } = page.getSize();
    check("PDF is landscape", width > height, `${Math.round(width)}x${Math.round(height)}`);

    const raw = extractPdfText(result.bytes);
    check("PDF contains student name", raw.includes("Ada Lovelace"), "name not found in PDF");
    check("PDF contains course", raw.includes("Cybersecurity Foundations"), "course not found in PDF");
    check("PDF contains app name", raw.includes("PHISHGUARD"), "app name not found in PDF");
    check("PDF contains time taken", raw.includes("Completed in"), "time taken not found in PDF");
    check("PDF contains short code", raw.includes(record.shortCode), "short code not found in PDF");
    check(
      "PDF contains verification URL",
      raw.includes("/verify/"),
      "verification URL not found in PDF",
    );

    const sample = sampleCertificateRecord("Admin User");
    const samplePdf = await buildCertificatePdf(
      toCertificatePdfData(sample, buildVerificationUrl("https://phishguard.example", sample.id), {
        isSample: true,
      }),
    );
    const sampleRaw = extractPdfText(samplePdf.bytes);
    check("sample PDF is watermarked SAMPLE", sampleRaw.includes("SAMPLE"), "SAMPLE watermark missing");

    const testPdf = await buildCertificatePdf(
      toCertificatePdfData(makeRecord({ isTest: true }), "https://phishguard.example/verify/test"),
    );
    const testRaw = extractPdfText(testPdf.bytes);
    check("test PDF is watermarked TEST", testRaw.includes("TEST CERTIFICATE"), "TEST watermark missing");
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

await main();
