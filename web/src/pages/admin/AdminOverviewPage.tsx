import { ChevronRight, LifeBuoy, ReceiptText } from "lucide-react";
import { NavLink } from "react-router-dom";
import { AdminPageHeader, LoadState } from "./AdminPageParts";
import { AuditList } from "./AdminAuditPage";
import { adminApi, STATUS_LABEL, useAdminData, type AccountStatus } from "./adminApi";

const STATUS_ORDER: AccountStatus[] = ["ACTIVE", "PENDING_VERIFICATION", "SUSPENDED", "DELETION_PENDING"];

export function AdminOverviewPage({ supportUnread = 0 }: { supportUnread?: number }) {
  const { data, loading, error, reload } = useAdminData(adminApi.overview, "overview");
  const peak = Math.max(1, ...(data?.weeklySignUps.map((week) => week.count) ?? [1]));

  return (
    <>
      <AdminPageHeader title="Overview">Review payment and support queues, account activity, and recent admin actions.</AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="space-y-5">
          <section aria-labelledby="review-heading">
            <h2 id="review-heading" className="mb-2 text-base font-bold">Review queues</h2>
            <div className="grid gap-2 sm:grid-cols-2">
              <QueueLink to="/admin/payments" label="Payments to review" count={data.subscriptions.pendingPayments} icon={ReceiptText} />
              <QueueLink to="/admin/support" label="Unread support messages" count={supportUnread} icon={LifeBuoy} />
            </div>
          </section>

          <section aria-labelledby="accounts-heading" className="admin-panel">
            <header className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-paper-200 px-4 py-3">
              <h2 id="accounts-heading" className="text-base font-bold">Accounts</h2>
              <p className="text-xs text-ink-500">{data.admins} {data.admins === 1 ? "administrator" : "administrators"}</p>
            </header>
            <dl className="admin-account-totals grid grid-cols-2 xl:grid-cols-5">
              <div className="p-4">
                <dt className="text-sm font-semibold text-ink-500">All accounts</dt>
                <dd className="figure mt-1 text-2xl font-bold text-ink-900">{data.totalAccounts}</dd>
              </div>
              {STATUS_ORDER.map((status) => (
                <div key={status} className="p-4">
                  <dt>
                    <NavLink to={`/admin/users?status=${status}`} className="font-semibold text-brand-700 underline-offset-2 hover:underline">
                      {STATUS_LABEL[status]}
                    </NavLink>
                  </dt>
                  <dd className="figure mt-1 text-2xl font-bold text-ink-900">{data.statusCounts[status]}</dd>
                </div>
              ))}
            </dl>
            <ul className="flex flex-wrap gap-x-6 gap-y-1 border-t border-paper-200 px-4 py-3 text-ink-600">
              <li><strong className="figure text-ink-900">{data.subscriptions.expiringSoon}</strong> {data.subscriptions.expiringSoon === 1 ? "Plus subscription ends" : "Plus subscriptions end"} within 7 days</li>
              <li><strong className="figure text-ink-900">{data.subscriptions.ownersAtLimit}</strong> {data.subscriptions.ownersAtLimit === 1 ? "owner" : "owners"} at a monthly limit</li>
            </ul>
          </section>

          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
            <section className="admin-panel min-w-0 p-4">
              <h2 className="text-base font-bold">New accounts per week</h2>
              <p className="mb-3 text-xs text-ink-500">Last eight weeks, oldest first</p>
              {data.weeklySignUps.length === 0 ? (
                <p className="text-ink-500">No sign-ups recorded.</p>
              ) : (
                <ol className="space-y-1.5">
                  {data.weeklySignUps.map((week) => (
                    <li key={week.weekStart} className="grid grid-cols-[4.5rem_minmax(0,1fr)_2.5rem] items-center gap-2">
                      <span className="text-ink-500">
                        {new Date(week.weekStart).toLocaleDateString("en-PH", { month: "short", day: "numeric" })}
                      </span>
                      <span className="h-2 bg-paper-100" aria-hidden>
                        <span className="block h-full bg-brand-500" style={{ width: `${(week.count / peak) * 100}%` }} />
                      </span>
                      <span className="figure text-right font-semibold text-ink-800">{week.count}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <section className="admin-panel min-w-0 px-4 pb-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-paper-200">
                <h2 className="pt-3 text-base font-bold">Recent admin actions</h2>
                <NavLink to="/admin/audit-log" className="inline-flex min-h-tap items-center font-semibold text-brand-700 hover:underline">
                  Full audit log
                </NavLink>
              </div>
              <AuditList entries={data.recentActions} empty="No admin actions recorded." />
            </section>
          </div>
        </div>
      ) : null}
    </>
  );
}

function QueueLink({ to, label, count, icon: Icon }: {
  to: string;
  label: string;
  count: number;
  icon: typeof ReceiptText;
}) {
  return (
    <NavLink to={to} className={`admin-panel flex items-center gap-3 p-4 font-semibold ${count > 0 ? "admin-attention" : "admin-quiet-link"}`}>
      <Icon size={18} aria-hidden />
      <span className="min-w-0 flex-1">{label}</span>
      <span className="figure text-xl font-bold">{count}</span>
      <ChevronRight size={16} aria-hidden />
    </NavLink>
  );
}
