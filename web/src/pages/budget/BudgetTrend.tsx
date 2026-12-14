import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartTooltip } from "../../components/ChartTooltip";
import { formatMoney } from "../../components/Money";
import { formatCalendarDate } from "../../lib/dates";
import type { BudgetHistory } from "../../lib/types";

const series = [
  { key: "actual", label: "Actual", color: "rgb(var(--chart-emphasis))", dash: undefined },
  { key: "planned", label: "Planned", color: "rgb(var(--ink-500))", dash: "7 5" },
  { key: "forecast", label: "Forecast", color: "rgb(var(--tone-brand))", dash: "2 5" },
] as const;

const pesos = new Intl.NumberFormat("en-PH", { notation: "compact", style: "currency", currency: "PHP", maximumFractionDigits: 1 });

export default function BudgetTrend({ history }: { history: BudgetHistory }) {
  const lines = series.filter(s => history.days.some(d => d[s.key] !== null));
  const limit = history.months.find(m => m.month === history.month)?.revised;

  return (
    <figure aria-label="Cumulative spending">
      <figcaption className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-ink-700">
        {lines.map(line => (
          <span key={line.key} className="inline-flex items-center gap-1.5">
            <svg width="26" height="6" aria-hidden><path d="M0 3 H26" stroke={line.color} strokeWidth={3} strokeDasharray={line.dash} /></svg>
            {line.label}
          </span>
        ))}
        {limit !== undefined ? <span className="figure">Limit {formatMoney(limit)}</span> : null}
      </figcaption>
      <div className="mt-2 h-56 min-w-0 overflow-hidden text-ink-500">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={history.days} margin={{ left: 0, top: 10, bottom: 0, right: 12 }}>
            <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.14} />
            <XAxis dataKey="date" minTickGap={18} tickFormatter={(date: string) => String(Number(date.slice(-2)))} tickLine={false} axisLine={false} fontSize={12} stroke="currentColor" />
            <YAxis tickFormatter={(n: number) => pesos.format(n)} width={66} tickLine={false} axisLine={false} fontSize={12} stroke="currentColor" />
            {limit != null && limit > 0 ? <ReferenceLine y={limit} stroke="currentColor" strokeWidth={1} ifOverflow="extendDomain" /> : null}
            <Tooltip content={({ active, payload }) => {
              const day = payload?.[0]?.payload as BudgetHistory["days"][number] | undefined;
              if (!active || !day) return null;
              return <ChartTooltip title={formatCalendarDate(day.date)} rows={lines.flatMap(line => {
                const amount = day[line.key];
                return amount === null ? [] : [{ label: line.label, value: formatMoney(amount), color: line.color, strong: line.key === "actual" }];
              })} />;
            }} />
            {lines.map(line => (
              <Line key={line.key} dataKey={line.key} type="linear" stroke={line.color} strokeDasharray={line.dash}
                strokeWidth={line.key === "actual" ? 3 : 2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
