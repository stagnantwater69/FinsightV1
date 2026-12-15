import { SecurityPanel, SessionsPanel } from "../../components/AccountSecurity";
import { SelectInput } from "../../components/Field";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../context/ThemeContext";
import { THEME_LABELS, THEME_PREFERENCES, type ThemePreference } from "../../lib/appearance";
import { AdminPageHeader, LoadState, StatusChip } from "./AdminPageParts";
import { adminApi, fullName, useAdminData } from "./adminApi";

/** The signed-in administrator's own account: who they are, their authenticator, password and sessions. */
export function AdminAccountPage() {
  const { profile, logoutEverywhere } = useAuth();
  const { preference, setTheme } = useTheme();
  const { data, loading, error, reload } = useAdminData(adminApi.admins, "admins");
  const me = data?.find((admin) => admin.id === profile?.id);
  return (
    <>
      <AdminPageHeader title="My account">Manage your administrator credentials and sessions.</AdminPageHeader>
      <h2 className="mb-2 text-base font-bold">Profile</h2>
      <dl className="admin-panel admin-definition max-w-2xl p-4">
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
        <dt className="font-semibold text-ink-500"><label htmlFor="admin-theme">Theme</label></dt>
        <dd>
          <SelectInput id="admin-theme" value={preference} onChange={(event) => setTheme(event.target.value as ThemePreference)} className="max-w-56">
            {THEME_PREFERENCES.map((id) => <option key={id} value={id}>{THEME_LABELS[id].label}</option>)}
          </SelectInput>
        </dd>
      </dl>
      {error ? <LoadState loading={false} error={error} onRetry={reload} /> : null}
      <p className="mt-3 max-w-2xl text-sm text-ink-500">
        Reset a lost authenticator from the server console.
      </p>
      <section className="mt-6 max-w-4xl" aria-labelledby="admin-sign-in-settings">
        <h2 id="admin-sign-in-settings" className="mb-2 text-base font-bold">Sign-in settings</h2>
        <div className="grid items-stretch gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(22rem,100%),1fr))]">
          <SecurityPanel />
          <SessionsPanel onLogOutEverywhere={logoutEverywhere} />
        </div>
      </section>
    </>
  );
}
