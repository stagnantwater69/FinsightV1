import { useEffect, useRef, useState, type ComponentType } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Activity, ArrowRight, BarChart3, Bell, ChevronRight, LayoutDashboard, LifeBuoy, ListChecks, LogOut, Menu, Moon, ReceiptText, ScrollText, Search, Settings, ShieldCheck, Sun, UserRound, Users, X } from "lucide-react";
import { ConfirmProvider } from "../../components/ConfirmDialog";
import { TextInput } from "../../components/Field";
import { LoadingRows, SkeletonLine } from "../../components/Skeleton";
import { useAuth } from "../../context/AuthContext";
import { MfaGate } from "./MfaGate";
import { adminApi, fullName } from "./adminApi";
import { AdminBrand, AdminModal, LoadState } from "./AdminPageParts";
import { AdminOverviewPage } from "./AdminOverviewPage";
import { useAdminSnapshot } from "./useAdminSnapshot";
import "./admin.css";

type SectionLoader = () => Promise<ComponentType>;
const adminSections: Record<string, SectionLoader> = {
  users: () => import("./AdminUsersPage").then((page) => page.AdminUsersPage),
  "audit-log": () => import("./AdminAuditPage").then((page) => page.AdminAuditPage),
  system: () => import("./AdminSystemPage").then((page) => page.AdminSystemPage),
  usage: () => import("./AdminUsagePage").then((page) => page.AdminUsagePage),
  support: () => import("./AdminSupportPage").then((page) => page.AdminSupportPage),
  security: () => import("./AdminSecurityPage").then((page) => page.AdminSecurityPage),
  payments: () => import("./AdminPaymentsPage").then((page) => page.AdminPaymentsPage),
  plans: () => import("./AdminPlansPage").then((page) => page.AdminPlansPage),
  settings: () => import("./AdminPlansPage").then((page) => page.AdminSettingsPage),
  account: () => import("./AdminAccountPage").then((page) => page.AdminAccountPage),
};
const loadedSections = new Map<SectionLoader, ComponentType>();

const NAV = [
  {
    label: "Operate",
    items: [
      { to: "/admin", label: "Overview", icon: LayoutDashboard },
      { to: "/admin/payments", label: "Payments", icon: ReceiptText },
      { to: "/admin/users", label: "Users", icon: Users },
      { to: "/admin/plans", label: "Plans", icon: ListChecks },
      { to: "/admin/support", label: "Support", icon: LifeBuoy },
    ],
  },
  {
    label: "Monitor",
    items: [
      { to: "/admin/usage", label: "Usage & AI", icon: BarChart3 },
      { to: "/admin/system", label: "System status", icon: Activity },
      { to: "/admin/security", label: "Security", icon: ShieldCheck },
    ],
  },
  {
    label: "Govern",
    items: [
      { to: "/admin/audit-log", label: "Audit log", icon: ScrollText },
      { to: "/admin/settings", label: "Settings", icon: Settings },
    ],
  },
];

const NAV_ITEMS = NAV.flatMap((group) => group.items);
const SEARCH_ITEMS = [...NAV_ITEMS, { to: "/admin/account", label: "My account", icon: UserRound }];
const MOBILE_ITEMS = NAV_ITEMS.filter(({ to }) => ["/admin", "/admin/payments", "/admin/users", "/admin/support"].includes(to));

const THEME_KEY = "finsight.adminTheme";
type AdminTheme = "light" | "dark";

function readAdminTheme(): AdminTheme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return "dark";
}

export function AdminApp() {
  const { profile } = useAuth();
  const [theme, setTheme] = useState(readAdminTheme);
  if (profile?.role !== "ADMIN") return <Navigate to="/dashboard" replace />;

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // The current session can still change themes.
    }
  }

  return (
    <div className="admin-console" data-admin-theme={theme}>
      <MfaGate key={profile.id}>
        <ConfirmProvider>
          <AdminLayout theme={theme} onThemeChange={toggleTheme} />
        </ConfirmProvider>
      </MfaGate>
    </div>
  );
}

function AdminLayout({ theme, onThemeChange }: { theme: AdminTheme; onThemeChange: () => void }) {
  const { profile, logout } = useAuth();
  const { pathname } = useLocation();
  const support = useAdminSnapshot("/admin/support/summary", adminApi.supportSummary, pathname);
  const supportUnread = support.data?.unread ?? 0;
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const content = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const accountName = profile ? fullName(profile) : "";
  const sectionPath = pathname.replace(/\/+$/, "");
  const currentSection = SEARCH_ITEMS.find(({ to }) => to === sectionPath)?.label;

  useEffect(() => {
    content.current?.focus({ preventScroll: true });
  }, [pathname]);

  useEffect(() => {
    function searchShortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || (!event.metaKey && !event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      setMenuOpen(false);
      setSearchOpen(true);
    }
    window.addEventListener("keydown", searchShortcut);
    return () => window.removeEventListener("keydown", searchShortcut);
  }, []);

  function closeMenu() {
    if (!menuOpen) return;
    setMenuOpen(false);
    content.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function dismissMenu() {
    setMenuOpen(false);
    menuButton.current?.focus();
  }

  const ThemeIcon = theme === "dark" ? Sun : Moon;
  return (
    <div className="admin-shell">
      <a href="#admin-content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-paper focus:p-3">
        Skip to content
      </a>
      <header
        className="admin-topbar"
        onKeyDown={(event) => {
          if (event.key === "Escape" && menuOpen) dismissMenu();
        }}
      >
        <div className="admin-mobile-brand"><AdminBrand /></div>
        <div className="admin-location">
          <span>Admin console</span>
          {currentSection ? <><ChevronRight size={14} aria-hidden /><strong>{currentSection}</strong></> : null}
        </div>
        <div className="admin-topbar-actions">
          <button type="button" aria-label="Search pages" className="admin-topbar-search admin-rail-button" onClick={() => { closeMenu(); setSearchOpen(true); }}>
            <Search size={17} aria-hidden />
          </button>
          <NavLink to="/admin/support" aria-label={supportUnread ? `Support, ${supportUnread} unread` : "Support inbox"} className="admin-topbar-support admin-rail-button" onClick={closeMenu}>
            <Bell size={17} aria-hidden />
            {supportUnread > 0 ? <span className="admin-unread-dot" aria-hidden /> : null}
          </NavLink>
          <button
            type="button"
            onClick={onThemeChange}
            className="admin-rail-button"
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          >
            <ThemeIcon size={18} aria-hidden />
          </button>
          <NavLink
            to="/admin/account"
            aria-label={accountName ? `${accountName}, my account` : "My account"}
            className="admin-account-link"
            onClick={closeMenu}
          >
            <UserRound size={18} aria-hidden />
            <span>{accountName || "My account"}</span>
          </NavLink>
        </div>
      </header>
      <nav className="admin-mobile-nav" aria-label="Quick admin navigation" onKeyDown={(event) => {
        if (event.key === "Escape" && menuOpen) dismissMenu();
      }}>
        {MOBILE_ITEMS.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={to === "/admin"} onClick={closeMenu}>
            <Icon size={18} aria-hidden />{label}
            {to === "/admin/support" && supportUnread > 0 ? (
              <><span className="admin-mobile-unread admin-unread-dot" aria-hidden /><span className="sr-only">{supportUnread} unread</span></>
            ) : null}
          </NavLink>
        ))}
        <button ref={menuButton} type="button" onClick={() => setMenuOpen((open) => !open)} aria-controls="admin-rail-content" aria-expanded={menuOpen}>
          {menuOpen ? <X size={18} aria-hidden /> : <Menu size={18} aria-hidden />}More
        </button>
      </nav>
      <aside className="admin-rail" onKeyDown={(event) => {
        if (event.key === "Escape" && menuOpen) dismissMenu();
      }}>
        <AdminBrand />
        <div id="admin-rail-content" className="admin-rail-body" data-open={menuOpen}>
          <button type="button" className="admin-page-search admin-rail-button" aria-keyshortcuts="Control+K Meta+K" onClick={() => setSearchOpen(true)}>
            <Search size={16} aria-hidden /><span>Search pages</span><kbd aria-hidden>Ctrl K</kbd>
          </button>
          <nav aria-label="Admin" className="admin-nav">
            {NAV.map((group) => (
              <div key={group.label}>
                <p className="admin-nav-label">{group.label}</p>
                <ul aria-label={group.label}>
                  {group.items.map(({ to, label, icon: Icon }) => (
                    <li key={to}>
                      <NavLink to={to} end={to === "/admin"} className="admin-nav-link" title={label} onClick={closeMenu}>
                        <Icon aria-hidden />
                        <span className="admin-nav-text">{label}</span>
                        {to === "/admin/support" && supportUnread > 0 ? (
                          <span className="admin-nav-unread">
                            {supportUnread}<span className="sr-only"> unread</span>
                          </span>
                        ) : null}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <div className="admin-rail-footer">
            <button type="button" onClick={() => void logout()} className="admin-rail-button" title="Sign out">
              <LogOut aria-hidden size={16} /> <span className="admin-nav-text">Sign out</span>
            </button>
          </div>
        </div>
      </aside>
      <main id="admin-content" ref={content} tabIndex={-1} className="admin-content">
        <div className="admin-workspace">
          <Routes>
            <Route index element={<AdminOverviewPage support={support} />} />
            {Object.entries(adminSections).map(([path, load]) => (
              <Route key={path} path={path} element={<AdminSection key={path} load={load} />} />
            ))}
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Routes>
        </div>
      </main>
      {searchOpen ? <AdminPageSearch onClose={() => setSearchOpen(false)} /> : null}
    </div>
  );
}

function AdminPageSearch({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const matches = SEARCH_ITEMS.filter(({ label }) => label.toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => { input.current?.focus(); }, []);

  return (
    <AdminModal open onClose={onClose} title="Search admin pages">
      <form
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          onClose();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (matches[0]) {
            onClose();
            navigate(matches[0].to);
          }
        }}
      >
        <TextInput ref={input} type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Find a page" placeholder="Find a page…" />
      </form>
      {matches.length ? (
        <ul className="mt-3 divide-y divide-paper-200">
          {matches.map(({ to, label, icon: Icon }) => (
            <li key={to}>
              <Link to={to} onClick={onClose} className="flex min-h-tap items-center gap-3 rounded-lg px-2 hover:bg-paper-100">
                <Icon size={16} className="text-ink-500" aria-hidden />{label}<ArrowRight size={15} className="ml-auto text-ink-500" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      ) : <p role="status" className="py-3 text-ink-600">No matching admin pages.</p>}
    </AdminModal>
  );
}

function AdminSection({ load }: { load: SectionLoader }) {
  const [Page, setPage] = useState(() => loadedSections.get(load));
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (Page) return;
    let active = true;
    void load().then((component) => {
      loadedSections.set(load, component);
      if (active) setPage(() => component);
    }, () => {
      if (active) setError("Couldn’t load this admin page.");
    });
    return () => { active = false; };
  }, [load, attempt, Page]);

  if (Page) return <Page />;
  if (error) return <LoadState error={error} loading={false} onRetry={() => { setError(null); setAttempt((n) => n + 1); }} />;
  return <AdminSectionSkeleton />;
}

function AdminSectionSkeleton() {
  return (
    <>
      <div aria-hidden className="admin-page-header admin-page-header-loading">
        <SkeletonLine className="admin-page-title-skeleton w-40 max-w-full" />
        <SkeletonLine className="w-56 max-w-full" />
      </div>
      <LoadingRows label="Loading admin page…" rows={6} className="admin-panel" />
    </>
  );
}
