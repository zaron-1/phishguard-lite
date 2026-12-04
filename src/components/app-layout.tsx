import { Link, useRouterState, useNavigate, useRouter } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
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
  { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { to: "/analyzer", label: "Analyzer", icon: ShieldCheck },
  { to: "/vault", label: "Vault", icon: KeyRound },
  { to: "/quiz", label: "Quiz", icon: Brain },
  { to: "/academy", label: "Academy", icon: School },
  { to: "/certificates", label: "Certificates", icon: Award },
  { to: "/tutor", label: "Tutor", icon: GraduationCap },
  { to: "/search-history", label: "History", icon: History },
] as const;

const USER_MENU_ITEMS = [
  { to: "/profile", label: "Profile", icon: User },
] as const;

export function AppLayout({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const { isAdmin } = useRole();
  const { user } = useAuth();

  const router = useRouter();
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const closeMobileMenu = () => setMobileMenuOpen(false);

  // Close on route change, even when navigation happens elsewhere.
  useEffect(() => {
    closeMobileMenu();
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
    ...(isAdmin ? [{ to: "/admin", label: "Admin", icon: ShieldAlert } as const] : []),
  ];

  return (
    <div className="flex min-h-screen w-full max-w-full flex-col overflow-x-hidden bg-background">
      {/* Sticky top header — brand | center links | theme + user menu */}
      <header className="sticky top-0 z-50 w-full border-b border-border bg-background/90 backdrop-blur-md">
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3">
          {/* Left Section — Brand */}
          <Link
            to="/dashboard"
            onClick={closeMobileMenu}
            className="flex min-h-11 items-center gap-2 shrink-0 whitespace-nowrap px-1"
          >
            <img src={logo} alt="PhishGuard" width={32} height={32} className="h-8 w-8 shrink-0" />
            <span className="text-lg font-bold text-fintech-gradient tracking-tight">PhishGuard</span>
          </Link>

          {/* Center Section — 7 primary links (hidden below xl) */}
          <nav className="hidden lg:flex items-center gap-1">
            {PRIMARY_NAV.map(({ to, label, icon: Icon }) => {
              const active = pathname === to;
              return (
                <Link
                  key={to}
                  to={to}
                  onClick={closeMobileMenu}
                  className={`flex min-h-11 items-center gap-2 flex-nowrap rounded-xl px-2.5 py-1.5 text-sm font-bold transition-colors ${
                    active
                      ? "bg-card/80 text-primary border border-primary/20 shadow-sm glow-panel"
                      : "text-sidebar-foreground hover:bg-accent hover:text-accent-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="whitespace-nowrap">{label}</span>
                </Link>
              );
            })}
          </nav>

          {/* Right Section — Theme toggle + User Menu */}
          <div className="flex items-center gap-3 shrink-0 ml-auto">
            <ThemeToggle />

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" className="relative">
                  <div className="flex items-center gap-2">
                    <div className="h-8 w-8 rounded-full bg-primary/20 flex items-center justify-center border border-primary/30">
                      <User className="h-4 w-4 text-primary" />
                    </div>
                    <span className="hidden sm:inline text-sm font-semibold whitespace-nowrap max-w-[140px] sm:max-w-[180px] truncate">
                      {user?.email?.split("@")[0] ?? "User"}
                    </span>
                  </div>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[180px]">
                <DropdownMenuLabel className="px-4 py-3 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Account
                </DropdownMenuLabel>
                <DropdownMenuItem asChild className="flex items-center gap-2">
                  <Link to="/profile" onClick={closeMobileMenu} className="flex min-h-11 items-center gap-2">
                    <User className="h-4 w-4" /> Profile
                  </Link>
                </DropdownMenuItem>
                {isAdmin && (
                  <DropdownMenuItem asChild className="flex items-center gap-2 text-rose-400">
                    <Link to="/admin" onClick={closeMobileMenu} className="flex min-h-11 items-center gap-2">
                      <ShieldAlert className="h-4 w-4" /> Admin Panel
                    </Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild className="flex items-center gap-2 text-destructive" onClick={handleSignOut}>
                  <button className="flex min-h-11 items-center gap-2 w-full">
                    <LogOut className="h-4 w-4" /> Sign out
                  </button>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {/* Mobile hamburger — hidden on desktop */}
          <Button
            variant="outline"
            size="icon"
            className="lg:hidden"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
        </div>
      </header>

      {/* Mobile slide-over drawer (all links) */}
      <div
        className={`fixed inset-0 z-[60] ${
          mobileMenuOpen ? "visible" : "hidden"
        }`}
        aria-hidden={!mobileMenuOpen}
      >
        <div
          className="fixed inset-0 bg-black/40 backdrop-blur-sm transition-opacity"
          aria-hidden="true"
          onMouseDown={closeMobileMenu}
          onClick={closeMobileMenu}
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Mobile navigation"
          className="fixed top-0 left-0 h-full w-full max-w-[22rem] overflow-x-hidden bg-sidebar border-r border-border flex flex-col transform transition-transform duration-300 ease-in-out md:max-w-xs"
        >
          <div className="flex items-center justify-between gap-2 px-4 py-4 border-b border-border">
            <Link
              to="/dashboard"
              onClick={closeMobileMenu}
              className="flex min-h-11 items-center gap-2.5 shrink-0"
            >
              <img src={logo} alt="PhishGuard" width={32} height={32} className="h-8 w-8 shrink-0" />
              <span className="text-lg font-bold text-fintech-gradient tracking-tight whitespace-nowrap">PhishGuard</span>
            </Link>
            <Button
              variant="outline"
              size="icon"
              onClick={closeMobileMenu}
              aria-label="Close menu"
            >
              <X className="h-5 w-5" />
            </Button>
          </div>
          <nav className="flex-1 overflow-y-auto p-4 space-y-1">
            {allNav.map(({ to, label, icon: Icon }) => {
              const active = pathname === to;
              return (
                <Link
                  key={to}
                  to={to}
                  onClick={closeMobileMenu}
                  className={`flex min-h-11 items-center gap-3 flex-nowrap rounded-xl px-3 py-2 text-sm font-bold transition-colors ${
                    active
                      ? "bg-card/80 text-primary border-r-4 border-primary shadow-sm"
                      : "text-sidebar-foreground hover:bg-accent hover:text-accent-foreground"
                  }`}
                >
                  <Icon className="h-5 w-5 shrink-0" />
                  <span className="whitespace-nowrap">{label}</span>
                  {to === "/admin" && (
                    <span className="ml-auto rounded bg-primary px-2 py-0.5 text-[10px] font-bold text-primary-foreground uppercase whitespace-nowrap">
                      admin
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
          <div className="p-4 border-t border-border">
            <Button
              variant="outline"
              className="min-h-11 w-full justify-start gap-3 font-bold whitespace-nowrap"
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
