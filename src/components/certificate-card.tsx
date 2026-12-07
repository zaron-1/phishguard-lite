import type { ReactNode } from "react";
import { Award, Copy, Download, ExternalLink, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { QrCode } from "@/components/qr-code";
import {
  formatCertificateDate,
  formatTimeTaken,
  type ClientCertificate,
  type PublicCertificate,
} from "@/lib/certificates/core";
import { copyText } from "@/lib/certificates/download";

type CertificateCardProps = {
  certificate: PublicCertificate | ClientCertificate;
  verificationUrl: string;
  isSample?: boolean;
  showShortCode?: boolean;
  showActions?: boolean;
  onDownload?: () => void;
  downloadPending?: boolean;
  extraActions?: ReactNode;
  className?: string;
};

export function CertificateCard({
  certificate,
  verificationUrl,
  isSample = false,
  showShortCode = true,
  showActions = true,
  onDownload,
  downloadPending = false,
  extraActions,
  className = "",
}: CertificateCardProps) {
  const isPublic = "certificateId" in certificate;
  const certificateId = isPublic ? certificate.certificateId : certificate.id;
  const shortCode = isPublic ? null : certificate.shortCode;
  const completionDate = isPublic
    ? certificate.completionDate
    : formatCertificateDate(certificate.completedAt);
  const issueDate = isPublic ? certificate.issueDate : formatCertificateDate(certificate.issuedAt);
  const timeTaken = isPublic
    ? certificate.timeTaken
    : formatTimeTaken(certificate.startedAt, certificate.completedAt, certificate.studySeconds);
  const status = certificate.status;
  const isTest = !isPublic && certificate.isTest;
  const revoked = status === "revoked";
  const watermark = isSample
    ? "SAMPLE — NOT VALID"
    : revoked
      ? "REVOKED"
      : isTest
        ? "TEST CERTIFICATE"
        : null;

  const handleCopy = async () => {
    const copied = await copyText(verificationUrl);
    if (copied) toast.success("Verification link copied.");
    else toast.error("Could not copy the link. You can select it manually.");
  };

  return (
    <div className={`min-w-0 max-w-full space-y-3 ${className}`}>
      <div className="relative min-w-0 rounded-2xl border border-emerald-400/30 bg-[#06101f] p-5 text-slate-100 shadow-2xl shadow-emerald-950/30 sm:p-7">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-40"
          style={{
            backgroundImage:
              "linear-gradient(rgba(45,212,191,0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(45,212,191,0.06) 1px, transparent 1px)",
            backgroundSize: "32px 32px",
          }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-400 via-cyan-400 to-emerald-400"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 w-1.5 bg-gradient-to-b from-emerald-400 via-cyan-400 to-emerald-400"
        />

        {watermark && (
          <div
            aria-hidden
            className={`pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden text-center text-5xl font-black tracking-[0.28em] sm:text-6xl ${
              revoked ? "text-rose-400/15" : "text-cyan-300/10"
            } -rotate-12`}
          >
            {watermark}
          </div>
        )}

        <div className="relative">
          <div className="absolute right-0 top-0 z-10 flex max-w-[60%] min-w-0 flex-wrap justify-end gap-2">
            {isSample && <Badge className="bg-cyan-400/15 text-cyan-200">Sample</Badge>}
            {isTest && <Badge className="bg-cyan-400/15 text-cyan-200">Test</Badge>}
            <Badge
              variant={revoked ? "destructive" : "default"}
              className={revoked ? "" : "bg-emerald-500 text-slate-950"}
            >
              {revoked ? "Revoked" : "Valid certificate"}
            </Badge>
          </div>

          <div className="mx-auto flex w-full flex-col items-center text-center">
            <div className="flex items-center justify-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
              <span className="text-lg font-black tracking-tight">PHISHGUARD</span>
            </div>
            <p className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.28em] text-emerald-400">
              Cyber Academy
            </p>
          </div>

          <div className="mt-8 text-center sm:mt-10">
            <p className="inline-flex items-center gap-2 rounded-full border border-cyan-400/20 bg-cyan-400/5 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.24em] text-cyan-300">
              <Award className="h-3.5 w-3.5" /> Certificate of completion
            </p>
            <p className="mt-6 text-xs uppercase tracking-[0.2em] text-slate-400">
              This certifies that
            </p>
            <h2 className="mt-2 break-words [overflow-wrap:anywhere] text-2xl font-black tracking-tight text-white sm:text-4xl">
              {certificate.studentName}
            </h2>
            <p className="mt-4 text-xs text-slate-400">has successfully completed</p>
            <h3 className="mt-1 break-words [overflow-wrap:anywhere] text-xl font-bold text-emerald-300 sm:text-2xl">
              {certificate.courseTitle}
            </h3>
            <p className="mt-3 text-xs text-slate-400 sm:text-sm">{timeTaken}</p>
          </div>

          <div className="mt-8 grid gap-5 border-t border-white/10 pt-5 sm:grid-cols-[1fr_auto] sm:items-end">
            <div className="grid gap-4 text-xs sm:grid-cols-2">
              <div>
                <p className="text-[9px] font-bold uppercase tracking-[0.22em] text-slate-500">
                  Issued
                </p>
                <p className="mt-1 text-sm font-medium text-slate-200">{issueDate}</p>
              </div>
              <div>
                <p className="text-[9px] font-bold uppercase tracking-[0.22em] text-slate-500">
                  Completion date
                </p>
                <p className="mt-1 text-sm font-medium text-slate-200">{completionDate}</p>
              </div>
              <div className="sm:col-span-2">
                <p className="text-[9px] font-bold uppercase tracking-[0.22em] text-slate-500">
                  Certificate ID
                </p>
                <p className="mt-1 break-all [overflow-wrap:anywhere] font-mono text-[10px] leading-relaxed text-cyan-300">
                  {certificateId}
                </p>
              </div>
              {showShortCode && shortCode && (
                <div>
                  <p className="text-[9px] font-bold uppercase tracking-[0.22em] text-slate-500">
                    Short code
                  </p>
                  <p className="mt-1 break-all [overflow-wrap:anywhere] font-mono text-sm tracking-wider text-slate-100">
                    {shortCode}
                  </p>
                </div>
              )}
            </div>
            <div className="flex flex-col items-start gap-2 sm:items-end">
              <div className="rounded-lg bg-white p-1.5">
                <QrCode value={verificationUrl} size={112} />
              </div>
              <a
                href={verificationUrl}
                className="inline-flex max-w-full min-w-0 items-center gap-1 break-all [overflow-wrap:anywhere] text-[9px] text-slate-400 hover:text-cyan-300"
              >
                <ExternalLink className="h-3 w-3 shrink-0" />
                {verificationUrl}
              </a>
            </div>
          </div>
        </div>
      </div>

      {showActions && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
            <Copy className="mr-1.5 h-4 w-4" /> Copy link
          </Button>
          {onDownload && (
            <Button
              type="button"
              size="sm"
              onClick={onDownload}
              disabled={downloadPending}
              className="bg-emerald-500 text-slate-950 hover:bg-emerald-400"
            >
              <Download className="mr-1.5 h-4 w-4" />
              {downloadPending ? "Generating…" : "Download PDF"}
            </Button>
          )}
          {extraActions}
        </div>
      )}
    </div>
  );
}
