import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { ArrowLeft, Award, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CertificateCard } from "@/components/certificate-card";
import { getMyCertificateFn, getCertificatePdf } from "@/lib/certificates.functions";
import { buildVerificationUrl } from "@/lib/certificates/core";
import { downloadBase64File } from "@/lib/certificates/download";

export const Route = createFileRoute("/_authenticated/academy/certificate/$certificateId")({
  head: () => ({
    meta: [
      { title: "Certificate - PhishGuard Cyber Academy" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: CertificatePage,
});

function CertificatePage() {
  const { certificateId } = Route.useParams();
  const fetchCertificate = useServerFn(getMyCertificateFn);
  const fetchPdf = useServerFn(getCertificatePdf);
  const [downloading, setDownloading] = useState(false);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const { data, isLoading } = useQuery({
    queryKey: ["certificate", certificateId],
    queryFn: () => fetchCertificate({ data: { certificateId } }),
  });

  const verificationUrl = origin
    ? buildVerificationUrl(origin, certificateId)
    : `/verify/${certificateId}`;

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const pdf = await fetchPdf({ data: { certificateId } });
      downloadBase64File(pdf.base64, pdf.filename);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to="/academy">
            <ArrowLeft className="mr-1.5 h-4 w-4" /> Cyber Academy
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link to="/verify/$certificateId" params={{ certificateId }}>
            <Award className="mr-1.5 h-4 w-4" /> Public verification
          </Link>
        </Button>
      </div>

      {isLoading && (
        <div className="flex items-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading your certificate…
        </div>
      )}

      {!isLoading && !data && (
        <div className="rounded-xl border p-8 text-center">
          <p className="text-sm text-muted-foreground">
            This certificate was not found or does not belong to your account.
          </p>
        </div>
      )}

      {data && (
        <>
          <div>
            <h1 className="text-2xl font-bold">Your certificate</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Share the verification link or download the PDF. The public page shows only your
              name, course, dates, time taken and certificate ID.
            </p>
          </div>
          <CertificateCard
            certificate={data}
            verificationUrl={verificationUrl}
            onDownload={data.status === "valid" ? handleDownload : undefined}
            downloadPending={downloading}
            extraActions={
              <Button asChild variant="ghost" size="sm">
                <Link
                  to="/academy/course/$courseSlug"
                  params={{ courseSlug: data.courseId }}
                >
                  Back to course
                </Link>
              </Button>
            }
          />
        </>
      )}
    </div>
  );
}
