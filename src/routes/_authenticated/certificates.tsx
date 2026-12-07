import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { Award, Loader2, School } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CertificateCard } from "@/components/certificate-card";
import { AdminCertificatePreview } from "@/components/admin-certificate-preview";
import { listMyCertificatesFn, getCertificatePdf } from "@/lib/certificates.functions";
import { buildVerificationUrl, type ClientCertificate } from "@/lib/certificates/core";
import { certificateFilename, downloadBase64File } from "@/lib/certificates/download";

export const Route = createFileRoute("/_authenticated/certificates")({
  head: () => ({
    meta: [
      { title: "Certificates — PhishGuard" },
      {
        name: "description",
        content: "View your earned PhishGuard certificates and download PDF copies.",
      },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: CertificatesPage,
});

function CertificatesPage() {
  const fetchCertificates = useServerFn(listMyCertificatesFn);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const { data, isLoading } = useQuery({
    queryKey: ["certificate", "mine"],
    queryFn: () => fetchCertificates(),
  });

  const earnedCertificates = (data ?? []).filter((certificate) => !certificate.isTest);

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <div className="space-y-2">
        <h1 className="flex min-w-0 flex-wrap items-center gap-2 text-2xl font-bold tracking-tight md:text-3xl">
          <Award className="h-6 w-6 shrink-0 text-emerald-400" /> Certificates
        </h1>
        <p className="text-sm text-muted-foreground">
          Earned certificates from the PhishGuard Cyber Academy. Copy the public verification link
          or download a PDF. Sample and test previews are separate from this list.
        </p>
      </div>

      {isLoading ? (
        <div className="flex items-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading certificates…
        </div>
      ) : earnedCertificates.length === 0 ? (
        <Card className="fintech-card p-8 text-center">
          <CardContent className="space-y-4 pt-2">
            <Award className="mx-auto h-8 w-8 text-emerald-400" />
            <div className="space-y-1">
              <p className="font-semibold">No certificates yet</p>
              <p className="text-sm text-muted-foreground">
                Finish every lesson and pass every module in a Cyber Academy course to earn one.
              </p>
            </div>
            <Button asChild className="bg-emerald-500 text-slate-950 hover:bg-emerald-400">
              <Link to="/academy">
                <School className="mr-1.5 h-4 w-4" /> Go to Cyber Academy
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-6">
          {earnedCertificates.map((certificate) => (
            <MyCertificate key={certificate.id} certificate={certificate} origin={origin} />
          ))}
        </div>
      )}

      {/* Admin-only server-side gate; renders nothing for non-admins. */}
      <AdminCertificatePreview />
    </div>
  );
}

function MyCertificate({
  certificate,
  origin,
}: {
  certificate: ClientCertificate;
  origin: string;
}) {
  const fetchPdf = useServerFn(getCertificatePdf);
  const [downloading, setDownloading] = useState(false);

  const verificationUrl = origin
    ? buildVerificationUrl(origin, certificate.id)
    : `/verify/${certificate.id}`;

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const pdf = await fetchPdf({ data: { certificateId: certificate.id } });
      downloadBase64File(pdf.base64, certificateFilename(certificate.courseTitle));
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <CertificateCard
      certificate={certificate}
      verificationUrl={verificationUrl}
      onDownload={certificate.status === "valid" ? handleDownload : undefined}
      downloadPending={downloading}
    />
  );
}
