import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Eye, EyeOff, Loader2, Lock, Mail, ShieldCheck, User } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ThemeToggle } from "@/components/theme-toggle";
import logo from "@/assets/logo.png";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in — PhishGuard" },
      { name: "description", content: "Sign in or create a PhishGuard account with Google, a magic link, or email and password." },
      { property: "og:title", content: "Sign in — PhishGuard" },
      { property: "og:description", content: "Continue with Google, receive a magic link, or use email and password." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  ssr: false,
  component: AuthPage,
});

type AuthMode = "sign-in" | "sign-up";
type ResendType = "signup" | "magiclink";
type PendingResend = { email: string; type: ResendType };
const PASSWORD_MIN_LENGTH = 8;
const RESEND_COOLDOWN_SECONDS = 60;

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

type PasswordInputProps = {
  id: string;
  value: string;
  onChange: (value: string) => void;
  visible: boolean;
  onToggleVisible: () => void;
  autoComplete: string;
  placeholder: string;
  disabled?: boolean;
  required?: boolean;
  minLength?: number;
};

function PasswordInput({
  id,
  value,
  onChange,
  visible,
  onToggleVisible,
  autoComplete,
  placeholder,
  disabled = false,
  required = false,
  minLength,
}: PasswordInputProps) {
  return (
    <div className="relative">
      <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        id={id}
        type={visible ? "text" : "password"}
        autoComplete={autoComplete}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="h-11 pl-9 pr-11"
        required={required}
        minLength={minLength}
      />
      <button
        type="button"
        onClick={onToggleVisible}
        disabled={disabled}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
      >
        {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function emailErrorMessage(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("rate limit")) return "Too many emails were sent. Wait a few minutes, then try again.";
  if (lower.includes("not authorized")) return "The email service can't send to this address. Check SMTP or use Google sign-in.";
  if (lower.includes("without a link") || lower.includes("no link")) return "The magic-link email template has no link. Fix the email template in Supabase.";
  return message || "Could not send the sign-in link. Please try again.";
}

function AuthPage() {
  const [mode, setMode] = useState<AuthMode>("sign-in");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showSignInPassword, setShowSignInPassword] = useState(false);
  const [showSignUpPassword, setShowSignUpPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [emailLoading, setEmailLoading] = useState(false);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [magicLinkLoading, setMagicLinkLoading] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [pendingResend, setPendingResend] = useState<PendingResend | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resending, setResending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) window.location.replace("/dashboard");
    });
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timeout = window.setTimeout(() => {
      setResendCooldown((current) => Math.max(0, current - 1));
    }, 1000);
    return () => window.clearTimeout(timeout);
  }, [resendCooldown]);

  const clearFeedback = () => {
    setError(null);
    setNotice(null);
    setSentTo(null);
    setPendingResend(null);
    setResendCooldown(0);
  };

  const startResendCooldown = () => {
    setResendCooldown(RESEND_COOLDOWN_SECONDS);
  };

  async function signInWithGoogle() {
    clearFeedback();
    setGoogleLoading(true);
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) {
        const notConfigured =
          error.message.includes("provider is not enabled") || error.message.includes("missing OAuth secret");
        setError(
          notConfigured
            ? "Google sign-in isn't configured for this environment yet. Use magic link or email + password."
            : "Could not sign in with Google. Please try again.",
        );
        setGoogleLoading(false);
      }
    } catch {
      setError("Could not sign in with Google. Please try again.");
      setGoogleLoading(false);
    }
  }

  async function signInWithPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = normalizeEmail(email);
    if (!address || !password) return;

    clearFeedback();
    setPasswordLoading(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({ email: address, password });
      if (error) {
        setError(error.message || "Could not sign in. Check your email and password.");
        return;
      }
      window.location.replace("/dashboard");
    } catch {
      setError("Could not sign in. Check your email and password.");
    } finally {
      setPasswordLoading(false);
    }
  }

  async function sendMagicLink() {
    const address = normalizeEmail(email);
    if (!address) return;
    if (!isEmail(address)) {
      setError("Enter a valid email address.");
      return;
    }

    clearFeedback();
    setMagicLinkLoading(true);
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: address,
        options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
      });
      if (error) {
        setError(emailErrorMessage(error.message));
        return;
      }
      setSentTo(address);
      setPendingResend({ email: address, type: "magiclink" });
      startResendCooldown();
    } catch {
      setError("Could not send the sign-in link. Please try again.");
    } finally {
      setMagicLinkLoading(false);
    }
  }

  async function resendEmail() {
    if (!pendingResend || resendCooldown > 0 || resending) return;
    const { email, type } = pendingResend;
    const emailRedirectTo = `${window.location.origin}/auth/callback`;

    setResending(true);
    setError(null);
    try {
      if (type === "signup") {
        const { error } = await supabase.auth.resend({
          type: "signup",
          email,
          options: { emailRedirectTo },
        });
        if (error) throw error;
        setNotice("Confirmation email sent again. Check your inbox.");
      } else {
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { emailRedirectTo },
        });
        if (error) throw error;
        setNotice("Magic link sent again. Check your inbox.");
      }
      setSentTo(email);
      startResendCooldown();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not resend email. Please try again.");
    } finally {
      setResending(false);
    }
  }

  async function signUpWithEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = fullName.trim().replace(/\s+/g, " ");
    const address = normalizeEmail(email);
    if (!name || !address || !password || !confirmPassword) return;
    if (!isEmail(address)) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < PASSWORD_MIN_LENGTH) {
      setError(`Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }

    clearFeedback();
    setEmailLoading(true);
    try {
      const { data, error } = await supabase.auth.signUp({
        email: address,
        password,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback`,
          data: {
            full_name: name,
            name,
            display_name: name,
          },
        },
      });
      if (error) {
        setError(error.message || "Could not create your account. Please try again.");
        return;
      }
      if (data.session) {
        window.location.replace("/dashboard");
        return;
      }
      setNotice("Account created. Check your email to confirm, then sign in. Check Spam/Promotions if you don't see it.");
      setSentTo(address);
      setPendingResend({ email: address, type: "signup" });
      startResendCooldown();
      setPassword("");
      setConfirmPassword("");
    } catch {
      setError("Could not create your account. Please try again.");
    } finally {
      setEmailLoading(false);
    }
  }

  const heading = mode === "sign-in" ? "Welcome back" : "Create your account";
  const subheading =
    mode === "sign-in"
      ? "Continue with Google, a magic link, or email + password."
      : "Full name, email, and password. We'll pass your name to your profile.";
  const busy = googleLoading || passwordLoading || magicLinkLoading || emailLoading || resending;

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
        <div className="mb-5 flex flex-col items-center text-center">
          <img src={logo} alt="PhishGuard" width={48} height={48} className="h-12 w-12" />
          <h1 className="mt-3 text-xl font-bold text-cyber-gradient">{heading}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{subheading}</p>
        </div>

        <Button
          type="button"
          onClick={signInWithGoogle}
          disabled={busy}
          variant="outline"
          className="h-12 w-full gap-3 text-base font-medium"
        >
          {googleLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <GoogleMark />}
          {googleLoading ? "Opening Google…" : "Continue with Google"}
        </Button>

        <div className="my-5 flex items-center gap-3">
          <span className="h-px flex-1 bg-border" />
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">or</span>
          <span className="h-px flex-1 bg-border" />
        </div>

        <div className="mb-4 grid grid-cols-2 gap-2" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "sign-in"}
            onClick={() => { setMode("sign-in"); clearFeedback(); }}
            className={`rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${
              mode === "sign-in" ? "border-primary bg-primary/10 text-primary" : "border-border hover:bg-muted"
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "sign-up"}
            onClick={() => { setMode("sign-up"); clearFeedback(); }}
            className={`rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${
              mode === "sign-up" ? "border-primary bg-primary/10 text-primary" : "border-border hover:bg-muted"
            }`}
          >
            Create Account
          </button>
        </div>

        {mode === "sign-in" ? (
          <div className="space-y-4">
            <form onSubmit={signInWithPassword} className="space-y-3">
              <div className="space-y-1.5">
                <label htmlFor="email" className="block text-sm font-medium">Email</label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(event) => { setEmail(event.target.value); clearFeedback(); }}
                    disabled={busy}
                    className="h-11 pl-9"
                    required
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="password" className="block text-sm font-medium">Password</label>
                <PasswordInput
                  id="password"
                  value={password}
                  onChange={(value) => { setPassword(value); clearFeedback(); }}
                  visible={showSignInPassword}
                  onToggleVisible={() => setShowSignInPassword((current) => !current)}
                  autoComplete="current-password"
                  placeholder="Your password"
                  disabled={busy}
                  required
                />
              </div>
              <Button type="submit" disabled={busy || !email.trim() || !password} className="h-11 w-full">
                {passwordLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {passwordLoading ? "Signing in…" : "Sign in with email + password"}
              </Button>
            </form>

            <Button
              type="button"
              variant="secondary"
              onClick={sendMagicLink}
              disabled={busy || !email.trim()}
              className="h-11 w-full gap-2"
            >
              {magicLinkLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
              {magicLinkLoading ? "Sending link…" : "Email me a magic link"}
            </Button>

            {sentTo && pendingResend?.type === "magiclink" && (
              <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/10 p-3 text-sm" aria-live="polite">
                <div>
                  <p className="font-medium text-foreground">Check your email for your login link</p>
                  <p className="mt-1 text-muted-foreground">
                    We sent a passwordless link to <span className="font-medium text-foreground">{sentTo}</span>. Check Spam/Promotions if it doesn't arrive.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={resendEmail}
                  disabled={resending || resendCooldown > 0}
                  className="w-full"
                >
                  {resending ? "Resending…" : resendCooldown > 0 ? `Resend email (${resendCooldown}s)` : "Resend email"}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={signUpWithEmail} className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="full-name" className="block text-sm font-medium">Full name</label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="full-name"
                  type="text"
                  autoComplete="name"
                  placeholder="Your full name"
                  value={fullName}
                  onChange={(event) => { setFullName(event.target.value); clearFeedback(); }}
                  disabled={busy}
                  className="h-11 pl-9"
                  required
                  minLength={2}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="email" className="block text-sm font-medium">Email</label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(event) => { setEmail(event.target.value); clearFeedback(); }}
                  disabled={busy}
                  className="h-11 pl-9"
                  required
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="password" className="block text-sm font-medium">Password</label>
              <PasswordInput
                id="password"
                value={password}
                onChange={(value) => { setPassword(value); clearFeedback(); }}
                visible={showSignUpPassword}
                onToggleVisible={() => setShowSignUpPassword((current) => !current)}
                autoComplete="new-password"
                placeholder="At least 8 characters"
                disabled={busy}
                required
                minLength={PASSWORD_MIN_LENGTH}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="confirm-password" className="block text-sm font-medium">Confirm Password</label>
              <PasswordInput
                id="confirm-password"
                value={confirmPassword}
                onChange={(value) => { setConfirmPassword(value); clearFeedback(); }}
                visible={showConfirmPassword}
                onToggleVisible={() => setShowConfirmPassword((current) => !current)}
                autoComplete="new-password"
                placeholder="Re-enter your password"
                disabled={busy}
                required
                minLength={PASSWORD_MIN_LENGTH}
              />
              {confirmPassword && password !== confirmPassword ? (
                <p className="text-sm text-destructive">Passwords do not match</p>
              ) : null}
            </div>
            <Button type="submit" disabled={busy || fullName.trim().length < 2 || !email.trim() || password.length < PASSWORD_MIN_LENGTH} className="h-11 w-full">
              {emailLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {emailLoading ? "Creating account…" : "Create account"}
            </Button>
          </form>
        )}

        {pendingResend?.type === "signup" && (
          <div className="mt-4 space-y-3 rounded-lg border border-primary/30 bg-primary/10 p-3 text-sm" aria-live="polite">
            <div>
              <p className="font-medium text-foreground">Check your email to confirm your account</p>
              <p className="mt-1 text-muted-foreground">
                Sent to <span className="font-medium text-foreground">{pendingResend.email}</span>. Check Spam/Promotions if it doesn't arrive.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={resendEmail}
              disabled={resending || resendCooldown > 0}
              className="w-full"
            >
              {resending ? "Resending…" : resendCooldown > 0 ? `Resend email (${resendCooldown}s)` : "Resend email"}
            </Button>
          </div>
        )}
        {notice && <p className="mt-4 text-sm text-muted-foreground" aria-live="polite">{notice}</p>}
        {error && (
          <p className="mt-4 flex items-start gap-2 text-sm text-destructive" role="alert">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
          </p>
        )}

        <p className="mt-6 flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5" />
          Google, magic link, or email + password only.
        </p>
      </div>
    </div>
  );
}
