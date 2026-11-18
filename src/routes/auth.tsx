import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { Loader2, AlertTriangle, Mail, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable/index";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ThemeToggle } from "@/components/theme-toggle";
import logo from "@/assets/logo.png";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — PhishGuard Lite" },
      { name: "description", content: "Sign in to PhishGuard Lite with Google or a secure email magic link." },
      { property: "og:title", content: "Sign in — PhishGuard Lite" },
      { property: "og:description", content: "Passwordless sign-in with Google or a secure email link." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  ssr: false,
  component: AuthPage,
});

const LOVABLE_HOSTS = [
  "lovable.app",
  "lovableproject.com",
  "lovableproject-dev.com",
  "gpt-eng.com",
  "gptengineer.run",
];

function isLovableHosted() {
  const host = window.location.hostname;
  return LOVABLE_HOSTS.some((zone) => host === zone || host.endsWith(`.${zone}`));
}

function isLocalHost() {
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1";
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.2 17.6 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.2-.4-4.7H24v9h12.7c-.6 3-2.3 5.5-4.9 7.2l7.6 5.9c4.4-4.1 7.1-10.2 7.1-17.4z" />
      <path fill="#FBBC05" d="M10.4 28.7c-.5-1.5-.8-3.1-.8-4.7s.3-3.2.8-4.7l-7.8-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.8-6.1z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.8 2.3-8.3 2.3-6.4 0-11.7-3.7-13.6-9.1l-7.8 6.1C6.5 42.6 14.6 48 24 48z" />
    </svg>
  );
}

function AuthPage() {
  const [googleLoading, setGoogleLoading] = useState(false);
  const [emailLoading, setEmailLoading] = useState(false);
  const [localLoading, setLocalLoading] = useState(false);
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) window.location.replace("/dashboard");
    });
  }, []);

  async function signInWithGoogle() {
    setError(null);
    setGoogleLoading(true);
    try {
      // Lovable's broker only exists at /~oauth/initiate on Lovable-hosted
      // domains. Everywhere else (localhost, Cloudflare, custom domains)
      // go straight to Supabase so sign-in doesn't land on a 404.
      if (isLovableHosted()) {
        const result = await lovable.auth.signInWithOAuth("google", {
          redirect_uri: `${window.location.origin}/auth/callback`,
          extraParams: { prompt: "select_account" },
        });
        if (result.error) {
          setError("Could not sign in with Google. Please try again.");
          setGoogleLoading(false);
          return;
        }
        if (result.redirected) return;
        window.location.replace("/dashboard");
        return;
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          queryParams: { prompt: "select_account" },
        },
      });
      if (!error) return;

      const notConfigured =
        error.message.includes("provider is not enabled") ||
        error.message.includes("missing OAuth secret");
      setError(
        notConfigured
          ? "Google sign-in isn't configured for this environment yet. Use the email link instead."
          : "Could not sign in with Google. Please try again.",
      );
      setGoogleLoading(false);
    } catch {
      setError("Could not sign in with Google. Please try again.");
      setGoogleLoading(false);
    }
  }

  function emailErrorMessage(message: string) {
    const lower = message.toLowerCase();
    if (lower.includes("rate limit")) {
      return "Too many sign-in emails were sent. Wait a few minutes, then try again.";
    }
    if (lower.includes("not authorized")) {
      return "The Supabase email service can't send to this address yet. Configure SMTP in Supabase, or use Google sign-in.";
    }
    if (lower.includes("without a link") || lower.includes("no link")) {
      return "The Supabase email template is empty, so the message has no sign-in link. Use the local dev sign-in below, or fix the Magic Link template in Supabase.";
    }
    return message || "Could not send the sign-in link. Please try again.";
  }

  async function signInWithEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = email.trim();
    if (!address) return;

    setError(null);
    setSentTo(null);
    setEmailLoading(true);
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: address,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback`,
          shouldCreateUser: true,
        },
      });
      if (error) {
        setError(emailErrorMessage(error.message));
        return;
      }
      setSentTo(address);
    } catch {
      setError("Could not send the sign-in link. Please try again.");
    } finally {
      setEmailLoading(false);
    }
  }

  async function signInLocally() {
    const address = email.trim();
    if (!address) {
      setError("Enter your email first, then use local sign-in.");
      return;
    }

    setError(null);
    setSentTo(null);
    setLocalLoading(true);
    try {
      const response = await fetch("/api/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: address }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        token_hash?: string;
        type?: "magiclink" | "invite";
        error?: string;
      };
      if (!response.ok || !body.token_hash || !body.type) {
        throw new Error(body.error ?? "Local sign-in failed");
      }

      const { error } = await supabase.auth.verifyOtp({
        token_hash: body.token_hash,
        type: body.type,
      });
      if (error) throw error;

      window.location.replace("/dashboard");
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Local sign-in failed",
      );
    } finally {
      setLocalLoading(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4 py-10">
      <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="animate-blob absolute -left-24 -top-24 h-72 w-72 rounded-full bg-primary/25 blur-3xl" />
        <div className="animate-blob-slow absolute -right-24 top-1/3 h-72 w-72 rounded-full bg-chart-5/25 blur-3xl" />
      </div>

      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-sm rounded-2xl border bg-card/80 p-6 shadow-xl backdrop-blur sm:p-8">
        <div className="mb-6 flex flex-col items-center text-center">
          <img src={logo} alt="PhishGuard" width={48} height={48} className="h-12 w-12" />
          <h1 className="mt-3 text-xl font-bold text-cyber-gradient">PhishGuard Lite</h1>
          <p className="mt-1 text-sm text-muted-foreground">Welcome back — sign in to continue</p>
        </div>

        <form onSubmit={signInWithEmail} className="space-y-3">
          <label htmlFor="email" className="sr-only">
            Email address
          </label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (error) setError(null);
              if (sentTo) setSentTo(null);
            }}
            disabled={emailLoading}
            className="h-11"
            required
          />
          <Button
            type="submit"
            disabled={emailLoading || !email.trim()}
            className="h-11 w-full gap-2"
          >
            {emailLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Mail className="h-4 w-4" />
            )}
            {emailLoading ? "Sending link…" : "Email me a sign-in link"}
          </Button>
        </form>

        {isLocalHost() && (
          <button
            type="button"
            onClick={signInLocally}
            disabled={localLoading || !email.trim()}
            className="mt-3 w-full text-center text-xs font-medium text-primary underline underline-offset-4 disabled:opacity-50"
          >
            {localLoading
              ? "Signing you in…"
              : "Skip email — sign in locally (dev)"}
          </button>
        )}

        {sentTo && (
          <div className="mt-4 rounded-lg border border-primary/30 bg-primary/10 p-3 text-sm">
            <p className="font-medium text-foreground">Check your inbox</p>
            <p className="mt-1 text-muted-foreground">
              We sent a sign-in link to{" "}
              <span className="font-medium text-foreground">{sentTo}</span>. Click it to
              continue. Check spam if it doesn't arrive.
            </p>
          </div>
        )}

        {error && (
          <p className="mt-4 flex items-start gap-2 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
          </p>
        )}

        <div className="my-5 flex items-center gap-3">
          <span className="h-px flex-1 bg-border" />
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            or
          </span>
          <span className="h-px flex-1 bg-border" />
        </div>

        <Button
          onClick={signInWithGoogle}
          disabled={googleLoading}
          variant="outline"
          className="h-12 w-full gap-3 text-base font-medium"
        >
          {googleLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <GoogleMark />}
          {googleLoading ? "Opening Google…" : "Continue with Google"}
        </Button>

        <p className="mt-6 flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5" /> Passwordless sign-in — we never see your password.
        </p>
      </div>
    </div>
  );
}
