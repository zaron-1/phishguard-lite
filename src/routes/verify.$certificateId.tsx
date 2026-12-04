import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { ArrowLeft, Loader2, Search, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CertificateCard } from "@/components/certificate-card";
import {
  verifyCertificate,
  verifyCertificateByCode,
} from "@/lib/certificates.functions";
import { buildVerificationPath, buildVerificationUrl } from "@/lib/certificates/core";

export const Route = createFileRoute("/verify/$certificateId")({
  head: () => ({
    meta: [
      { title: "Verify a PhishGuard certificate" },
      {
        name: "description",
        content: "Verify a PhishGuard Cyber Academy certificate of completion.",
      },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: VerifyCertificatePage,
});

function VerifyCertificatePage() {
  const { certificateId } = Route.useParams();
  const navigate = useNavigate();
  const verify = useServerFn(verifyCertificate);
  const verifyByCode = useServerFn(verifyCertificateByCode);
  const [code, setCode] = useState("");
  const [origin, setOrigin] = useState("");
  const [codeNotFound, setCodeNotFound] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const { data, isLoading, error } = useQuery({
    queryKey: ["public-certificate", certificateId],
    queryFn: () => verify({ data: { certificateId } }),
  });

  const codeLookup = useMutation({
    mutationFn: () => verifyByCode({ data: { shortCode: code.trim() } }),
    onSuccess: (result) => {
      setCodeNotFound(false);
      if (result.found) {
        navigate({
          to: "/verify/$certificateId",
          params: { certificateId: result.certificate.certificateId },
        });
      } else {
        setCodeNotFound(true);
      }
    },
    onError: (lookupError: Error) => toast.error(lookupError.message),
  });

  const verificationUrl = origin
    ? buildVerificationUrl(origin, certificateId)
    : buildVerificationPath(certificateId);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> PhishGuard
        </Link>
        <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
          <ShieldCheck className="h-4 w-4" /> Public certificate verification
        </span>
      </div>

      <header className="space-y-2 text-center">
        <h1 className="text-2xl font-bold sm:text-3xl">Verify a certificate</h1>
        <p className="text-sm text-muted-foreground">
          This page shows only the student name, course, completion date, time taken, issue date,
          certificate ID and whether the certificate is valid or revoked.
        </p>
      </header>

      <form
        className="mx-auto flex w-full max-w-xl flex-col gap-2 rounded-xl border bg-card p-4 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          codeLookup.mutate();
        }}
      >
        <div className="flex-1 space-y-1.5">
          <Label htmlFor="short-code">Verify with a short code</Label>
          <Input
            id="short-code"
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
              setCodeNotFound(false);
            }}
            placeholder="PG-XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <Button type="submit" disabled={codeLookup.isPending || code.trim().length < 4}>
          {codeLookup.isPending ? (
            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          ) : (
            <Search className="mr-1.5 h-4 w-4" />
          )}
          Verify code
        </Button>
      </form>
      {codeNotFound && (
        <p className="text-center text-sm text-destructive">
          That short code does not match a certificate.
        </p>
      )}

      {isLoading && (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Checking certificate…
        </div>
      )}

      {error && (
        <p className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-center text-sm text-destructive">
          {(error as Error).message}
        </p>
      )}

      {!isLoading && !error && data && !data.found && (
        <div className="rounded-xl border p-8 text-center">
          <p className="text-sm text-muted-foreground">
            No certificate matches this ID. Check the link or try the short code.
          </p>
        </div>
      )}

      {data?.found && (
        <CertificateCard
          certificate={data.certificate}
          verificationUrl={verificationUrl}
          showShortCode={false}
          extraActions={
            <Button asChild variant="ghost" size="sm">
              <Link to="/">PhishGuard home</Link>
            </Button>
          }
        />
      )}
    </div>
  );
}
