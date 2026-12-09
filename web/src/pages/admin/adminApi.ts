import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { getErrorMessage } from "../../lib/errors";

export type AccountStatus = "PENDING_VERIFICATION" | "ACTIVE" | "SUSPENDED" | "DELETION_PENDING";

export interface AdminActor {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
}

export interface AuditEntry {
  id: number;
  actorId: number | null;
  actor: AdminActor | null;
  action: string;
  targetType: string;
  targetId: string;
  reason: string;
  requestId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: string;
}

export interface AdminAccount {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
  status: AccountStatus;
  role: "OWNER" | "ADMIN";
  createdAt: string;
  businessProfileCount: number;
}

export interface AdminAccountDetail extends AdminAccount {
  signInMethods: string[] | null;
  history: AuditEntry[];
}

export interface AdminOverview {
  totalAccounts: number;
  statusCounts: Record<AccountStatus, number>;
  admins: number;
  weeklySignUps: { weekStart: string; count: number }[];
  recentActions: AuditEntry[];
}

export interface AdminSystem {
  database: "ok" | "unavailable";
  uptimeSeconds: number;
  checkedAt: string;
  queues: Record<string, number | null> | null;
}

export interface AdminMember {
  id: number;
  firstName: string;
  lastName: string;
  email: string;
  status: AccountStatus;
  createdAt: string;
  totpFactors: number | null;
}

export const adminApi = {
  overview: () => api.get<AdminOverview>("/admin/overview").then((r) => r.data),
  users: (params: { q?: string; status?: string; sort?: string; cursor?: number }) =>
    api.get<{ users: AdminAccount[]; nextCursor: number | null }>("/admin/users", { params }).then((r) => r.data),
  user: (id: number) => api.get<AdminAccountDetail>(`/admin/users/${id}`).then((r) => r.data),
  setStatus: (id: number, status: "ACTIVE" | "SUSPENDED", reason: string) =>
    api.patch<AdminAccountDetail>(`/admin/users/${id}/status`, { status, reason }).then((r) => r.data),
  auditLog: (params: { action?: string; q?: string; cursor?: number }) =>
    api.get<{ entries: AuditEntry[]; nextCursor: number | null }>("/admin/audit-log", { params }).then((r) => r.data),
  system: () => api.get<AdminSystem>("/admin/system").then((r) => r.data),
  admins: () => api.get<{ admins: AdminMember[] }>("/admin/admins").then((r) => r.data.admins),
};

/** Loads once per `key` change; `reload` fetches again. */
export function useAdminData<T>(load: () => Promise<T>, key: string) {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: string | null; loading: boolean }>({
    key: null,
    data: null,
    error: null,
    loading: true,
  });
  const [tick, setTick] = useState(0);
  // `key` names what `load` depends on, so the latest `load` is read from a ref.
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  useEffect(() => {
    let live = true;
    setState((prev) => ({ ...prev, loading: true, error: null }));
    latest.current().then(
      (data) => live && setState({ key, data, error: null, loading: false }),
      (err: unknown) => live && setState({ key, data: null, error: getErrorMessage(err), loading: false }),
    );
    return () => {
      live = false;
    };
  }, [key, tick]);
  // Data from an earlier key is never returned, so a cursor from one filter can't page another.
  const current = state.key === key;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    loading: state.loading || !current,
    reload: () => setTick((n) => n + 1),
  };
}

export const STATUS_LABEL: Record<AccountStatus, string> = {
  PENDING_VERIFICATION: "Unconfirmed",
  ACTIVE: "Active",
  SUSPENDED: "Suspended",
  DELETION_PENDING: "Being deleted",
};

export const ACTION_LABEL: Record<string, string> = {
  "user.status_changed": "Changed account status",
  "user.role_changed": "Changed role",
};

export function fullName(person: { firstName: string; lastName: string }) {
  return `${person.firstName} ${person.lastName}`.trim();
}

export function formatWhen(iso: string) {
  return new Date(iso).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });
}

/** "ACTIVE → SUSPENDED" for a status change, the role pair for a role change. */
export function describeChange(entry: AuditEntry) {
  const field = entry.before && "status" in entry.before ? "status" : "role";
  const from = entry.before?.[field];
  const to = entry.after?.[field];
  const label = (value: unknown) =>
    field === "status" ? (STATUS_LABEL[value as AccountStatus] ?? String(value)) : String(value).toLowerCase();
  return from !== undefined && to !== undefined ? `${label(from)} to ${label(to)}` : "";
}
