import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import qrcode from "qrcode-generator";
import type { CertificatePdfData } from "./core.ts";

const PAGE_WIDTH = 841.89;
const PAGE_HEIGHT = 595.28;

const COLORS = {
  background: rgb(0.027, 0.055, 0.11),
  panel: rgb(0.043, 0.086, 0.153),
  panelSoft: rgb(0.06, 0.12, 0.2),
  accent: rgb(0.2, 0.9, 0.65),
  cyan: rgb(0.3, 0.76, 1),
  white: rgb(0.95, 0.97, 1),
  muted: rgb(0.61, 0.7, 0.8),
  line: rgb(0.16, 0.29, 0.4),
  watermark: rgb(0.3, 0.76, 1),
};

const PAGE_MARGIN = 42;

/** Standard PDF fonts use WinAnsi; keep unsupported glyphs from breaking generation. */
function pdfSafeText(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
}

type PdfFont = Awaited<ReturnType<PDFDocument["embedFont"]>>;

function wrapLines(
  text: string,
  font: PdfFont,
  size: number,
  maxWidth: number,
): string[] {
  const words = pdfSafeText(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= maxWidth) {
      line = next;
    } else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [""];
}

function drawCenteredLines(
  page: ReturnType<PDFDocument["addPage"]>,
  lines: string[],
  font: PdfFont,
  size: number,
  centerX: number,
  startY: number,
  lineHeight: number,
  color = COLORS.white,
): number {
  let y = startY;
  for (const line of lines) {
    const width = font.widthOfTextAtSize(line, size);
    page.drawText(line, { x: centerX - width / 2, y, size, font, color });
    y -= lineHeight;
  }
  return y;
}

function drawQrCode(
  page: ReturnType<PDFDocument["addPage"]>,
  value: string,
  x: number,
  y: number,
  size: number,
): number {
  const qr = qrcode(0, "M");
  qr.addData(value);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 4;
  const total = count + quiet * 2;
  const module = size / total;

  page.drawRectangle({
    x,
    y,
    width: size,
    height: size,
    color: rgb(1, 1, 1),
  });

  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (!qr.isDark(row, col)) continue;
      page.drawRectangle({
        x: x + (col + quiet) * module,
        y: y + size - (row + quiet + 1) * module,
        width: module + 0.15,
        height: module + 0.15,
        color: rgb(0, 0, 0),
      });
    }
  }
  return count;
}

export type CertificatePdfResult = {
  bytes: Uint8Array;
  qrModuleCount: number;
};

/**
 * Fast, Worker-compatible certificate PDF. No browser, no headless Chrome and
 * no network calls. Typical generation is well under the 3 second target.
 */
export async function buildCertificatePdf(data: CertificatePdfData): Promise<CertificatePdfResult> {
  const document = await PDFDocument.create();
  document.setTitle(`PhishGuard Certificate — ${pdfSafeText(data.courseTitle)}`);
  document.setAuthor("PhishGuard");
  document.setSubject("Certificate of completion");
  document.setCreator("PhishGuard Cyber Academy");

  const page = document.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  const sans = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const mono = await document.embedFont(StandardFonts.Courier);

  // Deep cyber background with a subtle grid and neon frame.
  page.drawRectangle({ x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT, color: COLORS.background });
  for (let x = PAGE_MARGIN; x < PAGE_WIDTH; x += 36) {
    page.drawLine({
      start: { x, y: PAGE_MARGIN },
      end: { x, y: PAGE_HEIGHT - PAGE_MARGIN },
      thickness: 0.35,
      color: COLORS.panelSoft,
      opacity: 0.35,
    });
  }
  for (let y = PAGE_MARGIN; y < PAGE_HEIGHT; y += 36) {
    page.drawLine({
      start: { x: PAGE_MARGIN, y },
      end: { x: PAGE_WIDTH - PAGE_MARGIN, y },
      thickness: 0.35,
      color: COLORS.panelSoft,
      opacity: 0.35,
    });
  }
  page.drawRectangle({
    x: 24,
    y: 24,
    width: PAGE_WIDTH - 48,
    height: PAGE_HEIGHT - 48,
    borderColor: COLORS.line,
    borderWidth: 1,
  });
  page.drawRectangle({
    x: 32,
    y: 32,
    width: PAGE_WIDTH - 64,
    height: PAGE_HEIGHT - 64,
    borderColor: COLORS.accent,
    borderWidth: 0.6,
    opacity: 0.5,
  });
  page.drawRectangle({ x: 0, y: 0, width: 9, height: PAGE_HEIGHT, color: COLORS.accent });
  page.drawRectangle({ x: 9, y: 0, width: 2, height: PAGE_HEIGHT, color: COLORS.cyan, opacity: 0.7 });

  // Wordmark — centered like the web certificate card. Badges sit top-right
  // and never influence title alignment.
  const title = "PHISHGUARD";
  const subtitle = "Cyber Academy";
  const label = "CERTIFICATE OF COMPLETION";
  page.drawText(title, {
    x: PAGE_WIDTH / 2 - bold.widthOfTextAtSize(title, 20) / 2,
    y: PAGE_HEIGHT - 74,
    size: 20,
    font: bold,
    color: COLORS.white,
  });
  page.drawText(subtitle, {
    x: PAGE_WIDTH / 2 - sans.widthOfTextAtSize(subtitle, 8) / 2,
    y: PAGE_HEIGHT - 90,
    size: 8,
    font: sans,
    color: COLORS.accent,
  });
  page.drawText(label, {
    x: PAGE_WIDTH / 2 - bold.widthOfTextAtSize(label, 10) / 2,
    y: PAGE_HEIGHT - 125,
    size: 10,
    font: bold,
    color: COLORS.cyan,
  });

  const centerX = PAGE_WIDTH / 2;
  page.drawText("This certifies that", {
    x: centerX - sans.widthOfTextAtSize("This certifies that", 12) / 2,
    y: 390,
    size: 12,
    font: sans,
    color: COLORS.muted,
  });

  const nameLines = wrapLines(data.studentName, bold, 34, 650);
  let nameY = 348;
  for (const line of nameLines) {
    const width = bold.widthOfTextAtSize(line, 34);
    page.drawText(line, {
      x: centerX - width / 2,
      y: nameY,
      size: 34,
      font: bold,
      color: COLORS.white,
    });
    nameY -= 40;
  }

  page.drawText("has successfully completed", {
    x: centerX - sans.widthOfTextAtSize("has successfully completed", 12) / 2,
    y: nameY + 5,
    size: 12,
    font: sans,
    color: COLORS.muted,
  });

  const courseLines = wrapLines(data.courseTitle, bold, 21, 620);
  let courseY = nameY - 28;
  for (const line of courseLines) {
    const width = bold.widthOfTextAtSize(line, 21);
    page.drawText(line, {
      x: centerX - width / 2,
      y: courseY,
      size: 21,
      font: bold,
      color: COLORS.accent,
    });
    courseY -= 26;
  }

  const timeLine = wrapLines(data.timeTaken, sans, 11, 620);
  let timeY = courseY - 8;
  for (const line of timeLine) {
    const width = sans.widthOfTextAtSize(line, 11);
    page.drawText(line, {
      x: centerX - width / 2,
      y: timeY,
      size: 11,
      font: sans,
      color: COLORS.muted,
    });
    timeY -= 15;
  }

  // Details strip.
  page.drawLine({
    start: { x: PAGE_MARGIN + 10, y: 126 },
    end: { x: PAGE_WIDTH - PAGE_MARGIN - 10, y: 126 },
    thickness: 0.8,
    color: COLORS.line,
  });
  page.drawText("ISSUED", {
    x: PAGE_MARGIN + 10,
    y: 106,
    size: 7,
    font: bold,
    color: COLORS.muted,
  });
  page.drawText(pdfSafeText(data.issueDate), {
    x: PAGE_MARGIN + 10,
    y: 90,
    size: 10,
    font: sans,
    color: COLORS.white,
  });
  page.drawText("CERTIFICATE ID", {
    x: PAGE_MARGIN + 10,
    y: 70,
    size: 7,
    font: bold,
    color: COLORS.muted,
  });
  page.drawText(pdfSafeText(data.certificateId), {
    x: PAGE_MARGIN + 10,
    y: 56,
    size: 7,
    font: mono,
    color: COLORS.cyan,
  });
  page.drawText("SHORT CODE", {
    x: PAGE_MARGIN + 10,
    y: 39,
    size: 7,
    font: bold,
    color: COLORS.muted,
  });
  page.drawText(pdfSafeText(data.shortCode), {
    x: PAGE_MARGIN + 10,
    y: 25,
    size: 8,
    font: mono,
    color: COLORS.white,
  });

  // QR + public verification link.
  const qrSize = 108;
  const qrX = PAGE_WIDTH - PAGE_MARGIN - 10 - qrSize;
  const qrY = 48;
  const qrModuleCount = drawQrCode(page, data.verificationUrl, qrX, qrY, qrSize);
  const linkLines = wrapLines(data.verificationUrl, mono, 6.5, 210);
  let linkY = qrY - 12;
  linkLines.slice(0, 3).forEach((line) => {
    page.drawText(line, {
      x: qrX + qrSize - mono.widthOfTextAtSize(line, 6.5),
      y: linkY,
      size: 6.5,
      font: mono,
      color: COLORS.muted,
    });
    linkY -= 8;
  });

  // Watermarks. These also make sample and test PDFs unmistakable.
  const watermark = data.isSample
    ? "SAMPLE — NOT VALID"
    : data.revoked
      ? "REVOKED"
      : data.isTest
        ? "TEST CERTIFICATE"
        : null;
  if (watermark) {
    const safeWatermark = pdfSafeText(watermark);
    const size = data.isSample ? 46 : 58;
    const width = bold.widthOfTextAtSize(safeWatermark, size);
    page.drawText(safeWatermark, {
      x: centerX - width / 2,
      y: 236,
      size,
      font: bold,
      color: data.revoked ? rgb(0.95, 0.35, 0.4) : COLORS.watermark,
      opacity: 0.18,
      rotate: degrees(18),
    });
  }

  if (data.isSample) {
    page.drawRectangle({
      x: PAGE_WIDTH - 190,
      y: PAGE_HEIGHT - 78,
      width: 132,
      height: 24,
      color: COLORS.cyan,
      opacity: 0.18,
    });
    page.drawText("SAMPLE PREVIEW", {
      x: PAGE_WIDTH - 176,
      y: PAGE_HEIGHT - 71,
      size: 9,
      font: bold,
      color: COLORS.cyan,
    });
  } else if (data.isTest) {
    page.drawText("TEST CERTIFICATE", {
      x: PAGE_WIDTH - 190,
      y: PAGE_HEIGHT - 74,
      size: 9,
      font: bold,
      color: COLORS.cyan,
    });
  }

  const bytes = await document.save({ useObjectStreams: false });
  return { bytes, qrModuleCount };
}
