import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { pesos } from "../../lib/planLimit";
import { useCategoricalPalette } from "../../lib/useChartPalette";
import { AdminTable } from "./AdminPageParts";
import type { GeminiCostEstimate, GeminiTokenTotals, GeminiUsage, GeminiUsageFeature } from "./adminApi";

// Fixed palette slots so a feature keeps its colour as others come and go.
const SERIES = {
  RECEIPT_SCAN: { label: "Receipt extraction", slot: 0 },
  CHAT: { label: "Ask FinSight chat", slot: 1 },
  CHAT_LOOKUP: { label: "Chat lookups", slot: 2 },
  CATEGORY_SUGGESTION: { label: "Category suggestions", slot: 3 },
  PURCHASE_REVIEW: { label: "Purchase reviews", slot: 4 },
} satisfies Record<GeminiUsageFeature, { label: string; slot: number }>;

const FEATURES = Object.keys(SERIES) as GeminiUsageFeature[];
const NUMBER = new Intl.NumberFormat("en-PH");
const COMPACT = new Intl.NumberFormat("en-PH", { notation: "compact" });
const DAY = new Intl.DateTimeFormat("en-PH", { timeZone: "UTC", month: "short", day: "numeric" });
const TOKEN_COLUMNS = ["Input tokens", "Output tokens", "Thinking tokens", "Calls"];

function dayLabel(day: string) {
  return DAY.format(new Date(`${day}T00:00:00Z`));
}

function costLabel(estimate: GeminiCostEstimate) {
  if (!estimate) return "Price not set";
  return estimate.low === estimate.high ? pesos(estimate.low) : `${pesos(estimate.low)}–${pesos(estimate.high)}`;
}

function TotalsCells({ totals }: { totals: GeminiTokenTotals }) {
  return (
    <>
      <td className="text-right">{NUMBER.format(totals.inputTokens)}</td>
      <td className="text-right">{NUMBER.format(totals.outputTokens)}</td>
      <td className="text-right">{NUMBER.format(totals.thinkingTokens)}</td>
      <td className="text-right">{NUMBER.format(totals.calls)}</td>
    </>
  );
}

const ZERO: GeminiTokenTotals = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0, calls: 0 };

function DailyUsage({ daily }: Pick<GeminiUsage, "daily">) {
  const palette = useCategoricalPalette();
  const recorded = new Set(daily.flatMap((day) => day.features.map((row) => row.feature)));
  const series = FEATURES.filter((feature) => recorded.has(feature));
  const chart = daily.map(({ date, features }) => ({
    date,
    ...Object.fromEntries(features.map((row) => [row.feature, row.inputTokens + row.outputTokens + row.thinkingTokens])),
  }));

  return (
    <section aria-labelledby="gemini-daily-heading" className="admin-panel min-w-0 space-y-3 p-4">
      <div>
        <h3 id="gemini-daily-heading" className="text-base font-bold">Tokens per day</h3>
        <p className="mt-0.5 text-ink-500">Last 30 days, Manila time. Each bar combines input, output, and thinking tokens.</p>
      </div>
      {series.length === 0 ? <p className="text-ink-500">No Gemini usage recorded in the last 30 days.</p> : (
        <>
          <ul aria-label="Chart legend" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-600">
            {series.map((feature) => (
              <li key={feature} className="flex items-center gap-1.5">
                <span aria-hidden className="size-2.5 shrink-0" style={{ backgroundColor: palette[SERIES[feature].slot] }} />
                {SERIES[feature].label}
              </li>
            ))}
          </ul>
          <div aria-hidden="true" className="h-52 min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} accessibilityLayer={false} margin={{ top: 10, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="rgb(var(--paper-200))" />
                <XAxis
                  dataKey="date"
                  tickFormatter={dayLabel}
                  minTickGap={20}
                  stroke="rgb(var(--ink-500))"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11 }}
                />
                <YAxis
                  width={41}
                  allowDecimals={false}
                  tickFormatter={(value: number) => COMPACT.format(value)}
                  stroke="rgb(var(--ink-500))"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11 }}
                />
                <Tooltip
                  labelFormatter={(label) => dayLabel(String(label))}
                  cursor={{ fill: "rgb(var(--paper-100))" }}
                  contentStyle={{
                    backgroundColor: "rgb(var(--paper))",
                    borderColor: "rgb(var(--paper-200))",
                    color: "rgb(var(--ink-900))",
                  }}
                  itemStyle={{ color: "rgb(var(--ink-900))" }}
                />
                {series.map((feature) => (
                  <Bar
                    key={feature}
                    dataKey={feature}
                    name={SERIES[feature].label}
                    fill={palette[SERIES[feature].slot]}
                    stackId="tokens"
                    isAnimationActive={false}
                  />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <details>
            <summary className="min-h-tap cursor-pointer py-3 font-semibold text-brand-700">View daily token table</summary>
            <AdminTable label="Daily Gemini usage table scroll area">
              <table className="w-full border-collapse text-sm">
                <caption className="sr-only">Daily Gemini usage by feature</caption>
                <thead>
                  <tr>
                    <th scope="col" className="text-left">Date</th>
                    <th scope="col" className="text-left">Feature</th>
                    {TOKEN_COLUMNS.map((label) => <th key={label} scope="col" className="text-right">{label}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-paper-200">
                  {daily.flatMap(({ date, features }) => features.length === 0 ? (
                    <tr key={date}>
                      <th scope="row" className="whitespace-nowrap text-left">{dayLabel(date)}</th>
                      <td>No usage recorded</td>
                      <TotalsCells totals={ZERO} />
                    </tr>
                  ) : features.map((row) => (
                    <tr key={`${date}-${row.feature}`}>
                      <th scope="row" className="whitespace-nowrap text-left">{dayLabel(date)}</th>
                      <td>{SERIES[row.feature].label}</td>
                      <TotalsCells totals={row} />
                    </tr>
                  )))}
                </tbody>
              </table>
            </AdminTable>
          </details>
        </>
      )}
    </section>
  );
}

export function GeminiUsageReport({ data }: { data: GeminiUsage }) {
  return (
    <>
      <DailyUsage daily={data.daily} />
      <section aria-labelledby="gemini-model-heading">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3">
          <h3 id="gemini-model-heading" className="text-base font-bold">Models this month</h3>
          {data.monthlyByModel.length > 0 ? (
            <p className="text-sm font-semibold text-ink-900">Total estimate <span className="figure">{costLabel(data.estimatedCostCentavos)}</span></p>
          ) : null}
        </div>
        {data.monthlyByModel.length === 0 ? (
          <p className="admin-panel p-4 text-ink-500">No Gemini usage recorded this month.</p>
        ) : (
          <AdminTable label="Monthly Gemini model table scroll area">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">Monthly Gemini token totals by model</caption>
              <thead>
                <tr>
                  <th scope="col" className="text-left">Model</th>
                  {TOKEN_COLUMNS.map((label) => <th key={label} scope="col" className="text-right">{label}</th>)}
                  <th scope="col" className="text-right">Estimate (PHP)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200">
                {data.monthlyByModel.map((model) => (
                  <tr key={model.model}>
                    <th scope="row" className="whitespace-nowrap text-left font-semibold">{model.model}</th>
                    <TotalsCells totals={model} />
                    <td className="whitespace-nowrap text-right">{costLabel(model.estimatedCostCentavos)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </AdminTable>
        )}
        <p className="mt-2 text-xs text-ink-500">Estimate. Google's bill is the real figure.</p>
      </section>
    </>
  );
}
