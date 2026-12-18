import { pesos, PLAN_CYCLE, PLAN_INCLUSIONS } from "../../lib/planLimit";
import type { LimitedFeature } from "../../lib/types";
import { AdminPageHeader, AdminTable, LoadState } from "./AdminPageParts";
import { adminApi, useAdminData } from "./adminApi";

const ROWS: { feature: LimitedFeature; label: string }[] = [
  { feature: "RECEIPT_SCAN", label: "Receipt scans a month" },
  { feature: "AI_CREDIT", label: "AI credits a month" },
  { feature: "CSV_IMPORT", label: "CSV imports a month" },
  { feature: "BUSINESS_PROFILES", label: "Business profiles in total" },
];

function Provisional({ provisional }: { provisional: boolean }) {
  return provisional ? (
    <p className="admin-attention mb-4 rounded-lg px-3 py-2 text-sm">
      Provisional price and allowances. The server configuration controls these values.
    </p>
  ) : null;
}

/** Read-only: plans change in the server configuration, never from this page. */
export function AdminPlansPage() {
  const { data, loading, error, reload } = useAdminData(adminApi.plans, "plans");
  return (
    <>
      <AdminPageHeader title="Plans">{PLAN_CYCLE}</AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="max-w-2xl">
          <Provisional provisional={data.provisional} />
          <AdminTable label="Plan allowances table scroll area">
            <table className="w-full min-w-[22rem] text-sm">
              <caption className="sr-only">Free and Pro allowances</caption>
              <thead>
                <tr className="border-b border-paper-200 text-left text-ink-500">
                  <th scope="col" className="px-4 py-2 font-semibold">Allowance</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Free</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Pro</th>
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
                  <td className="px-4 py-2 text-right">₱0</td>
                  <td className="figure px-4 py-2 text-right">
                    {pesos(data.plus.priceCentavos)} / {data.plus.periodDays} days
                  </td>
                </tr>
              </tbody>
            </table>
          </AdminTable>
          <p className="mt-3 text-sm text-ink-600">{PLAN_INCLUSIONS}</p>
        </div>
      ) : null}
    </>
  );
}
