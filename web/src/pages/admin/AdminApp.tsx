import { useEffect, useState, type ReactNode } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { Activity, BarChart3, LayoutDashboard, LifeBuoy, ListChecks, LogOut, ReceiptText, ScrollText, Settings, ShieldCheck, Users } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { MfaGate } from "./MfaGate";
import { adminApi, fullName } from "./adminApi";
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

const NAV = [
  { to: "/admin", label: "Overview", icon: LayoutDashboard, end: true },
  { to: "/admin/users", label: "Users", icon: Users },
  { to: "/admin/payments", label: "Payments", icon: ReceiptText },
  { to: "/admin/support", label: "Support", icon: LifeBuoy },
  { to: "/admin/plans", label: "Plans", icon: ListChecks },
  { to: "/admin/usage", label: "Usage & AI", icon: BarChart3 },
  { to: "/admin/audit-log", label: "Audit log", icon: ScrollText },
  { to: "/admin/system", label: "System status", icon: Activity },
  { to: "/admin/security", label: "Security", icon: ShieldCheck },
  { to: "/admin/settings", label: "Settings", icon: Settings },
];

/**
 * The administrator portal: its own layout, outside the owner app's providers,
 * so no admin screen can reach an owner's business data even by accident. The
 * role check here only decides what to render; every admin request is checked
 * again on the server.
 */
export function AdminApp() {
  const { profile } = useAuth();
  if (profile?.role !== "ADMIN") return <Navigate to="/dashboard" replace />;
  return (
    <MfaGate>
      <AdminLayout>
        <Routes>
          <Route index element={<AdminOverviewPage />} />
          <Route path="users" element={<AdminUsersPage />} />
          <Route path="audit-log" element={<AdminAuditPage />} />
          <Route path="system" element={<AdminSystemPage />} />
          <Route path="usage" element={<AdminUsagePage />} />
          <Route path="support" element={<AdminSupportPage />} />
          <Route path="security" element={<AdminSecurityPage />} />
          <Route path="payments" element={<AdminPaymentsPage />} />
          <Route path="plans" element={<AdminPlansPage />} />
          <Route path="settings" element={<AdminSettingsPage />} />
          <Route path="account" element={<AdminAccountPage />} />
          <Route path="*" element={<Navigate to="/admin" replace />} />
        </Routes>
      </AdminLayout>
    </MfaGate>
  );
}

function AdminLayout({ children }: { children: ReactNode }) {
  const { profile, logout } = useAuth();
  // Owner messages nobody has opened yet, refreshed on each page change.
  const { pathname } = useLocation();
  const [supportUnread, setSupportUnread] = useState(0);
  useEffect(() => {
    let live = true;
    adminApi.supportSummary().then((summary) => live && setSupportUnread(summary.unread), () => undefined);
    return () => {
      live = false;
    };
  }, [pathname]);
  const navItem = ({ isActive }: { isActive: boolean }) =>
    `flex min-h-tap shrink-0 items-center gap-2.5 rounded-lg px-3 text-sm font-semibold transition-colors duration-150 ease-shell focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
      isActive ? "bg-white text-brand-900" : "text-brand-50 hover:bg-white/10"
    }`;
  return (
    <div className="min-h-screen bg-paper-50 md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="flex flex-col bg-brand-900 text-brand-50 md:sticky md:top-0 md:h-screen">
        <div className="flex items-center gap-2 px-5 pb-2 pt-4 md:pb-4 md:pt-6">
          <span className="font-wordmark text-lg font-extrabold text-white">FinSight</span>
          <span className="rounded bg-white/15 px-1.5 py-0.5 text-xs font-bold text-white">Admin</span>
        </div>
        <nav aria-label="Admin" className="flex gap-1 overflow-x-auto px-3 pb-3 md:flex-col md:overflow-visible md:pb-0">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={navItem}>
              <Icon aria-hidden className="h-4 w-4" />
              {label}
              {to === "/admin/support" && supportUnread > 0 ? (
                <span className="ml-auto rounded-full bg-tone-brand px-1.5 text-xs font-bold text-white">
                  {supportUnread}
                  <span className="sr-only"> unread</span>
                </span>
              ) : null}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto border-t border-white/15 px-5 py-4 text-sm">
          <NavLink to="/admin/account" className="block rounded-lg hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
            <span className="block font-bold text-white">{profile ? fullName(profile) : ""}</span>
            <span className="block truncate text-brand-100">{profile?.email}</span>
            <span className="block text-xs text-brand-100">My account</span>
          </NavLink>
          <button type="button" onClick={() => void logout()} className="mt-3 flex min-h-tap items-center gap-2 font-semibold text-white hover:underline">
            <LogOut aria-hidden className="h-4 w-4" /> Sign out
          </button>
        </div>
      </aside>
      <main className="min-w-0 px-4 py-6 sm:px-8">{children}</main>
    </div>
  );
}

export function AdminPageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="mb-5">
      <h1 className="text-2xl font-bold text-ink-900">{title}</h1>
      {children ? <p className="mt-1 max-w-3xl text-sm text-ink-500">{children}</p> : null}
    </header>
  );
}

const STATUS_STYLE: Record<string, string> = {
  ACTIVE: "bg-tint-brand text-tone-brand ring-edge-brand",
  SUSPENDED: "bg-tint-danger text-tone-danger ring-edge-danger",
  PENDING_VERIFICATION: "bg-tint-neutral text-tone-neutral ring-edge-neutral",
  DELETION_PENDING: "bg-tint-accent text-tone-accent ring-edge-accent",
  // payments
  PENDING: "bg-tint-accent text-tone-accent ring-edge-accent",
  APPROVED: "bg-tint-brand text-tone-brand ring-edge-brand",
  REJECTED: "bg-tint-danger text-tone-danger ring-edge-danger",
};

export function StatusChip({ status, label }: { status: string; label: string }) {
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-bold ring-1 ring-inset ${STATUS_STYLE[status] ?? STATUS_STYLE.PENDING_VERIFICATION}`}>
      {label}
    </span>
  );
}

/** Loading, error and retry for a section, so each page states them the same way. */
export function LoadState({ loading, error, onRetry }: { loading: boolean; error: string | null; onRetry: () => void }) {
  if (error) {
    return (
      <div role="alert" className="rounded-xl border border-edge-danger bg-tint-danger p-4 text-sm text-tone-danger">
        {error}{" "}
        <button type="button" onClick={onRetry} className="min-h-tap font-bold underline">
          Try again
        </button>
      </div>
    );
  }
  if (loading) {
    return (
      <div role="status" aria-busy="true" className="space-y-3">
        <span className="sr-only">Loading…</span>
        <div className="skeleton h-20 w-full" />
        <div className="skeleton h-40 w-full" />
      </div>
    );
  }
  return null;
}
