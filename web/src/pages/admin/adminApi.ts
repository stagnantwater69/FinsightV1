import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { getErrorMessage } from "../../lib/errors";
import { cachedApiGet } from "../../lib/serverStateApi";
import type { AdminSnapshotRequest } from "./useAdminSnapshot";
import type { LimitedFeature, PaymentChannel, PaymentStatus, PlanAllowance, PlanCode, SupportStatus, SupportTicketDetail, SupportTicketSummary, UsageFeature } from "../../lib/types";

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
  subscriptions: { pendingPayments: number; expiringSoon: number; ownersAtLimit: number };
}

export interface AdminSupportSummary {
  open: number;
  unread: number;
}

function adminSnapshot<T>(url: string, request?: AdminSnapshotRequest) {
  return cachedApiGet<T>(url, { signal: request?.signal }, { businessProfileId: null }, {
    force: request?.force,
    staleTimeMs: 15_000,
    cacheTimeMs: 60_000,
  }).then((response) => response.data);
}

export interface AdminPayment {
  id: number;
  userId: number;
  user: AdminActor;
  channel: PaymentChannel;
  reference: string;
  amountCentavos: number;
  /** The Plus price when it was sent. */
  priceCentavos: number;
  periodDays: number;
  /** YYYY-MM-DD. */
  paidOn: string;
  status: PaymentStatus;
  rejectReason: string | null;
  reviewerId: number | null;
  createdAt: string;
  decidedAt: string | null;
  proofPurgedAt: string | null;
  hasProof: boolean;
}

export interface AdminPaymentDetail extends AdminPayment {
  reviewer: AdminActor | null;
  ownerPlan: { plan: PlanCode; endsAt: string | null };
  history: AuditEntry[];
}

export interface ApprovalChecks {
  reference: boolean;
  amount: boolean;
  recipient: boolean;
  date: boolean;
}

export interface AdminPlanUsage {
  plan: PlanCode;
  endsAt: string | null;
  lapsedAt: string | null;
  cycle: { start: string; resetsAt: string };
  features: { feature: UsageFeature; used: number; limit: number }[];
  businessProfiles: { used: number; limit: number };
  payments: AdminPayment[];
}

export interface AdminPlans {
  provisional: boolean;
  cycleTimezone: string;
  plus: { priceCentavos: number; periodDays: number };
  limits: { FREE: PlanAllowance; PLUS: PlanAllowance };
}

export interface AdminSettings {
  paymentAccounts: Record<PaymentChannel, { name: string; number: string } | null>;
  proofRetentionDays: number;
  proofLinkMinutes: number;
  stepUpMinutes: number;
  reminderDays: number[];
  /** The QR image owners scan to pay, per account. */
  paymentQr: Record<PaymentChannel, { image: string; updatedAt: string } | null>;
}

export type { LimitedFeature };

export interface AdminSystem {
  database: "ok" | "unavailable";
  uptimeSeconds: number;
  checkedAt: string;
  queues: Record<string, number | null> | null;
  /** Queues whose oldest waiting job is past its limit; label matches the System page row. */
  queueWarnings: { queue: string; label: string; ageSeconds: number; limitSeconds: number }[];
  /** Null when the database could not be read. */
  workers: { name: string; startedAt: string; beatAt: string; stale: boolean }[] | null;
}

export interface AdminSecurityEvents {
  since: string;
  counts: { event: string; count: number }[];
}

export interface AdminUsage {
  cycle: { start: string; resetsAt: string; timezone: string };
  features: {
    feature: UsageFeature;
    used: number;
    reserved: number;
    ownersAtLimit: number;
    estimate: { lowCentavos: number; highCentavos: number } | null;
  }[];
  providerBudgets: {
    provider: string;
    unitType: string;
    cycleStart: string;
    cycleEnd: string;
    usedUnits: number;
    reservedUnits: number;
    limitUnits: number;
  }[];
}

export type GeminiUsageFeature = "RECEIPT_SCAN" | "CHAT" | "CHAT_LOOKUP" | "CATEGORY_SUGGESTION" | "PURCHASE_REVIEW";

export interface GeminiTokenTotals {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  calls: number;
}

export interface GeminiUsage {
  daily: { date: string; features: (GeminiTokenTotals & { feature: GeminiUsageFeature })[] }[];
  monthlyByModel: (GeminiTokenTotals & { model: string; estimatedCostCentavos: GeminiCostEstimate })[];
  estimatedCostCentavos: GeminiCostEstimate;
}

export type GeminiCostEstimate = { low: number; high: number } | null;

type SupportOwner = { id: number; firstName: string; lastName: string; email: string };
export type AdminSupportTicket = SupportTicketSummary & { user: SupportOwner };
export type AdminSupportDetail = SupportTicketDetail & { user: SupportOwner };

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
  overview: (request?: AdminSnapshotRequest) => adminSnapshot<AdminOverview>("/admin/overview", request),
  users: (params: { q?: string; status?: string; sort?: string; cursor?: number }) =>
    api.get<{ users: AdminAccount[]; nextCursor: number | null }>("/admin/users", { params }).then((r) => r.data),
  user: (id: number) => api.get<AdminAccountDetail>(`/admin/users/${id}`).then((r) => r.data),
  setStatus: (id: number, status: "ACTIVE" | "SUSPENDED", reason: string) =>
    api.patch<AdminAccountDetail>(`/admin/users/${id}/status`, { status, reason }).then((r) => r.data),
  auditLog: (params: { action?: string; q?: string; cursor?: number }) =>
    api.get<{ entries: AuditEntry[]; nextCursor: number | null }>("/admin/audit-log", { params }).then((r) => r.data),
  system: () => api.get<AdminSystem>("/admin/system").then((r) => r.data),
  usage: () => api.get<AdminUsage>("/admin/usage").then((r) => r.data),
  geminiUsage: () => api.get<GeminiUsage>("/admin/usage/ai").then((r) => r.data),
  securityEvents: () => api.get<AdminSecurityEvents>("/admin/security/events").then((r) => r.data),
  admins: () => api.get<{ admins: AdminMember[] }>("/admin/admins").then((r) => r.data.admins),
  payments: (params: { status: PaymentStatus; cursor?: number }) =>
    api.get<{ payments: AdminPayment[]; nextCursor: number | null }>("/admin/payments", { params }).then((r) => r.data),
  payment: (id: number) => api.get<AdminPaymentDetail>(`/admin/payments/${id}`).then((r) => r.data),
  proofUrl: (id: number) => api.post<{ url: string }>(`/admin/payments/${id}/proof-url`).then((r) => r.data.url),
  approve: (id: number, checks: ApprovalChecks) =>
    api.post<AdminPaymentDetail>(`/admin/payments/${id}/approve`, { checks }).then((r) => r.data),
  reject: (id: number, reason: string) =>
    api.post<AdminPaymentDetail>(`/admin/payments/${id}/reject`, { reason }).then((r) => r.data),
  userPlan: (id: number) => api.get<AdminPlanUsage>(`/admin/users/${id}/plan`).then((r) => r.data),
  adjustPlus: (id: number, endsAt: string, reason: string) =>
    api.patch<AdminPlanUsage>(`/admin/users/${id}/subscription`, { endsAt, reason }).then((r) => r.data),
  plans: () => api.get<AdminPlans>("/admin/plans").then((r) => r.data),
  settings: () => api.get<AdminSettings>("/admin/settings").then((r) => r.data),
  setPaymentQr: (channel: PaymentChannel, file: File) => {
    const form = new FormData();
    form.append("qr", file);
    return api.put<AdminSettings["paymentQr"]>(`/admin/payment-qr/${channel}`, form).then((r) => r.data);
  },
  removePaymentQr: (channel: PaymentChannel) =>
    api.delete<AdminSettings["paymentQr"]>(`/admin/payment-qr/${channel}`).then((r) => r.data),
  supportSummary: (request?: AdminSnapshotRequest) => adminSnapshot<AdminSupportSummary>("/admin/support/summary", request),
  supportTickets: (params: { status?: SupportStatus; cursor?: number }) =>
    api.get<{ tickets: AdminSupportTicket[]; nextCursor: number | null }>("/admin/support/tickets", { params }).then((r) => r.data),
  supportTicket: (id: number) => api.get<AdminSupportDetail>(`/admin/support/tickets/${id}`).then((r) => r.data),
  supportReply: (id: number, body: string) =>
    api.post<AdminSupportDetail>(`/admin/support/tickets/${id}/messages`, { body }).then((r) => r.data),
  supportStatus: (id: number, status: SupportStatus) =>
    api.patch<AdminSupportDetail>(`/admin/support/tickets/${id}/status`, { status }).then((r) => r.data),
  supportRead: (id: number, upTo: number) => api.post(`/admin/support/tickets/${id}/read`, { upTo }),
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
  const reload = useCallback(() => setTick((n) => n + 1), []);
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
    reload,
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
  "payment.approved": "Approved a payment",
  "payment.rejected": "Rejected a payment",
  "payment.proof_viewed": "Opened a payment proof",
  "subscription.adjusted": "Changed a Plus end date",
  "subscription.cancelled": "Cancelled a Plus period",
  "support.replied": "Replied to a support request",
  "support.resolved": "Resolved a support request",
  "support.reopened": "Reopened a support request",
};

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  PENDING: "Waiting",
  APPROVED: "Approved",
  REJECTED: "Rejected",
};

export const CHANNEL_LABEL: Record<PaymentChannel, string> = { GOTYME: "GoTyme", MAYA: "Maya" };

/** A Manila calendar date, for paid-on dates and Plus end dates. */
export function formatDay(iso: string) {
  return new Date(iso.length === 10 ? `${iso}T00:00:00+08:00` : iso).toLocaleDateString("en-PH", {
    timeZone: "Asia/Manila",
    dateStyle: "medium",
  });
}

export function fullName(person: { firstName: string; lastName: string }) {
  return `${person.firstName} ${person.lastName}`.trim();
}

export function formatWhen(iso: string) {
  return new Date(iso).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });
}

/** "ACTIVE → SUSPENDED" for a status change, the role pair for a role change. */
export function describeChange(entry: AuditEntry) {
  if (entry.after && "plusEndsAt" in entry.after) {
    const end = entry.after.plusEndsAt;
    return typeof end === "string" ? `Plus until ${formatDay(end)}` : "";
  }
  if (entry.targetType === "payment") return "";
  const field = entry.before && "status" in entry.before ? "status" : "role";
  const from = entry.before?.[field];
  const to = entry.after?.[field];
  const label = (value: unknown) =>
    field === "status" ? (STATUS_LABEL[value as AccountStatus] ?? String(value)) : String(value).toLowerCase();
  return from !== undefined && to !== undefined ? `${label(from)} to ${label(to)}` : "";
}
