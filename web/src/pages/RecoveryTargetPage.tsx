import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Info } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { InsightsTabs } from "../components/AppShell";
import { AskFinSightButton } from "../components/AskFinSightButton";
import { Button } from "../components/Button";
import { ChartTooltip } from "../components/ChartTooltip";
import { EmptyState } from "../components/EmptyState";
import { formatMoney } from "../components/Money";
import { SkeletonPanel } from "../components/Skeleton";
import { Callout, PageHead, Panel, Pill, type PillTone } from "../components/ui";
import { useAddRecordPopups } from "../components/useAddRecordPopups";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { getErrorMessage } from "../lib/errors";
import { cachedApiGet, peekCachedApiData } from "../lib/serverStateApi";
import { useServerStateRefresh } from "../lib/useServerStateRefresh";

/** GET /insights/recovery-target (backend/src/services/recoveryTarget.service.ts). */
export interface RecoveryTarget {
  asOf: string;
  month: string;
  status: "insufficient_data" | "no_positive_margin" | "needs_review" | "no_fixed_costs" | "below_target" | "reached" | "exceeded";
  target: number | null;
  sales: number;
  progress: number | null;
  remaining: number | null;
  salesAboveTarget: number | null;
  estimatedProfit: number;
  excluded: { count: number; amount: number };
  reviewReasons: string[];
  contributionMargin: number;
  marginRatio: number | null;
  marginPercent: number | null;
  marginBasis: "this_month" | "previous_month";
  marginBasisMonth: string;
  marginWarning: "zero" | "negative" | null;
  costs: { fixed: number; recordedFixed: number; expectedBills: number; variable: number; total: number };
  pending: { count: number; amount: number; significant: boolean };
  categories: { categoryId: number; name: string; costType: "FIXED" | "VARIABLE"; amount: number }[];
  expectedBills: { label: string; dueDate: string; amount: number }[];
  history: { month: string; sales: number; target: number | null; status: string }[];
  insights: { kind: string; title: string; message: string }[];
}

type Months = 3 | 6 | 12 | { startMonth: string; endMonth: string };

function recoveryTargetRequest(businessProfileId: number, months: Months) {
  return {
    url: "/insights/recovery-target",
    params: typeof months === "number" ? { businessProfileId, months } : { businessProfileId, ...months },
    scope: { businessProfileId, tags: ["recovery-target", "financial"] },
  };
}

const STATUS: Record<RecoveryTarget["status"], { label: string; tone: PillTone }> = {
  insufficient_data: { label: "Not enough data", tone: "neutral" },
  no_positive_margin: { label: "No break-even yet", tone: "danger" },
  needs_review: { label: "Needs review", tone: "warn" },
  no_fixed_costs: { label: "No monthly bills yet", tone: "info" },
  below_target: { label: "Below target", tone: "warn" },
  reached: { label: "Break-even reached", tone: "ok" },
  exceeded: { label: "Target exceeded", tone: "ok" },
};

const HISTORY_LABEL: Record<string, string> = {
  in_progress: "In progress", reached: "Reached", below_target: "Below target",
  no_data: "No records", no_sales: "No sales", no_positive_margin: "No break-even",
  needs_review: "Needs review", no_fixed_costs: "No monthly bills",
};

const monthName = (key: string, style: "long" | "short" = "long") =>
  new Date(`${key}-01T00:00:00Z`).toLocaleString("en-US", { month: style, timeZone: "UTC" });
const perPeso = (ratio: number) => `₱${ratio.toFixed(2)}`;
const compact = new Intl.NumberFormat("en-PH", { notation: "compact", style: "currency", currency: "PHP", maximumFractionDigits: 1 });

function useRecoveryTarget(businessProfileId: number | null, months: Months) {
  const request = useMemo(() => (businessProfileId ? recoveryTargetRequest(businessProfileId, months) : null), [businessProfileId, months]);
  const cached = request ? peekCachedApiData<RecoveryTarget>(request.url, { params: request.params }, request.scope)?.data ?? null : null;
  const [state, setState] = useState({ months, data: cached, error: null as string | null });
  const generation = useRef(0);

  const load = useCallback(async (signal?: AbortSignal, force = false) => {
    if (!request) return;
    const id = ++generation.current;
    try {
      const { data } = await cachedApiGet<RecoveryTarget>(request.url, { params: request.params, signal }, request.scope, { force });
      if (!signal?.aborted && generation.current === id) setState({ months, data, error: null });
    } catch (error) {
      if (!signal?.aborted && generation.current === id) setState((s) => ({ months, data: s.months === months ? s.data : null, error: getErrorMessage(error) }));
    }
  }, [request, months]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  // Any record write (manual, receipt, CSV, undo, delete) invalidates "financial", so the target recalculates.
  useServerStateRefresh(request ? [{ ...request.scope, resource: request.url, params: request.params }] : [], (signal) => void load(signal, true));

  return { data: state.data, changingRange: state.months !== months, error: state.months === months ? state.error : null, reload: () => load(undefined, true) };
}

export function RecoveryTargetPage() {
  const { selected } = useBusinessProfiles();
  // Reset the cached view and any open record forms together when switching businesses.
  return <BusinessRecovery key={selected?.id} businessProfileId={selected?.id ?? null} />;
}

function BusinessRecovery({ businessProfileId }: { businessProfileId: number | null }) {
  const [months, setMonths] = useState<Months>(6);
  const { data, changingRange, error, reload } = useRecoveryTarget(businessProfileId, months);
  const addRecord = useAddRecordPopups(() => void reload());
  const empty = data?.status === "insufficient_data" && !data.sales && !data.costs.total &&
    !data.pending.count && !data.excluded.count && !data.reviewReasons.length && data.history.every((m) => !m.sales && m.target === null);

  return (
    <div>
      <InsightsTabs />
      <PageHead
        eyebrow="Insights"
        title="Recovery target"
        subtitle={data ? `Based on records through ${shortDate(data.asOf, true)}.` : "How much you need to sell this month to cover your costs."}
        actions={businessProfileId ? <AddRecordMenu onSale={addRecord.openSales} onExpense={addRecord.openExpense} /> : null}
      />
      {addRecord.popups}
      {!businessProfileId ? (
        <EmptyState title="Choose a business">Pick a business to see its recovery target.</EmptyState>
      ) : null}
      {error ? (
        <Callout tone="warn">{error} {data ? "These figures may be out of date. " : null}<button type="button" className="font-semibold underline" onClick={() => void reload()}>Try again</button>
          {!data && months !== 6 ? <button type="button" className="ml-3 font-semibold underline" onClick={() => setMonths(6)}>Reset range</button> : null}
        </Callout>
      ) : null}
      {businessProfileId && !data && !error ? (
        <div className="space-y-4"><SkeletonPanel lines={5} /><SkeletonPanel lines={3} /></div>
      ) : data ? (
        <div className="space-y-4">
          {empty ? (
            <EmptyState title="Start tracking your recovery target">
              Add your sales and expenses so FinSight can estimate how much you need to sell.
            </EmptyState>
          ) : (
            <>
              <TargetHero data={data} />
              <div className="grid gap-4 has-[details[open]]:items-start lg:grid-cols-[minmax(0,1fr)_minmax(0,1.12fr)]">
                <SalesSplit data={data} />
                <CostBreakdown data={data} />
              </div>
            </>
          )}
          <Trends data={data} months={months} onMonths={setMonths} loading={changingRange} />
          <Insights data={data} />
        </div>
      ) : null}
      <AskFinSightButton originModule="Dashboard" initialQuestion="Explain my recovery target for this month. Which costs affect it, and what records should I check?" />
    </div>
  );
}

function AddRecordMenu({ onSale, onExpense }: { onSale: () => void; onExpense: () => void }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const list = menu.current!;
    const position = () => {
      const button = trigger.current!.getBoundingClientRect();
      list.style.right = button.right - list.offsetWidth >= 8 ? "0" : "auto";
    };
    position();
    list.querySelector("button")?.focus();
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !trigger.current?.parentElement?.contains(event.target)) setOpen(false);
    };
    window.addEventListener("resize", position);
    document.addEventListener("pointerdown", close);
    return () => {
      window.removeEventListener("resize", position);
      document.removeEventListener("pointerdown", close);
    };
  }, [open]);
  const pick = (action: () => void) => () => { setOpen(false); action(); };
  const items = [
    { label: "Add sale", run: onSale },
    { label: "Add expense", run: onExpense },
    { label: "Scan receipt", run: () => navigate("/records/receipts/new") },
    { label: "Import CSV", run: () => navigate("/records/csv-imports/new") },
  ];
  return (
    <div className="relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={e => {
        if (e.key === "Escape") {
          setOpen(false);
          trigger.current?.focus();
        }
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        if (!open) return setOpen(true);
        const buttons = Array.from(menu.current?.querySelectorAll("button") ?? []);
        const index = buttons.findIndex(b => b === document.activeElement);
        buttons[(index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }}>
      <Button ref={trigger} size="sm" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>+ Add record</Button>
      {open ? (
        <ul ref={menu} role="menu" aria-label="Add record" className="absolute z-20 mt-1 w-44 rounded-xl bg-paper p-1 shadow-md ring-1 ring-paper-200">
          {items.map((item) => (
            <li key={item.label} role="none">
              <button type="button" role="menuitem" onClick={pick(item.run)}
                className="min-h-tap w-full rounded-lg px-3 py-2 text-left text-sm text-ink-800 hover:bg-paper-100 focus:bg-paper-100 focus:outline-none">
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const shortDate = (key: string, year = false) =>
  new Date(key + "T00:00:00Z").toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: year ? "numeric" : undefined, timeZone: "UTC",
  });

const disclosure = "group flex min-h-tap cursor-pointer list-none items-center gap-2 text-sm font-semibold text-tone-brand [&::-webkit-details-marker]:hidden";
const caret = <ChevronDown aria-hidden className="size-4 shrink-0 text-ink-500 motion-safe:transition-transform group-open:rotate-180" />;

function RecoveryMeter({ progress }: { progress: number }) {
  const fill = Math.min(100, Math.max(0, progress));
  const percent = progress.toLocaleString("en-PH", { maximumFractionDigits: 1 }) + "%";
  return (
    <div role="progressbar" aria-label="Recovery progress" aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={fill} aria-valuetext={percent + " of target"}
      className="relative grid size-24 shrink-0 place-items-center sm:size-36 lg:max-xl:size-28">
      <svg viewBox="0 0 120 120" aria-hidden="true" className="absolute inset-0 size-full -rotate-90" fill="none" strokeWidth={10}>
        <circle cx="60" cy="60" r="52" stroke="rgb(var(--chart-muted))" />
        {fill > 0 ? <circle cx="60" cy="60" r="52" pathLength="100" stroke="rgb(var(--chart-emphasis))"
          strokeDasharray={`${fill} 100`} strokeLinecap={fill < 96 ? "round" : "butt"}
          className="motion-safe:transition-[stroke-dasharray] motion-safe:duration-500 ease-shell" /> : null}
      </svg>
      <div className="w-[75%] text-center">
        <span className={`figure block break-words font-bold leading-tight tracking-tight text-ink-900 ${percent.length > 7 ? "text-xs sm:text-base" : percent.length > 4 ? "text-base sm:text-2xl" : "text-xl sm:text-3xl"}`}>{percent}</span>
        <span className="block text-xs text-ink-600 sm:text-sm">of target</span>
      </div>
    </div>
  );
}

function TargetHero({ data }: { data: RecoveryTarget }) {
  const status = STATUS[data.status];
  const provisional = data.marginBasis === "previous_month";
  const confirmed = !provisional && ["below_target", "reached", "exceeded"].includes(data.status)
    && data.target !== null && data.target > 0 && data.progress !== null && data.remaining !== null;
  const hasResult = !provisional && !["needs_review", "insufficient_data"].includes(data.status);
  const gap = data.status === "below_target";
  const reached = data.status === "reached";
  const headlineAmount = gap ? data.remaining : data.salesAboveTarget;
  const headline = headlineAmount === null ? "" : formatMoney(headlineAmount);
  const showReview = data.reviewReasons.length || data.pending.count || data.excluded.count || data.marginWarning;
  const profitLabel = data.estimatedProfit < 0 ? "Estimated operating loss"
    : data.estimatedProfit > 0 ? "Estimated operating profit" : "Operating profit or loss";
  return (
    <Panel title="Monthly recovery target" action={<Pill tone={status.tone}>{status.label}</Pill>}
      className="summary-wash" bodyClassName="!pb-1">
      <div className="grid min-w-0 items-center gap-4 pb-5 sm:gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        {confirmed ? (
          <div className="flex flex-wrap items-center gap-4 sm:gap-6">
            <RecoveryMeter progress={data.progress!} />
            <div className="min-w-0 flex-1 [container-type:inline-size]" style={{ flexBasis: headline.length > 12 ? "13rem" : "8rem" }}>
              {reached ? (
                <p className="text-2xl font-bold tracking-tight text-ink-900">Operating costs covered</p>
              ) : (
                <dl>
                  <dt className="text-sm font-semibold text-ink-700 sm:text-base">{gap ? "Sales still needed" : "Sales above target"}</dt>
                  <dd className="figure mt-1 break-words font-bold leading-tight tracking-tight text-ink-900"
                    style={{ fontSize: `clamp(1.25rem, ${155 / Math.max(1, headline.length)}cqi, 2.25rem)` }}>
                    {headline}
                  </dd>
                </dl>
              )}
              <p className="mt-1.5 text-sm leading-snug text-ink-600">
                {gap ? "To break even this month." : reached ? "Your sales match this month’s target." : "You’ve covered this month’s operating costs."}
              </p>
            </div>
          </div>
        ) : (
          <div className="min-w-0">
            {data.target !== null && data.target > 0 ? (
              <>
                <p className="text-sm font-medium text-ink-700">{provisional ? "Provisional estimate using " + monthName(data.marginBasisMonth) + "’s margin" : "Target under review"}</p>
                <p className="figure mt-1 break-words text-3xl font-bold tracking-tight text-ink-900">{formatMoney(data.target)}</p>
              </>
            ) : (
              <p className="text-xl font-bold leading-snug text-ink-900">
                {data.status === "no_positive_margin" ? "Sales leave nothing for monthly bills"
                  : data.status === "no_fixed_costs" ? "No monthly bills recorded or expected yet"
                  : data.status === "needs_review" ? "Check your records before using this target"
                  : "Add sales and costs to see your target"}
              </p>
            )}
            {data.marginWarning ? (
              <p className="mt-2 text-sm text-ink-700">{data.marginWarning === "negative"
                ? "Supplies & sales costs exceed this month’s sales. Check whether any purchases cover several months."
                : "Supplies & sales costs equal this month’s sales."}</p>
            ) : null}
            {data.reviewReasons.map(reason => <p key={reason} className="mt-2 text-sm text-ink-700">{reason}</p>)}
          </div>
        )}
        <dl className="min-w-0 space-y-3 border-t border-paper-200 pt-4 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
          <AmountRow label="Sales so far" amount={data.sales} />
          {confirmed ? <AmountRow label="Break-even target" amount={data.target!} /> : null}
          {!confirmed && data.costs.total > 0 ? <AmountRow label="Operating costs" amount={data.costs.total} /> : null}
          {hasResult ? <AmountRow label={profitLabel} amount={Math.abs(data.estimatedProfit)}
            tone={data.estimatedProfit < 0 ? "text-tone-danger" : "text-tone-brand"} separated /> : null}
        </dl>
      </div>
      {data.pending.count || data.excluded.count ? (
        <div className="space-y-1 border-t border-paper-200 py-3 text-sm leading-relaxed text-ink-600">
          {data.pending.count ? <p className="figure">{data.pending.count} pending expense{data.pending.count === 1 ? "" : "s"} worth {formatMoney(data.pending.amount)} awaiting review. The target excludes these costs.</p> : null}
          {data.excluded.count ? <p className="figure">{data.excluded.count} non-operating payment{data.excluded.count === 1 ? "" : "s"} ({formatMoney(data.excluded.amount)}) excluded from the target. {data.excluded.count === 1 ? "It still affects" : "They still affect"} cash.</p> : null}
        </div>
      ) : null}
      <div className="relative flex flex-wrap items-start justify-between gap-x-4 border-t border-paper-200">
        <details className="min-w-0 flex-auto open:w-full">
          <summary className={disclosure}>{caret} How is this calculated?</summary>
          <div className="max-w-prose space-y-2 pb-3 text-sm leading-relaxed text-ink-700">
            <p>We divide monthly bills by the share of each sale left after supplies and sales costs.</p>
            {data.marginRatio !== null && data.marginRatio > 0 && data.target !== null ? (
              <p className="figure font-semibold text-ink-900">{formatMoney(data.costs.fixed)} ÷ {Number(data.marginRatio.toPrecision(5))} ≈ {formatMoney(data.target)}</p>
            ) : null}
            <p className="figure">Monthly bills include {formatMoney(data.costs.recordedFixed)} recorded{data.costs.expectedBills ? <> and {formatMoney(data.costs.expectedBills)} in expected bills</> : null}. We count reviewed records through {shortDate(data.asOf, true)} and leave out duplicates.</p>
            {hasResult ? <p>Operating profit or loss is sales minus supplies, sales costs and monthly bills. Each new sale also has costs, so the sales gap can be larger than the loss.</p> : null}
          </div>
        </details>
        {showReview ? <Link className="inline-flex min-h-tap items-center gap-1 text-sm font-semibold text-tone-brand hover:underline" to={`/records?dateFrom=${data.month}-01&dateTo=${data.asOf}`}>Review in Records <ArrowRight className="size-4" aria-hidden /></Link> : null}
      </div>
    </Panel>
  );
}

function AmountRow({ label, amount, tone = "text-ink-900", separated = false }: {
  label: string; amount: number; tone?: string; separated?: boolean;
}) {
  return (
    <div className={`flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 ${separated ? "border-t border-paper-200 pt-3" : ""}`}>
      <dt className="text-sm text-ink-700">{label}</dt>
      <dd className={`figure min-w-0 break-words text-base font-bold ${tone}`}>{formatMoney(amount)}</dd>
    </div>
  );
}

function SalesSplit({ data }: { data: RecoveryTarget }) {
  const kept = data.marginRatio;
  const reliable = kept !== null && kept > 0 && kept <= 1 && data.status !== "needs_review" && data.marginBasis === "this_month";
  return (
    <Panel title={reliable ? "Where each ₱1 goes" : "Sales after supplies and sales costs"}>
      {!data.sales || data.marginBasis === "previous_month" ? (
        <p className="text-sm text-ink-600">Record sales to see how much of each peso goes toward your bills.</p>
      ) : !reliable ? (
        <div className="space-y-3">
          <dl className="space-y-3">
            <AmountRow label="Sales" amount={data.sales} />
            <AmountRow label="Supplies & sales costs" amount={data.costs.variable} />
            {kept !== null ? <AmountRow label="Sales less variable costs" amount={data.contributionMargin} separated /> : null}
          </dl>
          <p className="text-sm text-ink-600">{data.marginPercent === null ? "Check your variable costs to see the share left for bills." : `Contribution margin of ${data.marginPercent}%`}</p>
        </div>
      ) : (
        <div className="space-y-4">
          <dl className="grid grid-cols-2 items-end gap-4">
            <div>
              <dt className="text-sm text-ink-700">For bills and profit</dt>
              <dd className="figure mt-1 text-2xl font-bold tracking-tight text-tone-brand">{perPeso(kept)}</dd>
            </div>
            <div className="text-right">
              <dt className="text-sm text-ink-700">Supplies & sales costs</dt>
              <dd className="figure mt-1 text-2xl font-bold tracking-tight text-ink-700">{perPeso(1 - kept)}</dd>
            </div>
          </dl>
          <div aria-hidden className="relative flex h-5 overflow-hidden rounded-md bg-[rgb(var(--chart-muted))]">
            <div className="bg-[rgb(var(--chart-emphasis))]" style={{ width: `${kept * 100}%` }} />
            <div className="absolute inset-0 grid grid-cols-10 divide-x-2 divide-paper">
              {Array.from({ length: 10 }, (_, index) => <span key={index} />)}
            </div>
          </div>
          <div className="border-t border-paper-200 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-x-2 font-semibold text-ink-900">
              <span className="text-sm">Contribution margin</span>
              <span className="figure">{data.marginPercent}%</span>
            </div>
            <p className="mt-1 text-sm leading-relaxed text-ink-600">
              You have <span className="figure font-semibold text-ink-900">{formatMoney(data.contributionMargin)}</span> to cover monthly bills. Anything left after bills is operating profit.
            </p>
          </div>
        </div>
      )}
    </Panel>
  );
}

function CostBreakdown({ data }: { data: RecoveryTarget }) {
  const rows = [
    { type: "FIXED", label: "Monthly bills", amount: data.costs.fixed },
    { type: "VARIABLE", label: "Supplies & sales costs", amount: data.costs.variable },
  ];
  return (
    <Panel title="Cost breakdown" action={
      <Link to="/records/categories" className="-my-2.5 inline-flex min-h-tap items-center gap-1 text-sm font-semibold text-tone-brand hover:underline">
        Categories <ArrowRight aria-hidden className="size-4" />
      </Link>
    }>
      {data.costs.total === 0 ? (
        <p className="text-sm text-ink-600">No operating expenses counted this month yet.</p>
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-sm text-ink-700">Total operating costs</span>
            <span className="figure min-w-0 break-words text-2xl font-bold tracking-tight text-ink-900">{formatMoney(data.costs.total)}</span>
          </div>
          {rows.map((row) => {
            const share = (row.amount / data.costs.total) * 100;
            const categories = data.categories.filter((c) => c.costType === row.type);
            const expected = row.type === "FIXED" ? data.expectedBills : [];
            return (
              <details key={row.type} className="border-t border-paper-200">
                <summary className={disclosure + " py-3"}>
                  <span className="grid min-w-0 flex-1 gap-2">
                    <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="text-ink-800">{row.label}</span>
                      <span className="figure min-w-0 break-words text-ink-900">
                        {formatMoney(row.amount)} <span className="ml-1 inline-block min-w-12 text-right text-xs font-medium text-ink-600">{share.toFixed(1)}%</span>
                      </span>
                    </span>
                    <span className="h-2 overflow-hidden rounded-full bg-paper-100" aria-hidden>
                      <span className={`block h-full rounded-full ${row.type === "FIXED" ? "bg-[rgb(var(--chart-emphasis))]" : "bg-ink-500"}`} style={{ width: `${share}%` }} />
                    </span>
                  </span>
                  {caret}
                </summary>
                <ul className="space-y-2 pb-4 pl-3 pr-6 text-sm text-ink-700">
                  {categories.map(c => (
                    <li key={c.categoryId} className="flex flex-wrap justify-between gap-x-3 break-words [overflow-wrap:anywhere]">
                      <span>{c.name}</span><span className="figure">{formatMoney(c.amount)}</span>
                    </li>
                  ))}
                  {expected.map((bill, index) => (
                    <li key={index} className="flex flex-wrap justify-between gap-x-3 [overflow-wrap:anywhere]">
                      <span>{bill.label} <span className="block text-xs text-ink-600">Expected {shortDate(bill.dueDate)}</span></span>
                      <span className="figure">{formatMoney(bill.amount)}</span>
                    </li>
                  ))}
                  {!categories.length && !expected.length ? <li>None this month</li> : null}
                </ul>
              </details>
            );
          })}
          {data.costs.expectedBills > 0 ? <p className="figure text-sm text-ink-600">Includes {formatMoney(data.costs.expectedBills)} in expected bills.</p> : null}
        </>
      )}
    </Panel>
  );
}

function HistoryRows({ rows }: { rows: RecoveryTarget["history"] }) {
  const [expanded, setExpanded] = useState(false);
  const recent = [...rows].reverse();
  const visible = expanded ? recent : recent.slice(0, 6);
  return (
    <div className="mt-4">
      <table className="block w-full text-sm sm:table">
        <caption className="sr-only">Monthly sales and break-even targets, most recent first</caption>
        <thead className="sr-only text-left text-xs text-ink-600 sm:not-sr-only">
          <tr>
            <th className="pb-2 font-semibold">Month</th>
            <th className="pb-2 text-right font-semibold">Sales</th>
            <th className="pb-2 text-right font-semibold">Target</th>
            <th className="pb-2 text-right font-semibold">Status</th>
          </tr>
        </thead>
        <tbody className="block sm:table-row-group">
          {visible.map(row => (
            <tr key={row.month} className="grid grid-cols-2 gap-2 border-t border-paper-200 py-3 text-ink-800 sm:table-row">
              <th scope="row" className="text-left font-semibold sm:py-3">{monthName(row.month)} {row.month.slice(0, 4)}</th>
              <td className="figure break-words sm:text-right">
                <span aria-hidden className="block text-xs text-ink-600 sm:hidden">Sales</span>
                {row.status === "no_data" ? "—" : formatMoney(row.sales)}
              </td>
              <td className="figure break-words text-right">
                <span aria-hidden className="block text-xs text-ink-600 sm:hidden">Target</span>
                {row.target === null ? "—" : formatMoney(row.target)}
              </td>
              <td className="col-start-2 row-start-1 text-right">
                <span className={`text-sm font-semibold ${row.status === "reached" ? "text-tone-brand"
                  : row.status === "needs_review" || row.status === "no_positive_margin" ? "text-tone-accent" : "text-ink-600"}`}>
                  {HISTORY_LABEL[row.status] ?? row.status}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {recent.length > 6 ? (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          className="flex min-h-tap w-full items-center justify-center gap-2 border-t border-paper-200 text-sm font-semibold text-tone-brand hover:underline">
          {expanded ? "Show recent 6 months" : `Show all ${recent.length} months`}
          <ChevronDown aria-hidden className={`size-4 ${expanded ? "rotate-180" : ""}`} />
        </button>
      ) : null}
    </div>
  );
}

const monthNumber = (value: string) => Number(value.slice(0, 4)) * 12 + Number(value.slice(5));
const monthControl = "min-h-tap rounded-lg bg-paper px-2 py-1 text-sm text-ink-800 ring-1 ring-control-edge";

function Trends({ data, months, onMonths, loading }: {
  data: RecoveryTarget; months: Months; onMonths: (m: Months) => void; loading: boolean;
}) {
  const [custom, setCustom] = useState(typeof months !== "number");
  const [startMonth, setStart] = useState(data.history[0]?.month ?? data.month);
  const [endMonth, setEnd] = useState(data.history.at(-1)?.month ?? data.month);
  const rows = data.history.map((m) => ({ ...m, label: `${monthName(m.month, "short")} '${m.month.slice(2, 4)}` }));
  const error = ![startMonth, endMonth].every(value => /^\d{4}-(0[1-9]|1[0-2])$/.test(value))
    ? "Enter both months as YYYY-MM."
    : startMonth < "1900-01" ? "Choose January 1900 or later."
    : startMonth > endMonth ? "Start month must come before or match end month."
    : endMonth > data.month ? "Choose this month or earlier."
    : monthNumber(endMonth) - monthNumber(startMonth) >= 36 ? "Choose up to 36 months."
    : null;
  return (
    <Panel
      title="Monthly recovery trends"
      action={
        <select aria-label="Months shown" value={custom ? "custom" : String(months)} className={monthControl}
          onChange={(e) => {
            setCustom(e.target.value === "custom");
            if (e.target.value !== "custom") onMonths(Number(e.target.value) as Months);
          }}>
          <option value={3}>Last 3 months</option><option value={6}>Last 6 months</option><option value={12}>Last 12 months</option>
          <option value="custom">Custom range</option>
        </select>
      }
    >
      {custom ? (
        <form className="mb-3 flex flex-wrap items-end gap-3 text-sm text-ink-700" onSubmit={(e) => {
          e.preventDefault();
          if (!error) onMonths({ startMonth, endMonth });
        }}>
          <label className="grid gap-1">Start month
            <input type="month" required min="1900-01" max={data.month} className={monthControl} value={startMonth} onChange={e => setStart(e.target.value)} />
          </label>
          <label className="grid gap-1">End month
            <input type="month" required min="1900-01" max={data.month} className={monthControl} value={endMonth} onChange={e => setEnd(e.target.value)} />
          </label>
          <Button type="submit" size="sm" disabled={!!error || loading}>Apply</Button>
          {error ? <p role="alert" className="w-full text-tone-danger">{error}</p> : null}
        </form>
      ) : null}
      {loading ? <SkeletonPanel lines={3} /> : rows.every(row => !row.sales && row.target === null && ["no_data", "in_progress"].includes(row.status)) ? (
        <p className="text-sm text-ink-600">No sales or targets for these months. Choose another range to check older records.</p>
      ) : (
      <>
      <figure aria-label="Sales compared with break-even target by month">
        <figcaption className="mb-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-ink-700">
          <span className="inline-flex items-center gap-2"><span aria-hidden className="h-3 w-3 rounded-sm bg-[rgb(var(--chart-emphasis))]" />Sales</span>
          <span className="inline-flex items-center gap-2"><span aria-hidden className="h-0.5 w-5 bg-tone-accent" />Break-even target</span>
          {rows.some(row => row.status === "in_progress") ? <span className="inline-flex items-center gap-2"><span aria-hidden className="h-3 w-3 rounded-sm bg-[rgb(var(--chart-emphasis))] opacity-45" />This month so far</span> : null}
        </figcaption>
        <div className="h-56 min-w-0 text-ink-500">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={rows} margin={{ left: 0, top: 10, bottom: 0, right: 12 }}>
              <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.14} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} stroke="currentColor" />
              <YAxis tickFormatter={(n: number) => compact.format(n)} width={66} tickLine={false} axisLine={false} fontSize={12} stroke="currentColor" />
              <Tooltip content={({ active, payload }) => {
                const row = payload?.[0]?.payload as (typeof rows)[number] | undefined;
                if (!active || !row) return null;
                return <ChartTooltip title={`${monthName(row.month)} ${row.month.slice(0, 4)} · ${HISTORY_LABEL[row.status] ?? ""}`} rows={[
                  { label: "Sales", value: formatMoney(row.sales), color: "rgb(var(--chart-emphasis))", strong: true },
                  { label: "Break-even target", value: row.target === null ? "Not available" : formatMoney(row.target), color: "rgb(var(--tone-accent))" },
                ]} />;
              }} />
              <Bar dataKey="sales" maxBarSize={72} radius={[4, 4, 0, 0]} isAnimationActive={false}>
                {rows.map((row) => (
                  <Cell key={row.month} fill="rgb(var(--chart-emphasis))" fillOpacity={row.status === "in_progress" ? 0.45 : 1} />
                ))}
              </Bar>
              <Line dataKey="target" stroke="rgb(var(--tone-accent))" strokeWidth={2} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </figure>
      <HistoryRows key={rows[0]?.month + ":" + rows.length} rows={rows} />
      </>
      )}
    </Panel>
  );
}

function Insights({ data }: { data: RecoveryTarget }) {
  if (!data.insights.length) return null;
  return (
    <Panel title="Recovery insights">
      <ul className="divide-y divide-paper-200">
        {data.insights.map((insight) => (
          <li key={insight.kind} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
            <Info className="mt-0.5 size-4 shrink-0 text-ink-500" aria-hidden />
            <div>
              <p className="text-sm font-semibold text-ink-900">{insight.title}</p>
              <p className="mt-1 text-sm leading-relaxed text-ink-700">{insight.message}</p>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
