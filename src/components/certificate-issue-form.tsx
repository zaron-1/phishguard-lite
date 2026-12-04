import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Award, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { issueCourseCertificate } from "@/lib/certificates.functions";
import type { ClientCertificate } from "@/lib/certificates/core";

type CertificateIssueFormProps = {
  courseSlug: string;
  suggestedName: string | null;
  certificate?: ClientCertificate | null;
  onIssued?: (certificate: ClientCertificate) => void;
};

export function CertificateIssueForm({
  courseSlug,
  suggestedName,
  certificate,
  onIssued,
}: CertificateIssueFormProps) {
  const qc = useQueryClient();
  const issue = useServerFn(issueCourseCertificate);
  const [name, setName] = useState(suggestedName ?? "");
  const [issued, setIssued] = useState<ClientCertificate | null>(certificate ?? null);

  useEffect(() => {
    setName((current) => current || suggestedName || "");
  }, [suggestedName]);

  useEffect(() => {
    if (certificate) setIssued(certificate);
  }, [certificate]);

  const mutation = useMutation({
    mutationFn: () => issue({ data: { courseSlug, name: name.trim() } }),
    onSuccess: (nextCertificate) => {
      toast.success("Certificate issued.");
      setIssued(nextCertificate);
      qc.invalidateQueries({ queryKey: ["academy"] });
      qc.invalidateQueries({ queryKey: ["certificate"] });
      onIssued?.(nextCertificate);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (issued) {
    return (
      <Card className="border-emerald-500/30 bg-emerald-500/5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
            Certificate issued
          </CardTitle>
          <CardDescription>
            {issued.courseTitle} · {issued.shortCode}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild size="sm">
            <Link
              to="/academy/certificate/$certificateId"
              params={{ certificateId: issued.id }}
            >
              <Award className="mr-1.5 h-4 w-4" /> View certificate
            </Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="border-emerald-500/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Award className="h-5 w-5 text-emerald-400" />
          You finished this course
        </CardTitle>
        <CardDescription>
          Confirm the name to print on your certificate. It is issued once and cannot be renamed
          here.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor={`certificate-name-${courseSlug}`}>Name on certificate</Label>
          <Input
            id={`certificate-name-${courseSlug}`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
            placeholder="Your full name"
          />
        </div>
        <Button
          type="button"
          size="sm"
          onClick={() => mutation.mutate()}
          disabled={mutation.isPending || name.trim().length < 2}
        >
          {mutation.isPending ? (
            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          ) : (
            <Award className="mr-1.5 h-4 w-4" />
          )}
          Confirm name & issue certificate
        </Button>
      </CardContent>
    </Card>
  );
}
