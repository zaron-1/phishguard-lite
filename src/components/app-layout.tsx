import { Link, useRouterState, useNavigate, useRouter } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  Award,
  LogOut,
  LayoutDashboard,
  ShieldCheck,
  GraduationCap,
  User,
  History,
  KeyRound,
  RefreshCw,
  School,
  Brain,
  ShieldAlert,
  Menu,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import logo from "@/assets/logo.png";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme-toggle";
import { InstallButton } from "@/components/install-button";
import { useRole } from "@/hooks/use-role";
import { useAuth } from "@/hooks/use-auth";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const PRIMARY_NAV = [
  {
    to: "/dashboard",
    label: "Dashboard",
    icon: LayoutDashboard,
    description: "Overview, stats and recent activity.",
  },
  {
    to: "/analyzer",
    label: "Analyzer",
    icon: ShieldCheck,
    description: "Check links for phishing risk.",
  },
  {
    to: "/vault",
    label: "Vault",
    icon: KeyRound,
    description: "Securely manage saved logins.",
  },
  {
    to: "/quiz",
    label: "Quiz",
    icon: Brain,
    description: "Test your cybersecurity knowledge.",
  },
  {
    to: "/academy",
    label: "Academy",
    icon: School,
    description: "Guided lessons and learning paths.",
  },
  {
    to: "/tutor",
    label: "Tutor",
    icon: GraduationCap,
    description: "Ask your AI cybersecurity tutor.",
  },
  {
    to: "/certificates",
    label: "Certificates",
    icon: Award,
    description: "View earned certificates.",
  },
  {
    to: "/search-history",
    label: "History",
    icon: History,
    description: "Review past scans and searches.",
  },
] as const;

const USER_MENU_ITEMS = [
  {
    to: "/profile",
    label: "Profile",
    icon: User,
    description: "Manage your account details.",
  },
] as const;

function isRouteActive(pathname: string, to: string): boolean {
  const normalizedPathname = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return normalizedPathname === to || normalizedPathname.startsWith(`${to}/`);
}

export function AppLayout({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const { isAdmin } = useRole();
  const { user } = useAuth();

  const router = useRouter();
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const activeTabRef = useRef<HTMLAnchorElement | null>(null);

  const closeMobileMenu = () => setMobileMenuOpen(false);

  // Close on route change, even when navigation happens elsewhere.
  useEffect(() => {
    closeMobileMenu();
  }, [pathname]);

  // Keep the active mobile tab visible as routes change.
  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ inline: "center", behavior: "smooth" });
  }, [pathname]);

  // Escape key closes the mobile drawer.
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMobileMenu();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileMenuOpen]);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await Promise.all([qc.invalidateQueries(), router.invalidate()]);
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSignOut() {
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
    setMobileMenuOpen(false);
  }

  const allNav = [
    ...PRIMARY_NAV,
    ...USER_MENU_ITEMS,
    ...(isAdmin
      ? [
          {
            to: "/admin",
            label: "Admin",
            icon: ShieldAlert,
            description: "Manage users, activity and admin tools.",
          } as const,
        ]
      : []),
  ];

  return (
    <div className="flex min-h-screen w-full max-w-full flex-col overflow-x-hidden bg-background">
      {/* Sticky top header — brand | center links | theme + user menu */}
      <header className="sticky top-0 z-50 w-full max-w-full border-b border-border bg-background/95 backdrop-blur-md">
        <div className="flex min-w-0 items-center justify-between gap-2 px-4 py-3 sm:gap-3 sm:px-6">
          {/* Left Section — Brand */}
          <Link
            to="/dashboard"
            onClick={closeMobileMenu}
            className="flex min-h-11 min-w-0 shrink items-center gap-2 px-1"
          >
            <img src={logo} alt="PhishGuard" width={32} height={32} className="h-8 w-8 shrink-0" />
            <span className="text-lg font-bold text-fintech-gradient tracking-tight">
              PhishGuard
            </span>
          </Link>

          {/* Center Section — primary links */}
          <nav className="hidden min-w-0 items-center gap-1 lg:flex" aria-label="Primary">
            {PRIMARY_NAV.map(({ to, label, icon: Icon }) => {
              const active = isRouteActive(pathname, to);
              return (
                <Link
                  key={to}
                  to={to}
                  onClick={closeMobileMenu}
                  className={`flex min-h-11 items-center gap-2 rounded-xl px-2.5 py-1.5 text-sm font-bold transition-colors ${
                    active
                      ? "bg-card/80 text-primary border border-primary/20 shadow-sm glow-panel"
                      : "text-sidebar-foreground hover:bg-accent hover:text-accent-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 break-words">{label}</span>
                </Link>
              );
            })}
          </nav>

          {/* Right Section — Install + Theme + User Menu + hamburger */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <InstallButton
              variant="outline"
              size="sm"
              className="hidden rounded-full px-3 md:inline-flex"
            />
            <ThemeToggle />

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className="relative hidden w-auto min-w-0 max-w-[14rem] px-2.5 sm:inline-flex"
                  aria-label="Open account menu"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="h-8 w-8 shrink-0 rounded-full border border-primary/30 bg-primary/20 flex items-center justify-center">
                      <User className="h-4 w-4 text-primary" />
                    </div>
                    <span className="hidden min-w-0 max-w-[140px] break-words text-sm font-semibold sm:inline sm:max-w-[180px]">
                      {user?.email?.split("@")[0] ?? "User"}
                    </span>
                  </div>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[180px] max-w-[calc(100vw-2rem)]">
                <DropdownMenuLabel className="px-4 py-3 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Account
                </DropdownMenuLabel>
                <DropdownMenuItem asChild className="flex items-center gap-2">
                  <Link
                    to="/profile"
                    onClick={closeMobileMenu}
                    className="flex min-h-11 min-w-0 items-center gap-2 break-words"
                  >
                    <User className="h-4 w-4 shrink-0" /> Profile
                  </Link>
                </DropdownMenuItem>
                {isAdmin && (
                  <DropdownMenuItem asChild className="flex items-center gap-2 text-rose-400">
                    <Link
                      to="/admin"
                      onClick={closeMobileMenu}
                      className="flex min-h-11 min-w-0 items-center gap-2 break-words"
                    >
                      <ShieldAlert className="h-4 w-4 shrink-0" /> Admin Panel
                    </Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  asChild
                  className="flex items-center gap-2 text-destructive"
                  onClick={handleSignOut}
                >
                  <button className="flex min-h-11 w-full min-w-0 items-center gap-2 break-words">
                    <LogOut className="h-4 w-4 shrink-0" /> Sign out
                  </button>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Mobile hamburger — full detailed drawer */}
            <Button
              variant="outline"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-navigation-drawer"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </Button>
          </div>
        </div>

        {/* Floating mobile tab strip — swipe or tap; hidden on desktop */}
        <nav
          className="no-scrollbar flex w-full max-w-full items-center gap-2 overflow-x-auto whitespace-nowrap border-t border-border/60 bg-background/95 px-4 pb-3 pt-2 backdrop-blur-md md:hidden sm:px-6"
          aria-label="Mobile app tabs"
        >
          {PRIMARY_NAV.map(({ to, label, icon: Icon }) => {
            const active = isRouteActive(pathname, to);
            return (
              <Link
                key={to}
                to={to}
                onClick={closeMobileMenu}
                ref={active ? activeTabRef : undefined}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-10 shrink-0 items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-bold transition-colors ${
                  active
                    ? "border-primary/30 bg-primary/10 text-primary shadow-sm"
                    : "border-border bg-card/80 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="shrink-0">{label}</span>
              </Link>
            );
          })}
        </nav>
      </header>

      {/* Mobile slide-over drawer (all links) */}
      <div
        className={`fixed inset-0 z-[60] ${mobileMenuOpen ? "visible" : "hidden"}`}
        aria-hidden={!mobileMenuOpen}
      >
        <div
          className="fixed inset-0 bg-black/40 backdrop-blur-sm transition-opacity"
          aria-hidden="true"
          onMouseDown={closeMobileMenu}
          onClick={closeMobileMenu}
        />
        <div
          id="mobile-navigation-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Mobile navigation"
          className="fixed left-0 top-0 flex h-full w-full max-w-[22rem] min-w-0 flex-col overflow-x-hidden border-r border-border bg-sidebar transform transition-transform duration-300 ease-in-out md:max-w-xs"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-4">
            <Link
              to="/dashboard"
              onClick={closeMobileMenu}
              className="flex min-h-11 min-w-0 items-center gap-2.5"
            >
              <img
                src={logo}
                alt="PhishGuard"
                width={32}
                height={32}
                className="h-8 w-8 shrink-0"
              />
              <span className="text-lg font-bold text-fintech-gradient tracking-tight">
                PhishGuard
              </span>
            </Link>
            <Button variant="outline" size="icon" onClick={closeMobileMenu} aria-label="Close menu">
              <X className="h-5 w-5" />
            </Button>
          </div>

          {/* Profile */}
          <Link
            to="/profile"
            onClick={closeMobileMenu}
            className="mx-4 mt-4 flex min-h-14 min-w-0 items-center gap-3 rounded-xl border border-border bg-card/80 p-3 hover:bg-accent"
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-primary/30 bg-primary/20">
              <User className="h-4 w-4 text-primary" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm font-bold">
                {user?.email?.split("@")[0] ?? "Profile"}
              </p>
              <p className="break-words text-xs text-muted-foreground">
                {user?.email ?? "Manage your account"}
              </p>
            </div>
          </Link>

          <nav
            className="flex-1 space-y-1 overflow-y-auto overflow-x-hidden p-4"
            aria-label="All app pages"
          >
            {allNav.map(({ to, label, icon: Icon, description }) => {
              const active = isRouteActive(pathname, to);
              return (
                <Link
                  key={to}
                  to={to}
                  onClick={closeMobileMenu}
                  className={`flex min-h-11 min-w-0 items-start gap-3 rounded-xl px-3 py-2.5 text-sm font-bold transition-colors ${
                    active
                      ? "bg-card/80 text-primary border-r-4 border-primary shadow-sm"
                      : "text-sidebar-foreground hover:bg-accent hover:text-accent-foreground"
                  }`}
                >
                  <Icon className="mt-0.5 h-5 w-5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words">{label}</span>
                    <span className="mt-0.5 block break-words text-xs font-medium leading-snug text-muted-foreground">
                      {description}
                    </span>
                  </span>
                  {to === "/admin" && (
                    <span className="ml-auto shrink-0 rounded bg-primary px-2 py-0.5 text-[10px] font-bold text-primary-foreground uppercase">
                      admin
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
          <div className="space-y-3 border-t border-border p-4">
            <InstallButton
              variant="outline"
              className="min-h-11 w-full justify-start gap-3 font-bold"
            />
            <Button
              variant="outline"
              className="min-h-11 w-full justify-start gap-3 font-bold"
              onClick={handleSignOut}
            >
              <LogOut className="h-4 w-4 shrink-0" /> Sign out
            </Button>
          </div>
        </div>
      </div>

      {/* Main content — full width, no sidebar offset */}
      <main className="w-full min-w-0 max-w-full flex-1 overflow-x-hidden px-4 py-6 pb-[max(1.5rem,calc(env(safe-area-inset-bottom)+1rem))] md:px-6 md:py-8">
        {children}
      </main>
    </div>
  );
}
