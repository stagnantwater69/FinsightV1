import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { Activity, BarChart3, LayoutDashboard, LifeBuoy, ListChecks, LogOut, Menu, Moon, ReceiptText, ScrollText, Settings, ShieldCheck, Sun, Users } from "lucide-react";
import { ConfirmProvider } from "../../components/ConfirmDialog";
import { useAuth } from "../../context/AuthContext";
import { MfaGate } from "./MfaGate";
import { adminApi, fullName } from "./adminApi";
import { AdminBrand } from "./AdminPageParts";
import { AdminOverviewPage } from "./AdminOverviewPage";
import { AdminUsersPage } from "./AdminUsersPage";
import { AdminAuditPage } from "./AdminAuditPage";
import { AdminSystemPage } from "./AdminSystemPage";
import { AdminUsagePage } from "./AdminUsagePage";
import { AdminSupportPage } from "./AdminSupportPage";
import { AdminSecurityPage } from "./AdminSecurityPage";
import { AdminPaymentsPage } from "./AdminPaymentsPage";
import { AdminPlansPage, AdminSettingsPage } from "./AdminPlansPage";
import { AdminAccountPage } from "./AdminAccountPage";
import "./admin.css";

const NAV = [
  {
    label: "Operations",
    items: [
      { to: "/admin", label: "Overview", icon: LayoutDashboard },
      { to: "/admin/payments", label: "Payments", icon: ReceiptText },
      { to: "/admin/support", label: "Support", icon: LifeBuoy },
      { to: "/admin/users", label: "Users", icon: Users },
      { to: "/admin/plans", label: "Plans", icon: ListChecks },
    ],
  },
  {
    label: "Monitoring",
    items: [
      { to: "/admin/usage", label: "Usage & AI", icon: BarChart3 },
      { to: "/admin/system", label: "System status", icon: Activity },
      { to: "/admin/audit-log", label: "Audit log", icon: ScrollText },
      { to: "/admin/security", label: "Security", icon: ShieldCheck },
      { to: "/admin/settings", label: "Settings", icon: Settings },
    ],
  },
];

const THEME_KEY = "finsight.adminTheme";
type AdminTheme = "light" | "dark";

function readAdminTheme(): AdminTheme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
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
      <MfaGate>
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
  const [supportUnread, setSupportUnread] = useState(0);
  const [supportRevision, setSupportRevision] = useState(0);
  const refreshSupport = useCallback(() => setSupportRevision((n) => n + 1), []);
  const [menuOpen, setMenuOpen] = useState(false);
  const content = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let live = true;
    adminApi.supportSummary().then((summary) => live && setSupportUnread(summary.unread), () => undefined);
    return () => {
      live = false;
    };
  }, [pathname, supportRevision]);

  function closeMenu() {
    if (!menuOpen) return;
    setMenuOpen(false);
    content.current?.focus();
  }

  const ThemeIcon = theme === "dark" ? Sun : Moon;
  return (
    <div className="admin-shell">
      <a href="#admin-content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-paper focus:p-3">
        Skip to content
      </a>
      <aside
        className="admin-rail"
        onKeyDown={(event) => {
          if (event.key === "Escape" && menuOpen) {
            setMenuOpen(false);
            menuButton.current?.focus();
          }
        }}
      >
        <AdminBrand>
          <div className="ml-auto flex items-center">
            <button
              type="button"
              onClick={onThemeChange}
              className="admin-rail-button"
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >
              <ThemeIcon size={17} aria-hidden />
            </button>
            <button
              ref={menuButton}
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              className="admin-menu-toggle admin-rail-button"
              aria-controls="admin-rail-content"
              aria-expanded={menuOpen}
            >
              <Menu size={17} aria-hidden />
              Menu
            </button>
          </div>
        </AdminBrand>
        <div id="admin-rail-content" className="admin-rail-body" data-open={menuOpen}>
          <nav aria-label="Admin" className="admin-nav">
            {NAV.map((group) => (
              <div key={group.label}>
                <p className="admin-nav-label">{group.label}</p>
                <ul>
                  {group.items.map(({ to, label, icon: Icon }) => (
                    <li key={to}>
                      <NavLink to={to} end={to === "/admin"} className="admin-nav-link" onClick={closeMenu}>
                        <Icon aria-hidden />
                        {label}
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
            <NavLink to="/admin/account" className="admin-account-link" onClick={closeMenu}>
              My account
              <span className="block truncate">{profile ? fullName(profile) : ""}</span>
            </NavLink>
            <button type="button" onClick={() => void logout()} className="admin-rail-button mt-1">
              <LogOut aria-hidden size={16} /> Sign out
            </button>
          </div>
        </div>
      </aside>
      <main id="admin-content" ref={content} tabIndex={-1} className="admin-content">
        <Routes>
          <Route index element={<AdminOverviewPage supportUnread={supportUnread} />} />
          <Route path="users" element={<AdminUsersPage />} />
          <Route path="audit-log" element={<AdminAuditPage />} />
          <Route path="system" element={<AdminSystemPage />} />
          <Route path="usage" element={<AdminUsagePage />} />
          <Route path="support" element={<AdminSupportPage onUnreadChanged={refreshSupport} />} />
          <Route path="security" element={<AdminSecurityPage />} />
          <Route path="payments" element={<AdminPaymentsPage />} />
          <Route path="plans" element={<AdminPlansPage />} />
          <Route path="settings" element={<AdminSettingsPage />} />
          <Route path="account" element={<AdminAccountPage />} />
          <Route path="*" element={<Navigate to="/admin" replace />} />
        </Routes>
      </main>
    </div>
  );
}
