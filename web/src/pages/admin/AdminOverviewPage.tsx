import { useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, LifeBuoy, ReceiptText, RefreshCw, Users, type LucideIcon } from "lucide-react";
import { createSearchParams, Link, useSearchParams } from "react-router-dom";
import { SelectInput, TextInput } from "../../components/Field";
import { SkeletonLine } from "../../components/Skeleton";
import { AuditList } from "./AdminAuditList";
import { AdminPageHeader, LoadState } from "./AdminPageParts";
import { ACTION_LABEL, adminApi, fullName, STATUS_LABEL, type AccountStatus, type AdminOverview, type AdminSupportSummary, type AuditEntry } from "./adminApi";
import { useAdminSnapshot, type AdminSnapshot } from "./useAdminSnapshot";

const counts = new Intl.NumberFormat("en-PH");
const percentages = new Intl.NumberFormat("en-PH", { style: "percent", maximumFractionDigits: 1 });
const weekLabel = new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric" });
const statusRows: { status: AccountStatus; color: string }[] = [
  { status: "ACTIVE", color: "rgb(var(--overview-plot))" },
  { status: "PENDING_VERIFICATION", color: "rgb(var(--ink-400))" },
  { status: "SUSPENDED", color: "rgb(var(--tone-danger))" },
  { status: "DELETION_PENDING", color: "rgb(var(--tone-accent))" },
];

export function AdminOverviewPage({ support }: { support: AdminSnapshot<AdminSupportSummary> }) {
  const { data, loading, error, reload } = useAdminSnapshot("/admin/overview", adminApi.overview);
  const initiallyLoading = loading && !data;
  const refreshing = loading || support.loading;

  return (
    <div className="admin-overview">
      <div className="admin-overview-header">
        <AdminPageHeader title="Overview">Account activity, review queues, and recent admin actions.</AdminPageHeader>
        <button type="button" className="admin-overview-action" disabled={refreshing} onClick={() => { reload(); support.reload(); }}>
          <RefreshCw size={15} aria-hidden />{refreshing && data ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <span className="sr-only" role="status">{initiallyLoading || (support.loading && !support.data) ? "Loading overview…" : refreshing ? "Refreshing overview…" : ""}</span>

      <LoadState loading={false} error={error} onRetry={reload} />

      <ul className="admin-metric-list" aria-label="Account and review totals">
        <MetricLink to="/admin/users" label="All accounts" action="Manage accounts" count={data?.totalAccounts} icon={Users} loading={loading} featured
          detail={data ? `${counts.format(data.statusCounts.ACTIVE)} active` : undefined} />
        <MetricLink to="/admin/payments" label="Payments to review" action="Review payments" count={data?.subscriptions.pendingPayments} icon={ReceiptText} loading={loading} attention={!error}
          detail={data ? data.subscriptions.pendingPayments === 0 ? "Queue clear" : "Plus payment proofs" : undefined} />
        <MetricLink to="/admin/support" label="Unread support messages" action="Support inbox" count={support.data?.unread} icon={LifeBuoy} loading={support.loading} attention={!support.error}
          detail={support.data ? `${counts.format(support.data.open)} open ${support.data.open === 1 ? "request" : "requests"}` : undefined} />
      </ul>
      {support.error ? (
        <div className="admin-review-error">
          <p role="alert">Couldn’t refresh the support count.</p>
          <button type="button" className="tap-inline font-semibold text-brand-700 hover:underline" onClick={support.reload}>Retry support count</button>
        </div>
      ) : null}

      <div className="admin-overview-grid">
        <section aria-labelledby="accounts-heading" className="admin-panel admin-accounts-panel">
          <div className="admin-overview-section-head">
            <h2 id="accounts-heading">Account status</h2>
          </div>
          <ul className="admin-account-statuses">
            {statusRows.map(({ status, color }) => {
              const count = data?.statusCounts[status];
              const share = data?.totalAccounts ? (count ?? 0) / data.totalAccounts : 0;
              return (
                <li key={status}>
                  <Link to={`/admin/users?status=${status}`} className="admin-account-status">
                    <span className="admin-account-status-label"><span className="admin-account-key" style={{ backgroundColor: color }} aria-hidden />{STATUS_LABEL[status]}</span>
                    {count !== undefined ? (
                      <span className="admin-account-status-values">
                        <span className="admin-account-status-count figure">{counts.format(count)}</span>
                        {data?.totalAccounts ? <span className="admin-account-share figure">{share > 0 && share < 0.001 ? "<0.1%" : percentages.format(share)}<span className="sr-only"> of all accounts</span></span> : null}
                      </span>
                    ) : loading ? <SkeletonLine className="h-5 w-8" /> : <span className="admin-queue-unavailable">Unavailable</span>}
                    <span className="admin-account-meter" aria-hidden><span style={{ backgroundColor: color, width: `${share * 100}%` }} /></span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {data ? <p className="admin-account-admins text-xs text-ink-600">{counts.format(data.admins)} {data.admins === 1 ? "administrator" : "administrators"}</p> : initiallyLoading ? (
            <div className="admin-account-admins"><SkeletonLine className="h-4 w-24" /></div>
          ) : null}
        </section>

        <SignupChart weeks={data?.weeklySignUps} loading={initiallyLoading} />

        <RecentActivity entries={data?.recentActions} loading={initiallyLoading} />

        <section aria-labelledby="subscriptions-heading" className="admin-panel admin-subscriptions-panel">
          <div className="admin-overview-section-head">
            <h2 id="subscriptions-heading">Subscriptions</h2>
            <SectionLink to="/admin/plans">View plans</SectionLink>
          </div>
          <dl className="admin-subscription-stats">
            <QueueStat value={data?.subscriptions.expiringSoon} loading={loading} label="Plus subscriptions ending within 7 days" />
            <QueueStat value={data?.subscriptions.ownersAtLimit} loading={loading} label="Owners at a monthly limit" />
          </dl>
        </section>
      </div>
    </div>
  );
}

function RecentActivity({ entries, loading }: { entries?: AuditEntry[]; loading: boolean }) {
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [params, setParams] = useSearchParams();
  const action = (params.get("action") ?? "").slice(0, 60);
  const search = query.trim().toLowerCase();
  const filtered = Boolean(action || search);
  const actionTypes = [...new Set([action, ...(entries ?? []).map((entry) => entry.action)])].filter(Boolean);
  const matches = entries?.filter((entry) => {
    if (action && entry.action !== action) return false;
    if (!search) return true;
    const actor = entry.actor ? fullName(entry.actor) : entry.actorId === null ? "Server console" : `Admin #${entry.actorId}`;
    return [ACTION_LABEL[entry.action] ?? entry.action, entry.reason, actor, entry.targetId, entry.requestId]
      .join(" ").toLowerCase().includes(search);
  });
  const auditPath = action ? `/admin/audit-log?${createSearchParams({ action })}` : "/admin/audit-log";

  function setAction(value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set("action", value);
    else next.delete("action");
    setParams(next, { replace: true });
  }

  return (
    <section aria-labelledby="recent-actions-heading" className="admin-panel admin-audit-overview">
      <div className="admin-overview-section-head admin-audit-header">
        <h2 id="recent-actions-heading">Recent admin actions</h2>
        {entries && (entries.length > 0 || query || action) ? (
          <div className="admin-audit-tools" role="group" aria-label="Recent action filters">
            <TextInput ref={searchInput} type="search" aria-label="Search recent actions" placeholder="Search action, admin, or ID" value={query} onChange={(event) => setQuery(event.target.value)} />
            <SelectInput aria-label="Action type" value={action} onChange={(event) => setAction(event.target.value)}>
              <option value="">All action types</option>
              {actionTypes.map((type) => <option key={type} value={type}>{Object.hasOwn(ACTION_LABEL, type) ? ACTION_LABEL[type] : type}</option>)}
            </SelectInput>
          </div>
        ) : null}
      </div>
      <div aria-busy={loading} className="admin-audit-overview-list">
        {loading || matches?.length ? (
          <div className="admin-audit-ledger-heading" aria-hidden="true">
            <span>Action</span>
            <span>Reason</span>
            <div className="admin-audit-byline">
              <span>Admin</span>
              <span>Date and time</span>
            </div>
          </div>
        ) : null}
        {matches ? <AuditList entries={matches} empty={filtered && entries?.length ? "No recent actions match these filters." : "No admin actions recorded."} /> : loading ? (
          <OverviewAuditSkeleton />
        ) : <p className="py-5 text-sm text-ink-600">Recent actions unavailable.</p>}
      </div>
      <div className="admin-audit-footer">
        {entries && entries.length > 0 ? (
          <p role="status" className="admin-audit-count">
            {filtered ? `${counts.format(matches?.length ?? 0)} of ${counts.format(entries.length)} recent actions` : `Latest ${counts.format(entries.length)} ${entries.length === 1 ? "action" : "actions"}`}
          </p>
        ) : null}
        {entries && (query || action) ? (
          <button type="button" className="admin-overview-action" onClick={() => {
            searchInput.current?.focus();
            setQuery("");
            setAction("");
          }}>Clear filters</button>
        ) : null}
        <SectionLink to={auditPath}>Full audit log</SectionLink>
      </div>
    </section>
  );
}

function SectionLink({ to, children }: { to: string; children: string }) {
  return <Link to={to} className="admin-overview-action">
    {children}<ArrowUpRight size={15} aria-hidden />
  </Link>;
}

function MetricLink({ to, label, action, count, detail, icon: Icon, loading, attention, featured }: {
  to: string; label: string; action: string; count?: number; detail?: string; icon: LucideIcon; loading: boolean; attention?: boolean; featured?: boolean;
}) {
  return (
    <li className="admin-panel admin-metric" data-featured={featured}>
      <Link to={to} className="admin-metric-link" data-waiting={Boolean(attention && count)}>
        <span className="admin-metric-label">
          <Icon size={17} aria-hidden="true" />
          {label}
        </span>
        <span className="admin-metric-value">
          {count === undefined ? loading ? <SkeletonLine className="admin-metric-skeleton" /> : (
            <span className="admin-queue-unavailable">Unavailable</span>
          ) : <span className="admin-metric-count figure">{counts.format(count)}</span>}
          {detail ? <span className="admin-metric-detail">{detail}</span> : null}
        </span>
        <span className="admin-metric-footer">{action}<ArrowRight size={16} aria-hidden /></span>
      </Link>
    </li>
  );
}

function QueueStat({ value, loading, label }: { value?: number; loading: boolean; label: string }) {
  return (
    <div className="admin-queue-stat">
      <dt>{label}</dt>
      <dd>
        {value !== undefined ? <span className="admin-queue-stat-value figure">{counts.format(value)}</span> : loading ? <SkeletonLine className="h-5 w-6" /> : <span className="admin-queue-unavailable">Unavailable</span>}
      </dd>
    </div>
  );
}

function SignupChart({ weeks, loading }: { weeks?: AdminOverview["weeklySignUps"]; loading: boolean }) {
  const [range, setRange] = useState<4 | 8>(8);
  const [selectedWeek, setSelectedWeek] = useState<string | null>(null);
  const visibleWeeks = weeks?.slice(-range) ?? [];
  const selectedIndex = visibleWeeks.findIndex((week) => week.weekStart === selectedWeek);
  const currentIndex = selectedIndex < 0 ? visibleWeeks.length - 1 : selectedIndex;
  const current = visibleWeeks[currentIndex];
  const total = visibleWeeks.reduce((sum, week) => sum + week.count, 0);
  const half = Math.max(1, Math.ceil(Math.max(0, ...visibleWeeks.map((week) => week.count)) / 2));
  return (
    <section aria-labelledby="signups-heading" aria-busy={loading} className="admin-panel admin-signups-panel">
      <div className="admin-overview-section-head admin-signups-head">
        <div>
          <h2 id="signups-heading">New accounts per week</h2>
          {current ? <p className="admin-signup-total figure">{counts.format(total)}</p> : loading ? <SkeletonLine className="mt-2 h-7 w-16" /> : null}
          <p className="admin-chart-period">Sign-ups in the last {current ? visibleWeeks.length : range} weeks</p>
        </div>
        {weeks && weeks.length > 4 ? (
          <div className="admin-chart-range" role="group" aria-label="Sign-up chart range">
            {([4, 8] as const).map((size) => (
              <button key={size} type="button" aria-pressed={range === size} onClick={() => { setRange(size); setSelectedWeek(null); }}>{size} weeks</button>
            ))}
          </div>
        ) : null}
      </div>
      {current ? (
        <div className="admin-signup-plot">
          <div className="admin-signup-axis" aria-hidden><span>{counts.format(half * 2)}</span><span>{counts.format(half)}</span><span>0</span></div>
          <ol aria-label="Weekly sign-up counts, oldest first" className="admin-signup-chart" style={{ gridTemplateColumns: `repeat(${visibleWeeks.length}, minmax(0, 1fr))` }}>
            {visibleWeeks.map((week, index) => (
              <li key={week.weekStart} className="admin-signup-week" data-selected={index === currentIndex} onPointerEnter={() => setSelectedWeek(week.weekStart)}>
                <span className="admin-signup-column">
                  <span className="sr-only">{counts.format(week.count)} sign-ups</span>
                  <span aria-hidden className="admin-signup-bar" style={{ height: `${week.count / (half * 2) * 100}%` }} />
                </span>
                <time className="admin-signup-date" dateTime={week.weekStart}>
                  {weekLabel.formatToParts(new Date(week.weekStart)).map(({ type, value }) => type === "literal" ? value : <span key={type}>{value}</span>)}
                </time>
              </li>
            ))}
          </ol>
          <div className="admin-signup-readout">
            <p aria-live="polite">Week of {weekLabel.format(new Date(current.weekStart))} <strong className="figure">{counts.format(current.count)} {current.count === 1 ? "sign-up" : "sign-ups"}</strong></p>
            <div>
              <button type="button" className="admin-overview-action" aria-label="Previous week" disabled={currentIndex <= 0} onClick={() => setSelectedWeek(visibleWeeks[currentIndex - 1].weekStart)}><ChevronLeft size={16} aria-hidden /></button>
              <button type="button" className="admin-overview-action" aria-label="Next week" disabled={currentIndex >= visibleWeeks.length - 1} onClick={() => setSelectedWeek(visibleWeeks[currentIndex + 1].weekStart)}><ChevronRight size={16} aria-hidden /></button>
            </div>
          </div>
        </div>
      ) : loading ? <SignupChartSkeleton /> : <p className="admin-signup-empty">{weeks ? "No sign-ups recorded." : "Sign-up totals unavailable."}</p>}
    </section>
  );
}

function SignupChartSkeleton() {
  return (
    <div className="admin-signup-plot" aria-hidden="true">
      <div className="admin-signup-chart admin-signup-plot-skeleton">
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="admin-signup-week">
            <div className="admin-signup-column"><div className="admin-signup-bar skeleton" /></div>
            <div className="admin-signup-date"><SkeletonLine className="admin-signup-skeleton-label" /></div>
          </div>
        ))}
      </div>
    </div>
  );
}

function OverviewAuditSkeleton() {
  return (
    <ul aria-hidden="true" className="admin-audit-skeleton divide-y divide-paper-200">
      {Array.from({ length: 5 }, (_, index) => (
        <li key={index} className="py-3">
          <div className="admin-audit-skeleton-action">
            <SkeletonLine className="w-40 max-w-full" />
            <SkeletonLine className="w-20 max-w-full" />
          </div>
          <SkeletonLine className="w-3/4" />
          <div className="admin-audit-byline admin-audit-skeleton-meta">
            <SkeletonLine className="w-16 max-w-full" />
            <SkeletonLine className="w-28 max-w-full" />
          </div>
        </li>
      ))}
    </ul>
  );
}
