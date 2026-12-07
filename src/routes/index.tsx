import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Check,
  Globe,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  LockKeyhole,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import logo from "@/assets/logo.png";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme-toggle";
import { InstallButton } from "@/components/install-button";
import { getLandingContent } from "@/lib/cms.functions";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "PhishGuard Lite — AI Phishing Detection & Cyber Learning" },
      {
        name: "description",
        content:
          "Detect phishing links instantly, learn cybersecurity with an AI tutor, and store your passwords securely — all in one smart, lightweight app.",
      },
      { property: "og:title", content: "PhishGuard Lite" },
      {
        property: "og:description",
        content:
          "AI-powered phishing detection, cybersecurity learning, and a secure password vault.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  loader: () => getLandingContent(),
  component: Landing,
});

const FEATURES = [
  {
    icon: ScanLine,
    kicker: "Detect",
    title: "Phishing Analyzer",
    desc: "Paste a link. Get a 0–100 risk score with a plain-English breakdown in seconds.",
    to: "/analyzer" as const,
    card: "bg-[#b9f2ff] text-slate-950",
  },
  {
    icon: GraduationCap,
    kicker: "Learn",
    title: "AI Cyber Tutor",
    desc: "Ask anything — from passwords to penetration testing — and get answers at your level.",
    to: "/tutor" as const,
    card: "bg-[#e4d6ff] text-slate-950",
  },
  {
    icon: LayoutDashboard,
    kicker: "Track",
    title: "Smart Dashboard",
    desc: "Every scan, quiz and lesson collected in one clear, colorful command center.",
    to: "/dashboard" as const,
    card: "bg-[#ffe6a1] text-slate-950",
  },
  {
    icon: KeyRound,
    kicker: "Protect",
    title: "Password Vault",
    desc: "Generate and store strong passwords behind one master sign-in. Yours alone.",
    to: "/vault" as const,
    card: "bg-[#c6f8d5] text-slate-950",
  },
];

const MARQUEE = [
  "Instant AI verdicts",
  "0–100 risk score",
  "AI cyber tutor",
  "Encrypted vault",
  "Adaptive quizzes",
  "Installable PWA",
];

const SCAN_CHECKS = [
  { label: "Lookalike domain", level: "bad" },
  { label: "Typosquatting detected", level: "bad" },
  { label: "Urgent language", level: "warn" },
  { label: "Suspicious redirects", level: "bad" },
] as const;

function AnalyzerPreview({ title, text }: { title: string; text: string }) {
  return (
    <div className="relative mx-auto w-full max-w-md lg:max-w-none">
      <div className="absolute -inset-6 -z-10 rounded-[2.5rem] bg-gradient-to-br from-cyan-400/30 via-violet-500/25 to-amber-400/30 blur-2xl" />

      <div className="relative rotate-1 rounded-[2rem] border border-white/10 bg-[#070d18] p-5 text-white shadow-2xl shadow-cyan-950/30 transition-transform duration-500 hover:rotate-0 sm:p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-400" />
            <span className="h-2.5 w-2.5 rounded-full bg-amber-300" />
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/15 px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest text-emerald-300">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
            Live scan
          </span>
        </div>

        <div className="mt-5 flex min-w-0 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2.5">
          <Globe className="h-4 w-4 shrink-0 text-cyan-300" />
          <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere] font-mono text-xs text-white/80">
            paypa1-secure-login.xyz/verify
          </span>
          <span className="ml-auto shrink-0 rounded-md bg-rose-500/20 px-2 py-1 text-[10px] font-black uppercase tracking-wide text-rose-300">
            Danger
          </span>
        </div>

        <div className="mt-5 flex items-center gap-5">
          <div
            className="relative grid h-28 w-28 shrink-0 place-items-center rounded-full"
            style={{
              background:
                "conic-gradient(#fb7185 0deg 331deg, rgba(255,255,255,0.12) 331deg 360deg)",
            }}
          >
            <div className="flex h-[6.25rem] w-[6.25rem] flex-col items-center justify-center rounded-full bg-[#070d18]">
              <span className="text-3xl font-black leading-none">92</span>
              <span className="mt-1 text-[9px] font-bold uppercase tracking-[0.2em] text-rose-300">
                Risk score
              </span>
            </div>
          </div>

          <div className="min-w-0 space-y-2">
            {SCAN_CHECKS.map(({ label, level }) => (
              <div
                key={label}
                className="flex min-w-0 items-center gap-2 text-[11px] font-medium text-white/70"
              >
                <span
                  className={`grid h-4 w-4 shrink-0 place-items-center rounded-full ${
                    level === "warn"
                      ? "bg-amber-400/20 text-amber-300"
                      : "bg-rose-500/20 text-rose-300"
                  }`}
                >
                  {level === "warn" ? (
                    <AlertTriangle className="h-2.5 w-2.5" />
                  ) : (
                    <X className="h-2.5 w-2.5" />
                  )}
                </span>
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">{label}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-5 rounded-xl border border-white/10 bg-gradient-to-r from-white/[0.07] to-white/[0.02] p-3.5">
          <p className="text-xs font-bold">{title}</p>
          <p className="mt-1 text-[11px] leading-relaxed text-white/60">{text}</p>
        </div>
      </div>

      <div className="absolute -right-3 -top-5 hidden rotate-6 items-center gap-1.5 rounded-2xl bg-[#f0abfc] px-3 py-2 text-[11px] font-black text-slate-950 shadow-xl sm:flex">
        <Sparkles className="h-3.5 w-3.5" /> AI verdict
      </div>
      <div className="absolute -left-6 top-1/3 hidden -rotate-6 items-center gap-1.5 rounded-2xl bg-[#a3e635] px-3 py-2 text-[11px] font-black text-slate-950 shadow-xl sm:flex">
        <ScanLine className="h-3.5 w-3.5" /> Typosquatting
      </div>
      <div className="absolute -bottom-4 left-10 hidden -rotate-3 items-center gap-1.5 rounded-2xl bg-[#fcd34d] px-3 py-2 text-[11px] font-black text-slate-950 shadow-xl sm:flex">
        <ShieldCheck className="h-3.5 w-3.5" /> SSL checked
      </div>
    </div>
  );
}

function Landing() {
  const content = Route.useLoaderData();
  const words = content.headline.split(/\s+/).filter(Boolean);

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-background">
      {/* Bold, colorful backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
      >
        <div className="bg-dot-grid absolute inset-0 text-slate-900/[0.07] [mask-image:radial-gradient(ellipse_at_top,black,transparent_72%)] dark:text-white/[0.08]" />
        <div className="animate-blob absolute -left-24 -top-24 h-96 w-96 rounded-full bg-cyan-400/35 blur-3xl" />
        <div className="animate-blob-slow absolute -right-24 top-16 h-[28rem] w-[28rem] rounded-full bg-fuchsia-500/30 blur-3xl" />
        <div className="animate-blob absolute -bottom-24 left-1/3 h-96 w-96 rounded-full bg-amber-400/25 blur-3xl" />
      </div>

      <header className="sticky top-0 z-50 border-b border-border/60 bg-background/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5">
            <img
              src={logo}
              alt="PhishGuard"
              width={36}
              height={36}
              className="h-9 w-9 rounded-xl"
            />
            <span className="text-sm font-black tracking-tight sm:text-lg">
              PhishGuard<span className="text-pop-gradient"> Lite</span>
            </span>
          </Link>

          <nav className="hidden items-center gap-7 text-sm font-semibold text-muted-foreground md:flex">
            <a href="#features" className="transition-colors hover:text-foreground">
              Features
            </a>
            <a href="#vault" className="transition-colors hover:text-foreground">
              Vault
            </a>
            <a href="#start" className="transition-colors hover:text-foreground">
              Get started
            </a>
          </nav>

          <div className="flex items-center gap-2">
            <ThemeToggle />
            <InstallButton
              variant="outline"
              size="sm"
              className="hidden rounded-full sm:inline-flex"
            />
            <Button asChild className="rounded-full font-bold">
              <Link to="/auth">
                Open app <ArrowRight className="ml-1 h-4 w-4" />
              </Link>
            </Button>
          </div>
        </div>
      </header>

      {content.announcement && (
        <div className="mx-auto max-w-6xl px-4 pt-4 sm:px-6">
          <div className="rounded-full border border-primary/30 bg-gradient-to-r from-cyan-400/15 via-violet-400/15 to-fuchsia-400/15 px-5 py-2 text-center text-sm font-semibold">
            {content.announcement}
          </div>
        </div>
      )}

      <main>
        {/* Hero */}
        <section className="relative mx-auto grid max-w-6xl items-center gap-14 px-4 pb-20 pt-12 sm:px-6 sm:pt-16 lg:grid-cols-[1.05fr_0.95fr] lg:gap-16 lg:pb-28">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-primary/25 bg-gradient-to-r from-cyan-400/15 via-violet-400/15 to-fuchsia-400/15 px-4 py-1.5 text-[11px] font-black uppercase tracking-[0.14em] text-foreground/80">
              <Sparkles className="h-3.5 w-3.5 text-primary" />
              {content.badge}
            </span>

            <h1 className="mt-6 text-balance text-5xl font-black leading-[0.95] tracking-tight sm:text-7xl">
              {words.map((word, i) => (
                <span key={`${word}-${i}`} className="inline-block">
                  {/phish/i.test(word) ? (
                    <span className="text-pop-gradient animate-gradient-pan">{word}</span>
                  ) : (
                    word
                  )}
                  {i < words.length - 1 ? "\u00A0" : ""}
                </span>
              ))}
            </h1>

            <p className="mt-6 max-w-xl text-base font-medium leading-relaxed text-muted-foreground sm:text-lg">
              {content.subheadline}
            </p>

            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Button asChild size="lg" className="glow h-12 rounded-full px-7 text-base font-bold">
                <Link to="/analyzer">
                  {content.ctaLabel} <ArrowRight className="ml-2 h-4 w-4" />
                </Link>
              </Button>
              <Button
                asChild
                size="lg"
                variant="outline"
                className="h-12 rounded-full px-7 text-base font-bold"
              >
                <Link to="/auth">Get started free</Link>
              </Button>
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-semibold text-muted-foreground">
              {["No setup", "Instant verdicts", "Installable PWA"].map((item) => (
                <span key={item} className="inline-flex items-center gap-1.5">
                  <span className="grid h-4 w-4 place-items-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                    <Check className="h-2.5 w-2.5" />
                  </span>
                  {item}
                </span>
              ))}
            </div>
          </div>

          <AnalyzerPreview title={content.heroCardTitle} text={content.heroCardText} />
        </section>

        {/* Marquee ribbon */}
        <section
          aria-label="PhishGuard highlights"
          className="marquee-fade relative -rotate-1 border-y-2 border-slate-950/10 bg-gradient-to-r from-cyan-500 via-violet-600 to-fuchsia-600 py-3.5 text-white shadow-xl shadow-violet-500/20"
        >
          <div className="flex w-max animate-marquee items-center">
            {[...MARQUEE, ...MARQUEE].map((item, i) => (
              <span
                key={`${item}-${i}`}
                className="flex items-center gap-3 px-6 text-xs font-black uppercase tracking-[0.18em] sm:text-sm"
              >
                <Star className="h-3.5 w-3.5 fill-amber-300 text-amber-300" />
                {item}
              </span>
            ))}
          </div>
        </section>

        {/* Features */}
        <section id="features" className="mx-auto max-w-6xl px-4 py-20 sm:px-6 sm:py-24">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-[11px] font-black uppercase tracking-[0.22em] text-primary">
                One app · four superpowers
              </p>
              <h2 className="mt-3 max-w-2xl text-3xl font-black tracking-tight sm:text-5xl">
                Everything you need to stay one click ahead.
              </h2>
            </div>
            <p className="max-w-sm text-sm font-medium text-muted-foreground sm:text-base">
              No tabs, no clutter. Detect, learn, track and protect from one colorful dashboard.
            </p>
          </div>

          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map(({ icon: Icon, kicker, title, desc, to, card }, i) => (
              <Link
                key={title}
                to={to}
                className={`group relative overflow-hidden rounded-[1.75rem] border border-slate-950/10 p-6 shadow-[0_3px_0_rgba(2,6,23,0.18)] transition-all duration-300 hover:-translate-y-1.5 hover:-rotate-1 hover:shadow-[0_10px_30px_rgba(2,6,23,0.18)] ${card}`}
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -right-4 -top-8 text-[7rem] font-black leading-none text-slate-950/[0.06]"
                >
                  0{i + 1}
                </span>
                <span className="mb-6 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-950 text-white">
                  <Icon className="h-6 w-6" />
                </span>
                <p className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-950/55">
                  {kicker}
                </p>
                <h3 className="mt-1 text-xl font-black tracking-tight sm:text-2xl">{title}</h3>
                <p className="mt-2 text-sm font-medium leading-relaxed text-slate-950/70">{desc}</p>
                <span className="mt-5 inline-flex items-center gap-1 text-xs font-black text-slate-950/70">
                  Explore
                  <ArrowUpRight className="h-3.5 w-3.5 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                </span>
              </Link>
            ))}
          </div>
        </section>

        {/* Vault */}
        <section id="vault" className="mx-auto max-w-6xl px-4 pb-20 sm:px-6 sm:pb-24">
          <div className="relative overflow-hidden rounded-[2rem] bg-gradient-to-br from-violet-600 via-fuchsia-600 to-amber-400 p-7 text-white shadow-2xl shadow-fuchsia-500/25 sm:p-12">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full border-[1.5rem] border-white/10"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-24 -left-16 h-72 w-72 rounded-full bg-white/10 blur-2xl"
            />

            <div className="relative grid gap-8 lg:grid-cols-[1.15fr_0.85fr] lg:items-center">
              <div>
                <p className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-[11px] font-black uppercase tracking-[0.16em] backdrop-blur">
                  <LockKeyhole className="h-3.5 w-3.5" /> New · Password Vault
                </p>
                <h2 className="mt-4 text-3xl font-black leading-tight tracking-tight sm:text-5xl">
                  {content.vaultTitle}
                </h2>
                <p className="mt-3 max-w-xl text-sm font-medium leading-relaxed text-white/85 sm:text-base">
                  {content.vaultText}
                </p>
              </div>

              <div>
                <ul className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-1">
                  {[
                    "Encrypted storage",
                    "One-click copy & reveal",
                    "Built-in generator",
                    "Instant search",
                  ].map((item) => (
                    <li
                      key={item}
                      className="flex items-center gap-2.5 rounded-xl bg-white/10 px-3.5 py-2.5 text-sm font-semibold backdrop-blur"
                    >
                      <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-white text-violet-700">
                        <Check className="h-3 w-3" />
                      </span>
                      {item}
                    </li>
                  ))}
                </ul>
                <Button
                  asChild
                  size="lg"
                  className="mt-5 h-12 w-full rounded-full bg-slate-950 font-bold text-white hover:bg-slate-800"
                >
                  <Link to="/auth">
                    Open the vault <ArrowRight className="ml-2 h-4 w-4" />
                  </Link>
                </Button>
              </div>
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section id="start" className="mx-auto max-w-6xl px-4 pb-20 sm:px-6 sm:pb-28">
          <div className="relative overflow-hidden rounded-[2rem] border bg-card px-6 py-14 text-center shadow-xl sm:px-12 sm:py-20">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-br from-cyan-400/10 via-transparent to-fuchsia-500/15"
            />
            <div
              aria-hidden="true"
              className="bg-dot-grid pointer-events-none absolute inset-0 text-slate-900/[0.06] [mask-image:radial-gradient(ellipse_at_center,black,transparent_75%)] dark:text-white/[0.08]"
            />

            <div className="relative">
              <p className="text-[11px] font-black uppercase tracking-[0.25em] text-primary">
                Free · Fast · Installable
              </p>
              <h2 className="mx-auto mt-4 max-w-3xl text-4xl font-black leading-[1.02] tracking-tight sm:text-6xl">
                Stop clicking with{" "}
                <span className="text-pop-gradient animate-gradient-pan">
                  your fingers crossed.
                </span>
              </h2>
              <p className="mx-auto mt-5 max-w-xl text-sm font-medium text-muted-foreground sm:text-base">
                Analyze a suspicious link, ask the AI tutor a question, or lock away a password — it
                all starts with one click.
              </p>
              <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <Button
                  asChild
                  size="lg"
                  className="glow h-12 w-full rounded-full px-8 text-base font-bold sm:w-auto"
                >
                  <Link to="/auth">
                    Launch PhishGuard <ArrowRight className="ml-2 h-4 w-4" />
                  </Link>
                </Button>
                <InstallButton
                  size="lg"
                  variant="outline"
                  className="h-12 w-full rounded-full px-8 text-base font-bold sm:w-auto"
                />
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 py-8 sm:flex-row sm:px-6">
          <div className="flex items-center gap-2">
            <img src={logo} alt="" width={28} height={28} className="h-7 w-7 rounded-lg" />
            <span className="text-sm font-black">PhishGuard Lite</span>
          </div>
          <p className="text-xs font-medium text-muted-foreground">
            Built for humans who click links. © {new Date().getFullYear()}
          </p>
          <div className="flex items-center gap-5 text-xs font-bold text-muted-foreground">
            <a href="#features" className="transition-colors hover:text-foreground">
              Features
            </a>
            <a href="#vault" className="transition-colors hover:text-foreground">
              Vault
            </a>
            <Link to="/auth" className="transition-colors hover:text-foreground">
              Sign in
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
