import { SecurityPanel, SessionsPanel } from "../../components/AccountSecurity";
import { useAuth } from "../../context/AuthContext";
import { AdminPageHeader, LoadState, StatusChip } from "./AdminApp";
import { adminApi, fullName, useAdminData } from "./adminApi";

/** The signed-in administrator's own account: who they are, their authenticator, password and sessions. */
export function AdminAccountPage() {
  const { profile, logoutEverywhere } = useAuth();
  const { data, loading, error, reload } = useAdminData(adminApi.admins, "admins");
  const me = data?.find((admin) => admin.id === profile?.id);
  return (
    <>
      <AdminPageHeader title="My account">Your administrator sign-in. It has no businesses and can't be used in the owner app.</AdminPageHeader>
      <dl className="grid max-w-2xl grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-3 rounded-xl border border-paper-200 bg-paper p-4 text-sm">
        <dt className="font-semibold text-ink-500">Name</dt>
        <dd>{profile ? fullName(profile) : ""}</dd>
        <dt className="font-semibold text-ink-500">Email</dt>
        <dd className="break-all">{profile?.email}</dd>
        <dt className="font-semibold text-ink-500">Authenticator</dt>
        <dd>
          {loading && !data ? (
            "Checking…"
          ) : !me || me.totpFactors === null ? (
            <span className="text-ink-600">Couldn't check</span>
          ) : me.totpFactors > 0 ? (
            <StatusChip status="ACTIVE" label="Set up" />
          ) : (
            <StatusChip status="DELETION_PENDING" label="Not set up yet" />
          )}
        </dd>
      </dl>
      {error ? <LoadState loading={false} error={error} onRetry={reload} /> : null}
      <p className="mt-3 max-w-2xl text-sm text-ink-500">
        A lost authenticator is reset from the server console, never from this page.
      </p>
      <div className="mt-6 grid max-w-4xl items-stretch gap-5 [grid-template-columns:repeat(auto-fit,minmax(min(22rem,100%),1fr))]">
        <SecurityPanel />
        <SessionsPanel onLogOutEverywhere={logoutEverywhere} />
      </div>
    </>
  );
}
