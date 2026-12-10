import { AdminPageHeader, LoadState, StatusChip } from "./AdminApp";
import { adminApi, formatWhen, fullName, STATUS_LABEL, useAdminData } from "./adminApi";

const EVENT_LABEL: Record<string, string> = {
  "login.failed": "Failed sign-ins",
  "login.refused_status": "Sign-ins refused (suspended or unverified)",
  "register.rolled_back": "Sign-ups rolled back",
  "recovery.delivery_failed": "Password reset emails not sent",
  "sessions.revoke_failed": "Sign-out everywhere failed",
  "handoff.failed": "Web-to-app sign-in codes refused",
  "account.deletion_failed": "Account deletions failed",
  "admin.role_changed": "Administrator role changes",
};

function SecurityEventCounts() {
  const { data, loading, error, reload } = useAdminData(adminApi.securityEvents, "security-events");
  return (
    <section className="mt-6">
      <h2 className="font-semibold text-ink-900">Last 7 days</h2>
      <p className="mt-0.5 text-sm text-ink-500">Counts only. Who and from where stays in the server log.</p>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="mt-3 overflow-x-auto rounded-xl border border-paper-200 bg-paper">
          <table className="w-full text-sm">
            <caption className="sr-only">Security events in the last 7 days</caption>
            <tbody className="divide-y divide-paper-200">
              {data.counts.map(({ event, count }) => (
                <tr key={event}>
                  <th scope="row" className="px-4 py-2.5 text-left font-semibold text-ink-800">{EVENT_LABEL[event] ?? event}</th>
                  <td className={`figure px-4 py-2.5 text-right ${count > 0 ? "font-bold text-ink-900" : "text-ink-500"}`}>{count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

export function AdminSecurityPage() {
  const { data, loading, error, reload } = useAdminData(adminApi.admins, "admins");
  return (
    <>
      <AdminPageHeader title="Security">
        Who can open this portal. Administrators are added or removed from the server console, never from here, and each one
        needs an authenticator app.
      </AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="overflow-x-auto rounded-xl border border-paper-200 bg-paper">
          <table className="w-full text-sm">
            <caption className="sr-only">Administrators</caption>
            <thead>
              <tr className="border-b border-paper-200 text-left text-xs text-ink-500">
                <th scope="col" className="px-4 py-2 font-semibold">Administrator</th>
                <th scope="col" className="px-4 py-2 font-semibold">Status</th>
                <th scope="col" className="px-4 py-2 font-semibold">Authenticator</th>
                <th scope="col" className="px-4 py-2 font-semibold">Account created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-paper-200">
              {data.map((admin) => (
                <tr key={admin.id}>
                  <td className="px-4 py-2.5">
                    <span className="block font-semibold text-ink-900">{fullName(admin)}</span>
                    <span className="block break-all text-ink-500">{admin.email}</span>
                  </td>
                  <td className="px-4 py-2.5"><StatusChip status={admin.status} label={STATUS_LABEL[admin.status]} /></td>
                  <td className="px-4 py-2.5">
                    {admin.totpFactors === null ? (
                      <span className="text-ink-500">Couldn't check</span>
                    ) : admin.totpFactors > 0 ? (
                      <StatusChip status="ACTIVE" label="Set up" />
                    ) : (
                      <StatusChip status="DELETION_PENDING" label="Not set up yet" />
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-ink-500">{formatWhen(admin.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <SecurityEventCounts />
    </>
  );
}
