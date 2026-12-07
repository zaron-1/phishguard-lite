import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import {
  User,
  History,
  ShieldCheck,
  Activity,
  Clock,
  RefreshCw,
  CheckCircle2,
  Plus,
  KeyRound,
  School,
  Award,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { getUserDashboard, type MyProfile } from "@/lib/rbac.functions";
import { listMyCertificatesFn } from "@/lib/certificates.functions";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "Dashboard — PhishGuard Lite" },
      {
        name: "description",
        content:
          "Review your PhishGuard account, saved searches and recent cybersecurity activity.",
      },
      { property: "og:title", content: "Dashboard — PhishGuard Lite" },
      {
        property: "og:description",
        content:
          "Review your PhishGuard account, saved searches and recent cybersecurity activity.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Dashboard,
});

function profileCompletion(p: {
  displayName?: string | null;
  email?: string | null;
  phone?: string | null;
  bio?: string | null;
}): string {
  let filled = 0;
  const total = 4;
  if (p.displayName) filled++;
  if (p.email) filled++;
  if (p.phone) filled++;
  if (p.bio) filled++;
  return `${Math.round((filled / total) * 100)}%`;
}

function Dashboard() {
  const fetchDashboard = useServerFn(getUserDashboard);
  const fetchCertificates = useServerFn(listMyCertificatesFn);
  const { data, isLoading } = useQuery({
    queryKey: ["user-dashboard"],
    queryFn: () => fetchDashboard(),
  });
  const { data: certificates, isLoading: certificatesLoading } = useQuery({
    queryKey: ["certificate", "mine"],
    queryFn: () => fetchCertificates(),
  });

  const certificateCount = (certificates ?? []).filter((certificate) => !certificate.isTest).length;
  const profile: Partial<MyProfile> = data?.profile ?? {};
  const recentSearches = data?.recentSearches ?? [];

  const stats = [
    {
      label: "Account status",
      value: profile.status ?? "—",
      icon: ShieldCheck,
      color: "text-emerald-400",
      accent: "border-emerald-500/30",
    },
    {
      label: "Searches saved",
      value: data?.searchCount ?? 0,
      icon: History,
      color: "text-cyan-400",
      accent: "border-cyan-500/30",
    },
    {
      label: "Recent activity",
      value: data?.recentSearches.length ?? 0,
      icon: Activity,
      color: "text-violet-400",
      accent: "border-violet-500/30",
    },
    {
      label: "Profile complete",
      value: profileCompletion(profile),
      icon: CheckCircle2,
      color: "text-amber-400",
      accent: "border-amber-500/30",
    },
  ];

  return (
    <div className="mx-auto space-y-8">
      {/* Hero header */}
      <div className="fintech-card glow-panel p-6 md:p-8 mb-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="min-w-0">
            <h1 className="break-words [overflow-wrap:anywhere] text-2xl md:text-3xl font-bold text-fintech-gradient tracking-tight">
              Welcome back{profile.displayName ? `, ${profile.displayName}` : ""}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Your security overview at a glance.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 w-full sm:w-auto">
            <Button
              asChild
              variant="outline"
              size="sm"
              className="w-full sm:w-auto bg-card border border-border hover:bg-accent"
            >
              <Link to="/analyzer">
                <ShieldCheck className="mr-2 h-4 w-4" /> Run scan
              </Link>
            </Button>
            <Button
              variant="default"
              size="sm"
              className="w-full sm:w-auto bg-primary text-primary-foreground hover:bg-primary/90 shadow-md glow-panel"
            >
              <Plus className="mr-2 h-4 w-4" /> New action
            </Button>
          </div>
        </div>
      </div>

      {/* Stat cards — single column mobile, grid desktop */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map(({ label, value, icon: Icon, color, accent }) => (
          <Card key={label} className={`fintech-card p-5 ${accent}`}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1">
              <CardTitle className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                {label}
              </CardTitle>
              <Icon className={`h-5 w-5 shrink-0 ${color}`} />
            </CardHeader>
            <CardContent>
              <div className="min-w-0 break-words [overflow-wrap:anywhere] text-2xl font-bold md:text-3xl">
                {isLoading ? <div className="h-8 w-20 bg-muted rounded animate-pulse" /> : value}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Quick actions grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="fintech-card p-5">
          <CardHeader>
            <CardTitle className="font-bold">Phishing Analyzer</CardTitle>
          </CardHeader>
          <CardContent className="pt-2">
            <p className="text-sm text-muted-foreground mb-4">
              Scan URLs and emails for phishing threats in real time.
            </p>
            <Button
              asChild
              variant="outline"
              className="w-full py-3 bg-card border border-border hover:bg-accent"
            >
              <Link to="/analyzer">
                <ShieldCheck className="mr-2 h-4 w-4" /> Open analyzer
              </Link>
            </Button>
          </CardContent>
        </Card>

        <Card className="fintech-card p-5">
          <CardHeader>
            <CardTitle className="font-bold">Password Vault</CardTitle>
          </CardHeader>
          <CardContent className="pt-2">
            <p className="text-sm text-muted-foreground mb-4">
              Store and manage your credentials securely.
            </p>
            <Button
              asChild
              variant="outline"
              className="w-full py-3 bg-card border border-border hover:bg-accent"
            >
              <Link to="/vault">
                <KeyRound className="mr-2 h-4 w-4" /> Open vault
              </Link>
            </Button>
          </CardContent>
        </Card>

        <Card className="fintech-card p-5">
          <CardHeader>
            <CardTitle className="font-bold">Cyber Academy</CardTitle>
          </CardHeader>
          <CardContent className="pt-2">
            <p className="text-sm text-muted-foreground mb-4">
              Learn to spot phishing with interactive lessons.
            </p>
            <Button
              asChild
              variant="outline"
              className="w-full py-3 bg-card border border-border hover:bg-accent"
            >
              <Link to="/academy">
                <School className="mr-2 h-4 w-4" /> Start learning
              </Link>
            </Button>
          </CardContent>
        </Card>
        <Card className="fintech-card p-5">
          <CardHeader>
            <CardTitle className="font-bold">Certificates</CardTitle>
          </CardHeader>
          <CardContent className="pt-2">
            <p className="text-sm text-muted-foreground mb-4">
              {certificatesLoading
                ? "Loading earned certificates…"
                : `${certificateCount} earned certificate${certificateCount === 1 ? "" : "s"}.`}
            </p>
            <Button
              asChild
              variant="outline"
              className="w-full py-3 bg-card border border-border hover:bg-accent"
            >
              <Link to="/certificates">
                <Award className="mr-2 h-4 w-4" /> View certificates
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Recent activity */}
      <Card className="fintech-card p-6 md:p-8">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
          <div>
            <CardTitle className="font-bold">Recent activity</CardTitle>
            <p className="text-xs text-muted-foreground">Latest scans and searches.</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {}}
            disabled
            className="bg-card border border-border hover:bg-accent"
          >
            <RefreshCw className="mr-2 h-4 w-4" /> Refresh
          </Button>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex flex-col gap-3 py-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="flex items-center gap-3 animate-pulse">
                  <div className="h-3 w-12 bg-muted rounded" />
                  <div className="h-3 w-24 bg-muted rounded" />
                </div>
              ))}
            </div>
          ) : recentSearches.length > 0 ? (
            <ul className="divide-y divide-border">
              {recentSearches.map((s) => (
                <li key={s.id} className="flex min-w-0 items-center justify-between gap-3 py-3">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div className="h-8 w-8 shrink-0 rounded-lg bg-primary/10 flex items-center justify-center">
                      <Clock className="h-4 w-4 text-primary" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p
                        className="text-sm font-semibold break-words [overflow-wrap:anywhere]"
                        title={s.searchQuery}
                      >
                        {s.searchQuery}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {new Date(s.searchedAt ?? Date.now()).toLocaleDateString()}
                      </p>
                    </div>
                  </div>
                  <Badge variant="secondary" className="max-w-[45%] shrink-0 break-words">
                    {s.searchCategory ?? "general"}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <Activity className="h-8 w-8 text-muted-foreground mb-3 opacity-50" />
              <p className="text-sm text-muted-foreground">No recent activity yet.</p>
              <Button
                asChild
                variant="outline"
                size="sm"
                className="mt-3 bg-card border border-border hover:bg-accent"
              >
                <Link to="/analyzer">Run your first scan</Link>
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
