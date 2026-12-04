import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Award, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CertificateCard } from "@/components/certificate-card";
import {
  getCertificateDashboard,
  getSampleCertificatePdf,
  issueTestCertificate,
} from "@/lib/certificates.functions";
import { buildVerificationUrl } from "@/lib/certificates/core";
import { downloadBase64File } from "@/lib/certificates/download";

export function AdminCertificatePreview() {
  const qc = useQueryClient();
  const fetchDashboard = useServerFn(getCertificateDashboard);
  const fetchSamplePdf = useServerFn(getSampleCertificatePdf);
  const issueTest = useServerFn(issueTestCertificate);
  const [origin, setOrigin] = useState("");
  const [selectedCourse, setSelectedCourse] = useState("");
  const [samplePending, setSamplePending] = useState(false);
  const [testCertificateId, setTestCertificateId] = useState<string | null>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const { data, isLoading } = useQuery({
    queryKey: ["certificate", "admin-preview"],
    queryFn: () => fetchDashboard(),
  });

  useEffect(() => {
    if (!selectedCourse && data?.courses[0]) setSelectedCourse(data.courses[0].slug);
  }, [data, selectedCourse]);

  const testMutation = useMutation({
    mutationFn: () => issueTest({ data: { courseSlug: selectedCourse } }),
    onSuccess: (certificate) => {
      setTestCertificateId(certificate.id);
      toast.success("Test certificate issued. It is marked as a test in the database and PDF.");
      qc.invalidateQueries({ queryKey: ["certificate"] });
      qc.invalidateQueries({ queryKey: ["admin-certificates"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (isLoading || !data?.isAdmin || !data.sample) return null;

  const sampleUrl = origin
    ? buildVerificationUrl(origin, data.sample.id)
    : `/verify/${data.sample.id}`;

  const downloadSample = async () => {
    setSamplePending(true);
    try {
      const pdf = await fetchSamplePdf();
      downloadBase64File(pdf.base64, "phishguard-sample-certificate.pdf");
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setSamplePending(false);
    }
  };

  return (
    <Card className="fintech-card overflow-hidden border-cyan-500/25">
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Award className="h-5 w-5 text-cyan-400" /> Certificate preview
            </CardTitle>
            <CardDescription>
              Admin-only sample using your profile name. It is watermarked SAMPLE, is not stored in
              the certificate table and cannot be verified as real.
            </CardDescription>
          </div>
          <Badge className="bg-cyan-400/15 text-cyan-200">Admin only</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <CertificateCard
          certificate={data.sample}
          verificationUrl={sampleUrl}
          isSample
          onDownload={downloadSample}
          downloadPending={samplePending}
          showActions
        />

        <div className="rounded-xl border border-dashed border-cyan-500/30 bg-cyan-500/5 p-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[220px] flex-1 space-y-1.5">
              <p className="text-sm font-medium">Issue a test certificate</p>
              <p className="text-xs text-muted-foreground">
                Tests the real issuance and PDF flow. The row is stored with{" "}
                <code className="text-[11px]">is_test = true</code> and the PDF is watermarked TEST.
              </p>
              <Select value={selectedCourse} onValueChange={setSelectedCourse}>
                <SelectTrigger className="w-full" aria-label="Course for test certificate">
                  <SelectValue placeholder="Choose a course" />
                </SelectTrigger>
                <SelectContent>
                  {data.courses.map((course) => (
                    <SelectItem key={course.slug} value={course.slug}>
                      {course.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              onClick={() => testMutation.mutate()}
              disabled={!selectedCourse || testMutation.isPending}
              className="bg-cyan-500 text-slate-950 hover:bg-cyan-400"
            >
              {testMutation.isPending ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Download className="mr-1.5 h-4 w-4" />
              )}
              Issue test certificate
            </Button>
          </div>
          {testCertificateId && (
            <Button asChild size="sm" variant="outline" className="mt-3">
              <Link
                to="/academy/certificate/$certificateId"
                params={{ certificateId: testCertificateId }}
              >
                <Award className="mr-1.5 h-4 w-4" /> View issued test certificate
              </Link>
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
