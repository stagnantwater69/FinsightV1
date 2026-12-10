import { AdminPageHeader, LoadState } from "./AdminApp";
import { adminApi, useAdminData } from "./adminApi";
import { FEATURE_LABEL, pesos, resetDay } from "../../lib/planLimit";

const th = "px-4 py-2 font-semibold";
const td = "px-4 py-2";

function range(estimate: { lowCentavos: number; highCentavos: number } | null) {
  if (!estimate) return "—";
  return estimate.lowCentavos === estimate.highCentavos
    ? pesos(estimate.lowCentavos)
    : `${pesos(estimate.lowCentavos)}–${pesos(estimate.highCentavos)}`;
}

export function AdminUsagePage() {
  const { data, loading, error, reload } = useAdminData(adminApi.usage, "usage");
  const month = data ? new Date(`${data.cycle.start}T00:00:00Z`).toLocaleDateString("en-PH", { timeZone: "UTC", month: "long", year: "numeric" }) : "";
  return (
    <>
      <AdminPageHeader title="Usage & AI">
        This month's totals across all owners. Counts only: no question, answer or receipt is shown here.
      </AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="space-y-6">
          <section>
            <h2 className="mb-2 text-base font-bold text-ink-900">
              {month} <span className="font-normal text-ink-500">· resets {resetDay(data.cycle.resetsAt)}, Manila time</span>
            </h2>
            <div className="overflow-x-auto rounded-xl border border-paper-200 bg-paper">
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
            </div>
            <p className="mt-2 max-w-3xl text-xs text-ink-500">
              Estimates use ₱0.13 a scan and ₱0.50–₱1.00 an AI credit, measured in December 2026. They are not invoices: not
              every scan reaches Gemini, and an AI credit can be a category pick as well as a question.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-base font-bold text-ink-900">Shared receipt-reading budget</h2>
            {data.providerBudgets.length === 0 ? (
              <p className="rounded-xl border border-paper-200 bg-paper p-4 text-sm text-ink-500">
                Nothing recorded this month. A budget appears after the first receipt is sent to an outside reader.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-paper-200 bg-paper">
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
              </div>
            )}
            <p className="mt-2 max-w-3xl text-xs text-ink-500">
              Counted per calendar month in UTC, so it turns over 8 hours after the owners' allowances. Ask FinSight's
              chat has no budget of its own here.
            </p>
          </section>
        </div>
      ) : null}
    </>
  );
}
