import { pesos } from "../../lib/planLimit";
import type { LimitedFeature } from "../../lib/types";
import { AdminPageHeader, LoadState } from "./AdminApp";
import { adminApi, CHANNEL_LABEL, useAdminData } from "./adminApi";

const ROWS: { feature: LimitedFeature; label: string }[] = [
  { feature: "RECEIPT_SCAN", label: "Receipt scans a month" },
  { feature: "AI_CREDIT", label: "AI credits a month" },
  { feature: "CSV_IMPORT", label: "CSV imports a month" },
  { feature: "BUSINESS_PROFILES", label: "Business profiles in total" },
];

function Provisional({ provisional }: { provisional: boolean }) {
  return provisional ? (
    <p className="mb-4 rounded-lg bg-tint-accent px-3 py-2 text-sm text-tone-accent ring-1 ring-edge-accent">
      Provisional: the price and allowances are not final. They are set in the server's environment, not here.
    </p>
  ) : null;
}

/** Read-only: plans change in the server configuration, never from this page. */
export function AdminPlansPage() {
  const { data, loading, error, reload } = useAdminData(adminApi.plans, "plans");
  return (
    <>
      <AdminPageHeader title="Plans">What each plan allows. Monthly allowances reset on the 1st, Asia/Manila time.</AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="max-w-2xl">
          <Provisional provisional={data.provisional} />
          <div className="overflow-x-auto rounded-xl border border-paper-200 bg-paper">
            <table className="w-full min-w-[22rem] text-sm">
              <caption className="sr-only">Free and Plus allowances</caption>
              <thead>
                <tr className="border-b border-paper-200 text-left text-ink-500">
                  <th scope="col" className="px-4 py-2 font-semibold">Allowance</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Free</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Plus</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200">
                {ROWS.map((row) => (
                  <tr key={row.feature}>
                    <th scope="row" className="px-4 py-2 text-left font-normal text-ink-700">{row.label}</th>
                    <td className="figure px-4 py-2 text-right">{data.limits.FREE[row.feature]}</td>
                    <td className="figure px-4 py-2 text-right">{data.limits.PLUS[row.feature]}</td>
                  </tr>
                ))}
                <tr>
                  <th scope="row" className="px-4 py-2 text-left font-normal text-ink-700">Price</th>
                  <td className="px-4 py-2 text-right">Free</td>
                  <td className="figure px-4 py-2 text-right">
                    {pesos(data.plus.priceCentavos)} / {data.plus.periodDays} days
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Read-only view of the payment and review settings the server runs with. */
export function AdminSettingsPage() {
  const { data, loading, error, reload } = useAdminData(adminApi.settings, "settings");
  return (
    <>
      <AdminPageHeader title="Settings">How payments are collected and reviewed. These come from the server's configuration and can't be changed here.</AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <dl className="grid max-w-2xl grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-3 rounded-xl border border-paper-200 bg-paper p-4 text-sm">
          {(["GOTYME", "MAYA"] as const).map((channel) => {
            const account = data.paymentAccounts[channel];
            return (
              <div key={channel} className="contents">
                <dt className="font-semibold text-ink-500">{CHANNEL_LABEL[channel]} account</dt>
                <dd>{account ? <>{account.name} · <span className="figure">{account.number}</span></> : <span className="text-tone-danger">Not configured. Owners can't pay by {CHANNEL_LABEL[channel]}.</span>}</dd>
              </div>
            );
          })}
          <dt className="font-semibold text-ink-500">Proof images kept</dt>
          <dd>{data.proofRetentionDays} days after the decision, then deleted</dd>
          <dt className="font-semibold text-ink-500">Proof links last</dt>
          <dd>{data.proofLinkMinutes} minutes</dd>
          <dt className="font-semibold text-ink-500">Authenticator code needed</dt>
          <dd>For approving a payment and changing a Plus end date, if the last code was over {data.stepUpMinutes} minutes ago</dd>
          <dt className="font-semibold text-ink-500">Renewal reminders</dt>
          <dd>{data.reminderDays.join(" and ")} days before Plus ends, shown in the owner's app</dd>
        </dl>
      ) : null}
    </>
  );
}
