import { CalendarDays, Check, Clock, TriangleAlert, Wallet } from "lucide-react";
import type { ReactNode } from "react";
import { Money } from "../../components/Money";
import { Pill } from "../../components/ui";
import { formatCalendarDate } from "../../lib/dates";
import { formatMoney } from "../../lib/money";
import { monthLabel } from "../../lib/reportingPeriod";
import { installmentNote } from "../../lib/payTodaySummary";
import { dayNumber, PLAN_TITLES, stepPath, type SpendingPaymentPlanComparison } from "../../lib/spendingImpactPlans";
import "./paymentPlanResults.css";

type Scenario = SpendingPaymentPlanComparison["scenarios"][number];
type Month = Scenario["months"][number];
type Kind = Scenario["kind"];
const KINDS = ["cash", "installments", "later"] as const;
const PLANS = {
  cash: { Icon: Wallet, swatch: "bg-brand-700" },
  installments: { Icon: CalendarDays, swatch: "bg-brand-400" },
  later: { Icon: Clock, swatch: "bg-brand-200" },
};

export function PlanPicker({ comparison, shown, onSelect, monthlyPayment, quote, laterDate, loading }: {
  comparison: SpendingPaymentPlanComparison | null;
  shown: Kind;
  onSelect: (kind: Kind) => void;
  monthlyPayment?: number;
  quote: boolean;
  laterDate: string;
  loading: boolean;
}) {
  const scenarios = comparison?.scenarios ?? [];
  // One scale for every card, so the bars and lines compare plans rather than restate each figure.
  const maxCost = Math.max(1, ...scenarios.map((plan) => plan.totalCost));
  const funds = scenarios.flatMap((plan) => plan.timeline.map((point) => point.funds));
  const scale = { low: Math.min(0, ...funds), high: Math.max(0, ...funds) };
  const reserve = comparison?.minimumReserve ?? 0;
  return (
    <div role="group" aria-label="Ways to pay" className="grid gap-3 md:grid-cols-3">
      {KINDS.map((kind) => {
        const { Icon } = PLANS[kind];
        const plan = scenarios.find((item) => item.kind === kind);
        const active = shown === kind;
        const short = plan?.firstShortfall;
        const below = reserve > 0 ? plan?.firstBelowReserve : null;
        const suggested = comparison?.recommendation.kind === kind && comparison.recurringBillsIncluded && !short && !below;
        const price = plan ? plan.totalCost - Math.max(0, plan.additionalCost) : 0;
        return (
          <button type="button" key={kind} aria-pressed={active} onClick={() => onSelect(kind)}
            className="flex min-w-0 flex-col gap-3 rounded-xl border border-paper-200 bg-paper p-4 text-left transition-colors hover:bg-paper-50 aria-pressed:border-tone-brand aria-pressed:bg-tint-brand/40 aria-pressed:ring-1 aria-pressed:ring-tone-brand">
            <span className="flex w-full items-start gap-2">
              <Icon aria-hidden size={18} className={`mt-0.5 shrink-0 ${active ? "text-tone-brand" : "text-ink-500"}`} />
              <span className="min-w-0 flex-1">
                <span className="block font-bold text-ink-900">{PLAN_TITLES[kind]}</span>
                <span className="block text-xs font-medium text-ink-600">
                  {kind === "cash" ? "Full price now"
                    : kind === "installments" ? (plan && monthlyPayment !== undefined ? <>{quote ? "Quote" : "Est."} <Money value={monthlyPayment} />/mo</> : "Spread over months")
                    : plan || laterDate ? <>In full on {formatCalendarDate(plan?.payments[0]?.date ?? laterDate)}</> : "Wait, then pay in full"}
                </span>
              </span>
              {suggested && <Pill tone="ok">Suggested</Pill>}
              {active && <Check aria-hidden size={18} className="shrink-0 text-tone-brand" />}
            </span>
            {!plan || !comparison ? (
              <span className="text-sm font-semibold text-tone-brand">
                {loading ? "Checking…" : kind === "later" && !laterDate ? "Choose a date" : "View details"}
              </span>
            ) : (
              <>
                <span className="grid w-full grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4 md:grid-cols-2">
                  <Figure label="Due today"><Money className="text-lg font-bold text-ink-900" value={plan.dueToday} /></Figure>
                  <Figure label="Total cost">
                    <Money className="text-lg font-bold text-ink-900" value={plan.totalCost} />
                    {plan.additionalCost !== 0 && <span className="block text-xs text-ink-600"><Money value={plan.additionalCost} signed /> extra</span>}
                  </Figure>
                  <Figure label="Cash left today">
                    <Money className={`font-bold ${balanceTone(plan.fundsAfterDueToday, reserve)}`} value={plan.fundsAfterDueToday} />
                  </Figure>
                  <Figure label="Lowest cash">
                    <Money className={`font-bold ${balanceTone(plan.lowestFunds, reserve)}`} value={plan.lowestFunds} />
                  </Figure>
                </span>
                <span aria-hidden className="grid w-full grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-xs text-ink-600">
                  <span>Cost</span>
                  <span className="flex h-2 overflow-hidden rounded-full bg-paper-200">
                    <span className="h-full bg-control motion-safe:transition-[width]" style={{ width: `${price / maxCost * 100}%` }} />
                    <span className="h-full bg-brand-300 motion-safe:transition-[width]" style={{ width: `${Math.max(0, plan.additionalCost) / maxCost * 100}%` }} />
                  </span>
                  <span>Cash ahead</span>
                  <Sparkline timeline={plan.timeline} from={comparison.asOfDate} through={comparison.projectedThrough} {...scale} />
                </span>
                <span className="mt-auto">
                  {short ? <Pill tone="danger">Short on {formatCalendarDate(short.date)}</Pill>
                    : below ? <Pill tone="warn">Below reserve {formatCalendarDate(below.date)}</Pill>
                    : comparison.recurringBillsIncluded ? <Pill tone="ok">No shortage</Pill>
                    : <Pill tone="warn">Bills excluded</Pill>}
                </span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="block min-w-0">
      <span className="block text-xs font-medium text-ink-600">{label}</span>
      {children}
    </span>
  );
}

/** Cash over the projection, on a scale every card shares; below ₱0 is shaded. */
function Sparkline({ timeline, from, through, low, high }: {
  timeline: Scenario["timeline"]; from: string; through: string; low: number; high: number;
}) {
  if (!timeline.length) return <span className="h-8" />;
  const width = 200;
  const height = 32;
  const start = dayNumber(from);
  const span = Math.max(1, dayNumber(through) - start);
  const range = high - low || 1;
  const x = (date: string) => ((dayNumber(date) - start) / span) * width;
  const y = (funds: number) => height - 2 - ((funds - low) / range) * (height - 4);
  const zero = y(0);
  const negative = timeline.some((point) => point.funds < 0);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="block h-8 w-full overflow-visible">
      {low < 0 && <rect x={0} y={zero} width={width} height={height - zero} className="fill-tint-danger" />}
      <line x1={0} x2={width} y1={zero} y2={zero} className="stroke-ink-400" strokeWidth={1} strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
      <path d={stepPath(timeline, x, y, width)} fill="none" className={negative ? "stroke-tone-danger" : "stroke-tone-brand"}
        strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** What every projection starts from, as four figures. */
export function PlanAssumptions({ comparison }: { comparison: SpendingPaymentPlanComparison }) {
  const { weeklyInflow, monthlyInflow, minimumReserve } = comparison;
  const inflow = weeklyInflow ?? monthlyInflow;
  const tiles: [string, ReactNode][] = [
    ["Starting cash", <Money key="cash" value={comparison.startingFunds} />],
    ["Scheduled bills", comparison.recurringBillsIncluded
      ? `${comparison.scheduledBillCount} ${comparison.scheduledBillCount === 1 ? "payment" : "payments"}`
      : <span className="text-tone-accent">Not included</span>],
    ["Expected inflow", inflow ? <><Money value={inflow} /> <span className="text-sm font-medium text-ink-600">{weeklyInflow !== null ? "a week" : "a month"}</span></> : "None counted"],
    ["Cash reserve", minimumReserve > 0 ? <Money key="reserve" value={minimumReserve} /> : "None set"],
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {tiles.map(([label, value]) => (
        <div key={label} className="rounded-xl bg-paper-50 px-4 py-3">
          <dt className="text-xs font-medium text-ink-600">{label}</dt>
          <dd className="mt-1 text-lg font-bold text-ink-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Cash at the end of each month, one bar per way to pay, so the three can be
 * compared month by month. The table below holds every figure; this only places them.
 */
export function MonthEndChart({ comparison, shown }: { comparison: SpendingPaymentPlanComparison; shown: Kind }) {
  const plans = KINDS.flatMap((kind) => comparison.scenarios.filter((plan) => plan.kind === kind));
  const months = plans[0]?.months.map((month) => month.month) ?? [];
  if (!months.length) return null;
  const values = plans.flatMap((plan) => plan.months.map((month) => month.closingFunds));
  const high = Math.max(0, ...values);
  const low = Math.min(0, ...values);
  const range = high - low || 1;
  const zero = high / range * 100;
  const every = Math.max(1, Math.ceil(months.length / 8));
  const lowestNote = plans.map((plan) => {
    const worst = plan.months.reduce((min, month) => (month.closingFunds < min.closingFunds ? month : min));
    return `${PLAN_TITLES[plan.kind]} lowest month end ${formatMoney(worst.closingFunds)} in ${monthLabel(worst.month)}`;
  }).join(". ");
  return (
    <figure className="m-0 space-y-2">
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-700">
        {plans.map((plan) => (
          <span key={plan.kind} className={plan.kind === shown ? "font-bold text-ink-900" : ""}>
            <span aria-hidden className={`mr-1.5 inline-block size-2.5 rounded-sm align-middle ${PLANS[plan.kind].swatch}`} />
            {PLAN_TITLES[plan.kind]}
          </span>
        ))}
      </figcaption>
      <div role="img" aria-label={`Cash at each month end. ${lowestNote}.`} className="relative h-44 border-b border-paper-200">
        {low < 0 && <div aria-hidden className="absolute inset-x-0 bottom-0 bg-tint-danger/60" style={{ top: `${zero}%` }} />}
        <div aria-hidden className="absolute inset-x-0 border-t border-dashed border-ink-400" style={{ top: `${zero}%` }}>
          <span className="absolute -top-2.5 left-0 bg-paper px-1 text-xs text-ink-600">₱0</span>
        </div>
        {high > 0 && <span aria-hidden className="absolute left-0 top-0 px-1 text-xs text-ink-600">{formatMoney(high, { decimals: false })}</span>}
        {low < 0 && <span aria-hidden className="absolute bottom-0 left-0 px-1 text-xs text-ink-600">{formatMoney(low, { decimals: false })}</span>}
        <div className="absolute inset-0 flex gap-1 pl-20 sm:gap-2">
          {months.map((month, index) => (
            <div key={month} className="relative flex min-w-0 flex-1 justify-center gap-px">
              {plans.map((plan) => {
                const value = plan.months[index]?.closingFunds ?? 0;
                const size = Math.abs(value) / range * 100;
                return (
                  <span key={plan.kind} title={`${PLAN_TITLES[plan.kind]} · ${monthLabel(month)}: ${formatMoney(value)}`}
                    className={`relative h-full max-w-4 flex-1 ${plan.kind === shown ? "" : "opacity-40"}`}>
                    <span className={`absolute inset-x-0 motion-safe:animate-fade-up ${PLANS[plan.kind].swatch} ${value < 0 ? "rounded-b-sm" : "rounded-t-sm"}`}
                      style={value < 0 ? { top: `${zero}%`, height: `${size}%` } : { bottom: `${100 - zero}%`, height: `${size}%` }} />
                  </span>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div aria-hidden className="flex gap-1 pl-20 text-xs text-ink-500 sm:gap-2">
        {months.map((month, index) => (
          <span key={month} className="min-w-0 flex-1 truncate text-center">{index % every === 0 ? shortMonthOf(month) : ""}</span>
        ))}
      </div>
    </figure>
  );
}

const shortMonthOf = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, { month: "short", timeZone: "UTC" });

/** One way to pay in full: what it costs, where cash runs short, and every month's figures. */
export function PlanDetail({ scenario, reserve }: { scenario: Scenario; reserve: number }) {
  const { Icon } = PLANS[scenario.kind];
  const short = scenario.firstShortfall;
  const below = reserve > 0 ? scenario.firstBelowReserve : null;
  const note = installmentNote(scenario);
  return (
    <article className="min-w-0 overflow-hidden rounded-xl border border-paper-200">
      <div className="space-y-2 p-4 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="flex items-center gap-2 font-bold text-ink-900">
            <Icon size={18} aria-hidden className="text-ink-500" />{PLAN_TITLES[scenario.kind]} · month by month
          </h4>
          {short ? <Pill tone="danger">Cash shortfall</Pill> : below ? <Pill tone="warn">Below reserve</Pill> : <Pill tone="ok">No projected shortfall</Pill>}
        </div>
        {note && <p className="text-sm text-ink-700">{note}</p>}
        {(short || below) && (
          <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${short ? "bg-tint-danger text-tone-danger" : "bg-tint-accent text-tone-accent"}`}>
            <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
            <div className="flex flex-wrap gap-x-5 gap-y-1">
              {short && <p>First cash shortfall on {formatCalendarDate(short.date)} by <Money className="font-bold" value={short.amount} />.</p>}
              {below && <p>First below reserve on {formatCalendarDate(below.date)} by <Money className="font-bold" value={below.amount} />.</p>}
            </div>
          </div>
        )}
      </div>
      <div className="border-t border-paper-200">
        <MonthlyLedger scenario={scenario} reserve={reserve} />
      </div>
    </article>
  );
}

const COLUMNS = [
  ["openingFunds", "Opening funds"],
  ["scheduledBills", "Scheduled bills"],
  ["purchasePayments", "Purchase payments"],
  ["expectedInflow", "Expected inflow"],
  ["lowestFunds", "Lowest funds"],
  ["closingFunds", "Closing funds"],
] as const satisfies ReadonlyArray<readonly [Exclude<keyof Month, "month">, string]>;

function balanceTone(amount: number, reserve: number) {
  return amount < 0 ? "text-tone-danger" : amount < reserve ? "text-tone-accent" : "text-ink-900";
}

function MonthlyLedger({ scenario, reserve }: { scenario: Scenario; reserve: number }) {
  return (
    <div className="plan-ledger">
      <table aria-label={`${PLAN_TITLES[scenario.kind]} monthly breakdown`} className="w-full text-right text-sm">
        <thead className="bg-paper-50 text-xs text-ink-600">
          <tr>
            <th scope="col" className="text-left">Month</th>
            {COLUMNS.map(([key, label]) => <th scope="col" key={key}>{label}</th>)}
          </tr>
        </thead>
        <tbody>
          {scenario.months.map((month) => {
            const payments = scenario.payments.filter(({ date }) => date.slice(0, 7) === month.month);
            return (
              <tr key={month.month} className="border-t border-paper-200">
                <th scope="row" className="text-left font-semibold text-ink-900">
                  {monthLabel(month.month)}
                  {month.lowestFunds < 0 ? (
                    <span className="mt-1 block text-xs font-semibold text-tone-danger">Shortfall</span>
                  ) : month.lowestFunds < reserve ? (
                    <span className="mt-1 block text-xs font-semibold text-tone-accent">Below reserve</span>
                  ) : null}
                </th>
                {COLUMNS.map(([key, label]) => {
                  const balance = key === "lowestFunds" || key === "closingFunds";
                  return (
                    <td key={key} data-label={label} className={balance ? balanceTone(month[key], reserve) : "text-ink-700"}>
                      <Money value={month[key]} className={key === "closingFunds" ? "font-bold" : ""} />
                      {key === "purchasePayments" && payments.map(({ date, amount }, index) => (
                        <span className="mt-1 block text-xs text-ink-600" key={`${date}:${index}`}>
                          <time dateTime={date}>{formatCalendarDate(date)}</time>
                          {payments.length > 1 && <> · <Money value={amount} /></>}
                        </span>
                      ))}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
