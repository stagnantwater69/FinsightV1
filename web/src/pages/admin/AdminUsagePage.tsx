import { AdminPageHeader, AdminTable, LoadState } from "./AdminPageParts";
import { GeminiUsageReport } from "./GeminiUsageReport";
import { adminApi, useAdminData } from "./adminApi";
import { FEATURE_LABEL, pesos, resetDay } from "../../lib/planLimit";

const th = "px-4 py-2 font-semibold";
const td = "px-4 py-2";

function range(estimate: { lowCentavos: number; highCentavos: number } | null) {
  if (!estimate) return "N/A";
  return estimate.lowCentavos === estimate.highCentavos
    ? pesos(estimate.lowCentavos)
    : `${pesos(estimate.lowCentavos)}–${pesos(estimate.highCentavos)}`;
}

export function AdminUsagePage() {
  const { data, loading, error, reload } = useAdminData(adminApi.usage, "usage");
  const gemini = useAdminData(adminApi.geminiUsage, "gemini-usage");
  const month = data ? new Date(`${data.cycle.start}T00:00:00Z`).toLocaleDateString("en-PH", { timeZone: "UTC", month: "long", year: "numeric" }) : "";
  return (
    <>
      <AdminPageHeader title="Usage & AI">
        Gemini token usage, owner allowances, and the shared receipt-reading budget.
      </AdminPageHeader>
      <div className="space-y-6">
        <section aria-labelledby="gemini-usage-heading" className="space-y-3">
          <div>
            <h2 id="gemini-usage-heading" className="text-base font-bold">Gemini token usage</h2>
            <p className="mt-0.5 text-ink-500">Counts cover Gemini responses that include token metadata.</p>
          </div>
          <LoadState loading={gemini.loading && !gemini.data} error={gemini.error} onRetry={gemini.reload} />
          {gemini.data ? <GeminiUsageReport data={gemini.data} /> : null}
        </section>
        <LoadState loading={loading && !data} error={error} onRetry={reload} />
        {data ? (
          <>
          <section>
            <h2 className="mb-2 text-base font-bold text-ink-900">
              Plan usage <span className="font-normal text-ink-500">· {month}, resets {resetDay(data.cycle.resetsAt)} Manila time</span>
            </h2>
            <AdminTable label="Plan usage table scroll area">
              <table className="w-full text-sm">
                <caption className="sr-only">Usage this month</caption>
                <thead>
                  <tr className="border-b border-paper-200 text-left text-xs text-ink-500">
                    <th scope="col" className={th}>Feature</th>
                    <th scope="col" className={`${th} text-right`}>Used</th>
                    <th scope="col" className={`${th} text-right`}>In progress</th>
                    <th scope="col" className={`${th} text-right`}>Owners at limit</th>
                    <th scope="col" className={`${th} text-right`}>Estimated cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-paper-200">
                  {data.features.map((row) => (
                    <tr key={row.feature}>
                      <th scope="row" className={`${td} text-left font-semibold text-ink-900`}>{FEATURE_LABEL[row.feature]}</th>
                      <td className={`${td} figure text-right`}>{row.used}</td>
                      <td className={`${td} figure text-right`}>{row.reserved}</td>
                      <td className={`${td} figure text-right`}>{row.ownersAtLimit}</td>
                      <td className={`${td} figure text-right`}>{range(row.estimate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </AdminTable>
            <p className="mt-2 max-w-3xl text-xs text-ink-500">
              Plan-based estimates use ₱0.13 per scan and ₱0.50–₱1.00 per AI credit. Scans and credits measure plan activity.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-base font-bold text-ink-900">Shared receipt-reading budget</h2>
            {data.providerBudgets.length === 0 ? (
              <p className="admin-panel p-4 text-sm text-ink-500">
                Nothing recorded this month. A budget appears after the first receipt is sent to an outside reader.
              </p>
            ) : (
              <AdminTable label="Receipt-reading budget table scroll area">
                <table className="w-full text-sm">
                  <caption className="sr-only">Provider budgets this month</caption>
                  <thead>
                    <tr className="border-b border-paper-200 text-left text-xs text-ink-500">
                      <th scope="col" className={th}>Provider</th>
                      <th scope="col" className={`${th} text-right`}>Used</th>
                      <th scope="col" className={`${th} text-right`}>In progress</th>
                      <th scope="col" className={`${th} text-right`}>Monthly limit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-paper-200">
                    {data.providerBudgets.map((budget) => (
                      <tr key={`${budget.provider}-${budget.unitType}`}>
                        <th scope="row" className={`${td} text-left font-semibold capitalize text-ink-900`}>{budget.provider}</th>
                        <td className={`${td} figure text-right`}>{budget.usedUnits}</td>
                        <td className={`${td} figure text-right`}>{budget.reservedUnits}</td>
                        <td className={`${td} figure text-right`}>{budget.limitUnits}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </AdminTable>
            )}
            <p className="mt-2 max-w-3xl text-xs text-ink-500">
              Counted per calendar month in UTC, so it turns over 8 hours after the owners' allowances. Ask FinSight's
              chat has no budget of its own here.
            </p>
          </section>
          </>
        ) : null}
      </div>
    </>
  );
}
