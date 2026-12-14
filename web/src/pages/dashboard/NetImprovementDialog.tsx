import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useAskFinSight } from "../../components/AskFinSightButton";
import { Button, ButtonLink } from "../../components/Button";
import { Field, MoneyInput, TextInput } from "../../components/Field";
import { IconChevronDown } from "../../components/icons";
import { Modal } from "../../components/Modal";
import { Money } from "../../components/Money";
import { useAiChat } from "../../context/AiChatContext";
import { formatCalendarDate } from "../../lib/dates";
import type { DashboardExpenseComparison } from "../../lib/expenseOverview";
import { MAX_AMOUNT } from "../../lib/recordFormValidation";
import { EMPTY_MARGIN_DRAFT, marginAdvice, marginQuestion, marginResult, readMarginDraft, type MarginDraft, type MarginResult } from "../../lib/netMargin";
import { periodLabel, periodPhrase, type PeriodSelection } from "../../lib/reportingPeriod";
import type { DashboardSummary, ReductionOpportunity } from "../../lib/types";
import { GrossMarginExample, GrossMarginPreview } from "./GrossMarginPreview";

export interface NetOpportunityHandoff {
  businessProfileId: number;
  period: Exclude<PeriodSelection, { kind: "all" }>;
}

interface Props {
  businessProfileId: number;
  businessName: string;
  period: PeriodSelection;
  summary: DashboardSummary;
  net: number;
  previousPeriodLabel: string | null;
  comparison: DashboardExpenseComparison | null;
  comparisonState: "ready" | "loading" | "error";
  opportunity: ReductionOpportunity | null;
  opportunityState: "ready" | "loading" | "error";
  retryDetails: () => void;
}

const sectionHeading = "text-base font-semibold text-ink-900";

function Fraction({ name, top, bottom, times100 = false }: { name: string; top: string; bottom: string; times100?: boolean }) {
  return (
    <div role="img" aria-label={`${name} equals ${top} divided by ${bottom}${times100 ? ", times 100" : ""}`}
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-700">
      <span className="font-semibold text-ink-900">{name} =</span>
      <span className="inline-flex flex-col items-center text-center leading-5">
        <span className="px-1">{top}</span>
        <span className="w-full border-t border-ink-500 px-1">{bottom}</span>
      </span>
      {times100 ? <span>× 100</span> : null}
    </div>
  );
}

function ResultLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
      <dt className="text-ink-700">{label}</dt>
      <dd className="ml-auto min-w-0 text-right font-semibold text-ink-900 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function MarginCalculator({ sales, draft, onDraft, result }: {
  sales: number;
  draft: MarginDraft;
  onDraft: (draft: MarginDraft) => void;
  result: MarginResult | null;
}) {
  const [shown, setShown] = useState(false);
  const [showExample, setShowExample] = useState(false);
  const { errors } = readMarginDraft(draft);
  const edit = (change: Partial<MarginDraft>) => onDraft({ ...draft, ...change });
  const advice = result ? marginAdvice(result) : null;
  const tab = "min-h-tap min-w-tap rounded-md px-3 text-sm font-semibold text-ink-600 hover:text-ink-900 aria-pressed:bg-paper aria-pressed:text-ink-900 aria-pressed:shadow-sm";

  return (
    <section className="rounded-xl border border-paper-200 bg-paper-50">
      <h3>
        <button
          type="button"
          aria-expanded={shown}
          className="group flex min-h-tap w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left text-base font-semibold text-ink-900 transition-colors hover:bg-paper-100"
          onClick={() => setShown(!shown)}
        >
          Calculate gross margin
          <IconChevronDown className="size-4 shrink-0 text-ink-500 group-aria-expanded:rotate-180 motion-safe:transition-transform" />
        </button>
      </h3>
      {shown ? (
        <div className="border-t border-paper-200">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-paper-200 px-4 py-3 sm:flex-nowrap sm:justify-between">
            <p className="min-w-0 max-w-sm text-sm text-ink-700">Gross margin is the share of sales left after paying for the goods you sold.</p>
            <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={() => setShowExample(!showExample)}>
              {showExample ? "Back to your numbers" : "Try an example"}
            </Button>
          </div>
          {showExample ? (
            <div className="p-4"><GrossMarginExample /></div>
          ) : sales <= 0 ? (
            <p className="p-4 text-sm text-ink-700" role="status">Record a sale for this period to calculate your own margin. You can still try the example.</p>
          ) : (
            <div className="space-y-4 px-4 pt-4">
              <div className="grid items-start gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:gap-6">
                <fieldset className="min-w-0">
                  <legend className="mb-2 text-sm font-medium text-ink-700">Cost entry method</legend>
                  <div className="inline-flex flex-wrap gap-1 rounded-lg bg-paper-100 p-1">
                    <button type="button" aria-pressed={draft.mode === "total"} className={tab} onClick={() => edit({ mode: "total" })}>Total cost</button>
                    <button type="button" aria-pressed={draft.mode === "item"} className={tab} onClick={() => edit({ mode: "item" })}>Per item</button>
                  </div>
                </fieldset>
                {draft.mode === "total" ? (
                  <Field label="Cost of goods sold" hint="What did it cost to buy or make the goods you sold this period?" error={errors.costOfGoods}>
                    <MoneyInput min={0} max={MAX_AMOUNT} value={draft.costOfGoods} onChange={(event) => edit({ costOfGoods: event.target.value })} />
                  </Field>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Items sold" hint="How many you sold this period." error={errors.units} fillRow>
                      <TextInput inputMode="numeric" value={draft.units} onChange={(event) => edit({ units: event.target.value })} />
                    </Field>
                    <Field label="Cost per item" hint="What each item costs to buy or make." error={errors.costPerItem} fillRow>
                      <MoneyInput min={0} max={MAX_AMOUNT} value={draft.costPerItem} onChange={(event) => edit({ costPerItem: event.target.value })} />
                    </Field>
                  </div>
                )}
              </div>
              <div aria-live="polite" className="empty:!mt-0">
                <GrossMarginPreview sales={sales} result={result} />
              </div>
              {result && advice ? (
                <div className="space-y-3">
                  <dl className="divide-y divide-paper-200 text-sm">
                    {result.perItem ? (
                      <>
                        <ResultLine label="Average selling price"><Money value={result.perItem.averagePrice} /></ResultLine>
                        <ResultLine label="Profit per item">
                          <Money value={result.perItem.profitPerItem} className={result.perItem.profitPerItem <= 0 ? "text-tone-danger" : undefined} />
                        </ResultLine>
                      </>
                    ) : null}
                    <ResultLine label="Other costs"><Money value={result.otherCosts} /></ResultLine>
                    {result.perItem && result.perItem.breakEvenUnits !== null ? (
                      <ResultLine label="Items to break even">
                        <span className="figure">{result.perItem.breakEvenUnits.toLocaleString("en-US")}</span>
                      </ResultLine>
                    ) : null}
                  </dl>
                  <div className={`rounded-xl p-3 text-sm ${result.diagnosis === "covered" ? "bg-tint-brand" : "bg-tint-accent"}`}>
                    <p className="font-semibold text-ink-900">{advice.title}</p>
                    <p className="mt-1 text-ink-800">{advice.body}</p>
                  </div>
                  <p className="text-xs text-ink-600">
                    {result.costExceedsExpenses
                      ? "The cost you entered is more than all your recorded expenses, so it is counted on top of them. If you bought this stock, record it as an expense."
                      : "Other costs are your recorded expenses minus the cost of goods, assuming the goods are among them. These figures use your entries and are not saved."}
                  </p>
                </div>
              ) : null}
              <details className="border-t border-paper-200">
                <summary className="disclosure">How gross margin is calculated</summary>
                <div className="space-y-2 pb-4">
                  <Fraction name="Gross margin (%)" top="Sales − Cost of goods sold" bottom="Sales" times100 />
                  {draft.mode === "item" ? <Fraction name="Average selling price" top="Total sales" bottom="Items sold" /> : null}
                </div>
              </details>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

export function NetImprovementAction(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        className={`tap-inline inline-flex min-w-tap items-center text-left underline decoration-current/50 underline-offset-2 hover:decoration-current ${props.net < 0 ? "font-bold text-tone-danger" : "font-semibold text-ink-700"}`}
        onClick={() => setOpen(true)}
      >
        How can I improve this?
      </button>
      <NetImprovementDialog {...props} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function NetImprovementDialog({ open, onClose, businessProfileId, businessName, period, summary, net, previousPeriodLabel, comparison, comparisonState, opportunity, opportunityState, retryDetails }: Props & { open: boolean; onClose: () => void }) {
  const askFinSight = useAskFinSight("Dashboard");
  const { newChat } = useAiChat();
  // Typed costs belong to one business and period; another scope starts blank.
  const scope = JSON.stringify([businessProfileId, period]);
  const [typed, setTyped] = useState({ scope, draft: EMPTY_MARGIN_DRAFT });
  const draft = typed.scope === scope ? typed.draft : EMPTY_MARGIN_DRAFT;
  const allTime = period.kind === "all";
  const { totalSalesReference: sales, totalExpenses: expenses } = summary.overview;
  const previous = summary.periodComparison;
  const hasBaseline = !!previous && (previous.sales.previous !== 0 || previous.expenses.previous !== 0);
  const comparable = !allTime && previous && previousPeriodLabel && hasBaseline ? previous : null;
  const comparisonWindow = comparison?.period;
  const matchesCurrentDates = !!comparisonWindow &&
    comparisonWindow.start === (summary.period?.start ?? summary.periodStart?.slice(0, 10)) &&
    comparisonWindow.end === (summary.period?.end ?? summary.periodEnd?.slice(0, 10));
  const outdatedDetails = !!comparisonWindow?.start && !!comparisonWindow.end && !matchesCurrentDates;
  const canCompareCategories = !!comparable && !!comparison && matchesCurrentDates &&
    comparisonWindow.previous?.start === comparable.previousStart.slice(0, 10) &&
    comparisonWindow.previous.end === comparable.previousEnd.slice(0, 10);
  const increases = canCompareCategories
    ? comparison.categoryTrends.filter((category) => category.change > 0)
      .sort((a, b) => b.change - a.change || a.categoryId - b.categoryId).slice(0, 3)
    : [];
  const largest = summary.expenseCategoryBreakdown.filter((category) => category.total > 0)
    .sort((a, b) => b.total - a.total || a.categoryId - b.categoryId).slice(0, 3);
  const categories = canCompareCategories
    ? increases.map(({ categoryId, categoryName, change }) => ({ categoryId, categoryName, amount: change }))
    : largest.map(({ categoryId, categoryName, total }) => ({ categoryId, categoryName, amount: total }));

  const margin = allTime ? null : marginResult(sales, expenses, draft);

  function close() {
    setTyped({ scope, draft: EMPTY_MARGIN_DRAFT });
    onClose();
  }

  function openChat() {
    const phrase = allTime ? "across all time" : periodPhrase(period);
    flushSync(close);
    newChat();
    askFinSight(marginQuestion(phrase, margin));
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title="Improve your Net"
      size="wide"
      subtitle={open ? (
        <p>
          <span className="font-semibold">{businessName}</span> · {allTime ? periodLabel(period) : (
            <>{formatCalendarDate(summary.periodStart)} to {formatCalendarDate(summary.periodEnd)}</>
          )}
        </p>
      ) : null}
      footer={open ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
          {margin ? <p className="min-w-0 text-xs text-ink-600">The question will include your business cost entries.</p> : null}
          <Button type="button" variant="primary" className="shrink-0 sm:ml-auto" onClick={openChat}>Ask FinSight</Button>
        </div>
      ) : null}
    >
      {open ? (
        <div className="space-y-6">
          <section aria-label="Recorded net" className={`grid items-center gap-4 rounded-xl p-4 sm:grid-cols-2 sm:gap-6 sm:p-5 ${net < 0 ? "bg-tint-danger" : net > 0 ? "bg-tint-brand" : "bg-paper-50"}`}>
            <div>
              <p className="text-sm font-semibold text-ink-800">
                {net < 0 ? "Expenses exceeded sales by" : net > 0 ? "Sales exceeded expenses by"
                  : sales === 0 && expenses === 0 ? "No recorded sales or expenses" : "Recorded sales and expenses were equal"}{" "}
                <Money
                  value={Math.abs(net)}
                  className={`mt-1 block text-3xl font-bold leading-none [overflow-wrap:anywhere] sm:text-4xl ${net < 0 ? "text-tone-danger" : net > 0 ? "text-tone-brand" : "text-ink-900"}`}
                />
              </p>
              {sales === 0 && expenses > 0 ? (
                <p className="mt-2 text-xs text-ink-700">Check whether any sales are missing from this period.</p>
              ) : null}
            </div>
            <dl className="divide-y divide-ink-500/20 border-t border-ink-500/20 pt-2 text-sm sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
              <ResultLine label="Recorded sales"><Money value={sales} /></ResultLine>
              <ResultLine label="Recorded expenses"><Money value={expenses} /></ResultLine>
            </dl>
          </section>

          <div className={comparable ? "grid gap-5 sm:grid-cols-2 sm:gap-6" : "space-y-2"}>
            {comparable ? (
              <section>
                <h3 className={sectionHeading}>Compared with {previousPeriodLabel}</h3>
                <dl className="mt-2 divide-y divide-paper-200 text-sm">
                  <ResultLine label="Sales change"><Money value={comparable.sales.changeAmount} signed={comparable.sales.changeAmount !== 0} /></ResultLine>
                  <ResultLine label="Expense change"><Money value={comparable.expenses.changeAmount} signed={comparable.expenses.changeAmount !== 0} /></ResultLine>
                </dl>
              </section>
            ) : !allTime && (sales > 0 || expenses > 0) ? (
              <p className="text-sm text-ink-600">There isn’t enough earlier data to compare with this period.</p>
            ) : null}

            <section className={comparable ? "border-t border-paper-200 pt-4 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0" : undefined}>
              <h3 className={sectionHeading}>{canCompareCategories ? "Biggest expense increases" : "Largest recorded expense categories"}</h3>
              {categories.length > 0 ? (
                <ul className="mt-2 divide-y divide-paper-200 text-sm">
                  {categories.map(({ categoryId, categoryName, amount }) => (
                    <li key={categoryId} className="flex flex-wrap items-baseline gap-x-3 py-1.5">
                      <span className="min-w-0 flex-1 basis-24 break-words text-ink-700">{categoryName}</span>
                      <Money value={amount} signed={canCompareCategories} className="ml-auto min-w-0 text-right font-semibold text-ink-900 [overflow-wrap:anywhere]" />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-ink-600">{canCompareCategories ? "No expense category increased." : "No expenses were recorded for this period."}</p>
              )}
              {!allTime && comparisonState === "loading" ? (
                <p className="mt-2 text-sm text-ink-600" role="status">Loading expense comparison…</p>
              ) : !allTime && (comparisonState === "error" || outdatedDetails) ? (
                <div className="mt-1 flex flex-wrap items-center gap-x-2">
                  <p className="text-sm text-ink-600" role="status">{outdatedDetails ? "Refresh to compare expenses for this period." : "Expense comparison couldn’t load."}</p>
                  <Button type="button" variant="ghost" size="sm" onClick={retryDetails}>Retry comparison</Button>
                </div>
              ) : null}
            </section>
          </div>

          {!allTime && !outdatedDetails && opportunity ? (
            <section className="space-y-2 border-t border-paper-200 pt-3">
              <h3 className={sectionHeading}>Reduction opportunity</h3>
              <p className="break-words text-sm text-ink-700">{opportunity.observation}</p>
              <ButtonLink
                to="/insights/expense-behavior#expense-opportunities"
                state={{ netOpportunity: { businessProfileId, period } satisfies NetOpportunityHandoff }}
                size="sm"
                variant="secondary"
              >
                Review reduction opportunities
              </ButtonLink>
            </section>
          ) : !allTime && !outdatedDetails && opportunityState === "error" && comparisonState !== "error" ? (
            <div className="flex flex-wrap items-center justify-between gap-x-2">
              <p className="text-sm text-ink-600" role="status">Reduction opportunities couldn’t load.</p>
              <Button type="button" variant="ghost" size="sm" onClick={retryDetails}>Retry opportunities</Button>
            </div>
          ) : null}

          {allTime ? (
            <p className="text-sm text-ink-600">Choose a week or month to calculate gross margin or see reduction opportunities.</p>
          ) : <MarginCalculator sales={sales} draft={draft} onDraft={(next) => setTyped({ scope, draft: next })} result={margin} />}
        </div>
      ) : null}
    </Modal>
  );
}
