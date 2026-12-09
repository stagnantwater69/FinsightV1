import { Link } from "react-router-dom";
import { AdminPageHeader, LoadState } from "./AdminApp";
import { AuditList } from "./AdminAuditPage";
import { adminApi, STATUS_LABEL, useAdminData, type AccountStatus } from "./adminApi";

const STATUS_ORDER: AccountStatus[] = ["ACTIVE", "PENDING_VERIFICATION", "SUSPENDED", "DELETION_PENDING"];

export function AdminOverviewPage() {
  const { data, loading, error, reload } = useAdminData(adminApi.overview, "overview");
  const peak = Math.max(1, ...(data?.weeklySignUps.map((week) => week.count) ?? [1]));

  return (
    <>
      <AdminPageHeader title="Overview">Accounts by status, Plus payments, sign-ups over the last eight weeks, and what administrators did last.</AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="space-y-5">
          <section aria-label="Accounts" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-xl border border-paper-200 bg-paper p-4 lg:col-span-1">
              <p className="text-sm text-ink-500">All accounts</p>
              <p className="figure text-3xl font-bold text-ink-900">{data.totalAccounts}</p>
              <p className="text-xs text-ink-500">{data.admins} of them administrators</p>
            </div>
            {STATUS_ORDER.map((status) => (
              <Link
                key={status}
                to={`/admin/users?status=${status}`}
                className="rounded-xl border border-paper-200 bg-paper p-4 transition-colors duration-150 ease-shell hover:border-brand-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              >
                <p className="text-sm text-ink-500">{STATUS_LABEL[status]}</p>
                <p className="figure text-3xl font-bold text-ink-900">{data.statusCounts[status]}</p>
              </Link>
            ))}
          </section>

          <section aria-label="Plus" className="grid gap-3 sm:grid-cols-3">
            <Link
              to="/admin/payments"
              className="rounded-xl border border-paper-200 bg-paper p-4 transition-colors duration-150 ease-shell hover:border-brand-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              <p className="text-sm text-ink-500">Payments to review</p>
              <p className="figure text-3xl font-bold text-ink-900">{data.subscriptions.pendingPayments}</p>
            </Link>
            <div className="rounded-xl border border-paper-200 bg-paper p-4">
              <p className="text-sm text-ink-500">Plus ending within 7 days</p>
              <p className="figure text-3xl font-bold text-ink-900">{data.subscriptions.expiringSoon}</p>
            </div>
            <div className="rounded-xl border border-paper-200 bg-paper p-4">
              <p className="text-sm text-ink-500">Owners at a monthly limit</p>
              <p className="figure text-3xl font-bold text-ink-900">{data.subscriptions.ownersAtLimit}</p>
            </div>
          </section>

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <section className="rounded-xl border border-paper-200 bg-paper p-4">
              <h2 className="text-base font-bold text-ink-900">New accounts per week</h2>
              <p className="mb-3 text-xs text-ink-500">Seven-day weeks ending today, oldest first.</p>
              <ol className="space-y-1.5">
                {data.weeklySignUps.map((week) => (
                  <li key={week.weekStart} className="grid grid-cols-[5.5rem_minmax(0,1fr)_2rem] items-center gap-2 text-sm">
                    <span className="text-ink-500">
                      {new Date(week.weekStart).toLocaleDateString("en-PH", { month: "short", day: "numeric" })}
                    </span>
                    <span className="h-2.5 rounded-full bg-paper-100" aria-hidden>
                      <span className="block h-full rounded-full bg-brand-500" style={{ width: `${(week.count / peak) * 100}%` }} />
                    </span>
                    <span className="figure text-right font-semibold text-ink-800">{week.count}</span>
                  </li>
                ))}
              </ol>
            </section>
            <section className="rounded-xl border border-paper-200 bg-paper p-4">
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <h2 className="text-base font-bold text-ink-900">Recent admin actions</h2>
                <Link to="/admin/audit-log" className="inline-flex min-h-tap items-center text-sm font-semibold text-brand-700 hover:underline">
                  Full audit log
                </Link>
              </div>
              <AuditList entries={data.recentActions} empty="No administrator has changed anything yet." />
            </section>
          </div>
        </div>
      ) : null}
    </>
  );
}
