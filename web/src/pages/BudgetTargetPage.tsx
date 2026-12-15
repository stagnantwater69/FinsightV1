import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { isAxiosError } from "axios";
import { Link } from "react-router-dom";
import { ChevronDown, MessageCircle, Pencil, TrendingUp, type LucideIcon } from "lucide-react";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { InsightsTabs } from "../components/AppShell";
import { AskFinSightButton, useAskFinSight } from "../components/AskFinSightButton";
import { Button } from "../components/Button";
import { MoneyInput } from "../components/Field";
import { formatMoney } from "../components/Money";
import { EmptyState } from "../components/EmptyState";
import { PageTip } from "../components/PageTip";
import { SkeletonPanel, SkeletonRows } from "../components/Skeleton";
import { useToast } from "../components/Toast";
import { Callout, PageHead, Panel, Pill } from "../components/ui";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { monthLabel } from "../lib/reportingPeriod";
import type { BudgetAdviceKind, BudgetCategoryLine, BudgetStatus, BudgetTarget } from "../lib/types";
import { useBudget } from "./budget/useBudget";
import { BUDGET_BAR_COLOR, BUDGET_ICON, BUDGET_STATUS, BUDGET_TEXT, basisText, budgetHeadline, budgetRecordsPath, categoryDaily, groupCategories, rowAmountText, statusCounts } from "./budget/budgetUi";
import { BudgetBreakdown } from "./budget/BudgetBreakdown";
import { BudgetTools } from "./budget/BudgetTools";
import { randomId } from "../lib/uuid";
import { SpendBar } from "./budget/SpendBar";

type SaveCategories = (categories: { categoryId: number; amount: number | null }[]) => Promise<void>;

export function BudgetTargetPage() {
  const { selected } = useBusinessProfiles();
  if (!selected) {
    return (
      <div>
        <PageHead title="Budget target" />
        <EmptyState image="/mascot/01-onboarding/emptydashboard.webp" title="No business yet">
          Set up your business to plan a monthly budget.
        </EmptyState>
      </div>
    );
  }
  return <BusinessBudget key={selected.id} profileId={selected.id} />;
}

function categoryQuestion(category: BudgetCategoryLine) {
  return `What does my ${category.name} spending look like this month?`;
}

function BusinessBudget({ profileId }: { profileId: number }) {
  const { data, error, loading, reload, replace } = useBudget(profileId);
  const ask = useAskFinSight("Budget Target");
  const toast = useToast();
  const [savingNext, setSavingNext] = useState(false);
  const lastSave = useRef<{ key: string; requestId: string } | null>(null);

  async function save(month: string, categories: { categoryId: number; amount: number | null }[]) {
    if (!data) return;
    const revision = month === data.month ? data.revision : data.nextMonth.revision;
    const key = JSON.stringify([profileId, month, revision, categories]);
    if (lastSave.current?.key !== key) lastSave.current = { key, requestId: randomId() };
    const version = revision === undefined ? {} : { expectedRevision: revision, requestId: lastSave.current.requestId };
    try {
      const { data: fresh } = await api.put<BudgetTarget>(`/business-profiles/${profileId}/budgets/${month}`, { categories, ...version });
      replace(fresh);
      lastSave.current = null;
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 409) await reload();
      throw error;
    }
  }

  async function saveNextMonth() {
    if (!data) return;
    setSavingNext(true);
    try {
      // Skip zero recommendations: saving them would turn "no budget" into an explicit ₱0 limit.
      await save(data.nextMonth.month, data.nextMonth.categories
        .filter((c) => c.recommended > 0)
        .map((c) => ({ categoryId: c.categoryId, amount: c.recommended })));
      toast(`Saved ${monthLabel(data.nextMonth.month)} budget`);
    } catch (err) {
      toast(getErrorMessage(err));
    } finally {
      setSavingNext(false);
    }
  }

  const worst = data?.categories.find((c) => c.costBehavior === "VARIABLE" && (c.status === "over" || c.status === "at_risk"));

  return (
    <div>
      <InsightsTabs />
      <PageHead
        title="Budget target"
        subtitle={data ? <>{monthLabel(data.month)}{data.basis.months.length ? ` · ${basisText(data.basis)}` : null}</> : "What to spend this month, by category."}
        actions={
          <Button variant="secondary" size="sm" onClick={() => ask(worst ? categoryQuestion(worst) : "How is my budget looking this month?")}>
            <MessageCircle aria-hidden size={16} />
            Ask FinSight
          </Button>
        }
      />

      <PageTip id="budget-target" title="How your budget is set">
        Each category starts at your average from up to 3 finished months. Average sales can lower the suggested amounts
        for variable costs. Use the pencil to set your own amount.
      </PageTip>

      {error ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-tint-danger p-4 text-sm text-tone-danger ring-1 ring-edge-danger">
          <div><b className="font-semibold">{data ? "Last known budget. Refresh before making changes." : "Budget couldn't load."}</b><p className="mt-0.5">{error}</p></div>
          <Button variant="secondary" size="sm" onClick={() => void reload()}>Try again</Button>
        </div>
      ) : null}

      {loading && !data ? (
        <div className="space-y-4" aria-busy><SkeletonPanel /><SkeletonRows /></div>
      ) : data ? (
        <div className="space-y-6">
          <TotalCard data={data} onRetry={reload}>
            <BudgetTools profileId={profileId} data={data} replace={replace} reload={reload} />
          </TotalCard>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-start">
            <CategoryPanel key={data.month} data={data} onSave={(categories) => save(data.month, categories)} />
            <div className="space-y-6">
              {data.advice.length > 0 ? <AdvicePanel data={data} onAsk={ask} /> : null}
              <NextMonthPanel data={data} saving={savingNext} onUse={() => void saveNextMonth()} />
            </div>
          </div>
        </div>
      ) : null}

      <AskFinSightButton originModule="Budget Target" />
    </div>
  );
}

/** The status as an icon and a word in the same colour: the one thing to read first. */
function StatusHeading({ status, shortfall }: { status: BudgetStatus; shortfall: boolean }) {
  const tone = shortfall ? "over" : status;
  const Icon = BUDGET_ICON[tone];
  return (
    <h2 id="budget-total" className={`flex items-center gap-2 text-lg font-semibold ${BUDGET_TEXT[tone]}`}>
      <Icon aria-hidden size={22} className="shrink-0" />
      {shortfall ? "Budget shortfall" : BUDGET_STATUS[status].label}
    </h2>
  );
}

function TotalCard({ data, onRetry, children }: { data: BudgetTarget; onRetry: () => void; children: ReactNode }) {
  const { total } = data;
  const daysLeft = data.availability?.daysRemaining ?? data.daysInMonth - data.daysElapsed;
  const open = data.availability?.dayBasis === "operating";
  const empty = total.budget === 0 && total.spent === 0 && !data.categories.some(c => c.overridden);
  const color = BUDGET_BAR_COLOR[total.status];
  const headline = budgetHeadline(data);
  return (
    <section aria-labelledby="budget-total" className="card rounded-2xl bg-paper p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        {empty ? <h2 id="budget-total" className="text-lg font-semibold text-ink-900">Set your budget</h2> : <StatusHeading status={total.status} shortfall={!!data.availability?.shortfall} />}
        <p className="text-sm text-ink-500">{daysLeft > 0 ? `${daysLeft} ${open ? "open " : ""}${daysLeft === 1 ? "day" : "days"} left` : open ? "No open days left" : "No days left after today"}</p>
      </div>
      {empty ? (
        <>
          <p className="mt-3 max-w-prose text-sm leading-relaxed text-ink-600">
            {!data.basis.months.length ? "No finished months to average yet. " : null}
            {data.categories.length ? "Set a limit for each category below." : "Add an expense category to start planning."}
          </p>
          {data.availability?.status === "unavailable" || data.availability?.status === "review"
            ? <BudgetBreakdown data={data} onRetry={onRetry} /> : null}
        </>
      ) : (
        <>
          <p className="mt-4 flex flex-wrap items-baseline gap-x-2">
            <span className={`figure break-all text-[2.5rem] font-semibold leading-none tracking-[-0.02em] ${headline.negative ? "text-tone-danger" : "text-ink-900"}`}>
              {formatMoney(headline.amount)}
            </span>
            <span className="text-base font-semibold text-ink-600">{headline.label}</span>
          </p>
          <BudgetBreakdown data={data} onRetry={onRetry} />
          <div className="mt-5">
            <SpendBar
              size="lg"
              spent={total.spent}
              budget={total.budget}
              projected={total.projected}
              status={total.status}
              label={`${formatMoney(total.spent)} spent of a ${formatMoney(total.budget)} budget. On pace for ${formatMoney(total.projected)} by month end.`}
            />
          </div>
          <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <LegendItem swatch={<span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />} label="Spent" value={total.spent} />
            <LegendItem swatch={<span className="h-2.5 w-2.5 rounded-full opacity-30" style={{ backgroundColor: color }} />} label="By month end" value={total.projected} />
            <LegendItem swatch={<span className="h-3 w-0.5 rounded-full bg-ink-900" />} label="Budget" value={total.budget} />
          </dl>
          <StatusCounts data={data} />
        </>
      )}
      {data.basis.capped ? (
        <p className="mt-3 text-xs text-ink-500">FinSight lowered suggested amounts for variable costs using average sales of {formatMoney(data.basis.avgSales)}.</p>
      ) : null}
      {children}
    </section>
  );
}

/** "2 over · 1 heading over · 13 on track": why the total can be on track while a category is not. */
function StatusCounts({ data }: { data: BudgetTarget }) {
  const counts = statusCounts(data.categories);
  const items = (["over", "at_risk", "on_track"] as const).filter((s) => counts[s] > 0);
  if (items.length === 0) return null;
  const words = { over: "over", at_risk: "heading over", on_track: "on track" } as const;
  return (
    <ul aria-label="Categories by status" className="mt-4 flex flex-wrap gap-x-5 gap-y-2 border-t border-paper-200 pt-4 text-sm">
      {items.map((s) => {
        const Icon = BUDGET_ICON[s];
        return (
          <li key={s} className={`flex items-center gap-1.5 font-semibold ${BUDGET_TEXT[s]}`}>
            <Icon aria-hidden size={16} className="shrink-0" />
            <span className="figure">{counts[s]}</span>{" "}
            <span className="font-normal text-ink-600">{counts[s] === 1 ? "category" : "categories"} {words[s]}</span>
          </li>
        );
      })}
    </ul>
  );
}

function LegendItem({ swatch, label, value }: { swatch: ReactNode; label: string; value: number }) {
  return (
    <div className="flex items-center gap-2">
      <span aria-hidden className="inline-flex w-2.5 justify-center">{swatch}</span>
      <dt className="text-ink-500">{label}</dt>
      <dd className="figure font-semibold text-ink-900">{formatMoney(value)}</dd>
    </div>
  );
}

const TIP_LOOK: Record<BudgetAdviceKind, { icon: LucideIcon; color: string }> = {
  variable_over: { icon: BUDGET_ICON.over, color: BUDGET_TEXT.over },
  fixed_over: { icon: BUDGET_ICON.over, color: BUDGET_TEXT.over },
  variable_at_risk: { icon: BUDGET_ICON.at_risk, color: BUDGET_TEXT.at_risk },
  above_sales: { icon: BUDGET_ICON.at_risk, color: BUDGET_TEXT.at_risk },
  spike: { icon: TrendingUp, color: BUDGET_TEXT.at_risk },
  unbudgeted: { icon: BUDGET_ICON.no_budget, color: BUDGET_TEXT.no_budget },
  on_track: { icon: BUDGET_ICON.on_track, color: BUDGET_TEXT.on_track },
};

function AdvicePanel({ data, onAsk }: { data: BudgetTarget; onAsk: (question: string) => void }) {
  const categories = new Map(data.categories.map((c) => [c.categoryId, c]));
  return (
    <Panel title="Tips">
      <ul className="space-y-4">
        {data.advice.map((tip) => {
          const category = tip.categoryId !== null ? categories.get(tip.categoryId) : undefined;
          const { icon: Icon, color } = TIP_LOOK[tip.kind];
          return (
            <li key={`${tip.kind}:${tip.categoryId ?? "all"}`} className="flex gap-3">
              <Icon aria-hidden size={18} className={`mt-0.5 shrink-0 ${color}`} />
              <div className="min-w-0">
                <p className="break-words text-sm leading-relaxed text-ink-800">{tip.message}</p>
                {category ? (
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold">
                    <Link to={budgetRecordsPath(data, category.categoryId)} className="tap-inline link" aria-label={`See ${category.name} records`}>Records</Link>
                    {category.costBehavior === "VARIABLE" ? (
                      <button type="button" className="tap-inline link" aria-label={`Ask FinSight about ${category.name} spending`} onClick={() => onAsk(categoryQuestion(category))}>
                        Ask FinSight
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function CategoryPanel({ data, onSave }: { data: BudgetTarget; onSave: SaveCategories }) {
  const [result, setResult] = useState<{ id: number; conflict: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!result) return;
    const edit = document.getElementById(`edit-budget-${result.id}`);
    const group = edit?.closest("details");
    if (group) group.open = true;
    edit?.focus();
  }, [result]);

  const saveCategory: SaveCategories = async (changes) => {
    const [change] = changes;
    if (!change) return;
    const id = change.categoryId;
    setResult(null);
    try {
      await onSave(changes);
      setResult({ id, conflict: false });
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 409) {
        setResult({ id, conflict: true });
        return;
      }
      throw error;
    }
  };

  if (data.categories.length === 0) {
    return (
      <Panel title="By category">
        <p className="text-sm text-ink-600">
          Add an expense category first. <Link to="/records/categories" className="tap-inline link">Open categories</Link>
        </p>
      </Panel>
    );
  }
  const { active, unspent, unset } = groupCategories(data.categories);
  return (
    <Panel title="By category">
      {result?.conflict ? (
        <p role="alert" className="mb-3 text-sm text-tone-accent">Your budget changed. Check the latest amount before editing again.</p>
      ) : null}
      <div key={data.revision}>
        {active.length > 0 ? (
          <ul className="divide-y divide-paper-200">
            {active.map((line) => <CategoryRow key={line.categoryId} line={line} onSave={saveCategory} availability={data.availability} />)}
          </ul>
        ) : null}
        {unspent.length > 0 ? (
          <FoldedGroup
            title="Not spent yet"
            count={unspent.length}
            amount={unspent.reduce((sum, c) => sum + c.budget, 0)}
            lines={unspent}
            onSave={saveCategory}
          />
        ) : null}
        {unset.length > 0 ? <FoldedGroup title="No budget" count={unset.length} lines={unset} onSave={saveCategory} expanded={!active.length} /> : null}
      </div>
    </Panel>
  );
}

/** A collapsed group of quiet categories: one line until opened, then a compact row each. */
function FoldedGroup({ title, count, amount, lines, onSave, expanded }: {
  expanded?: boolean;
  title: string;
  count: number;
  amount?: number;
  lines: BudgetCategoryLine[];
  onSave: SaveCategories;
}) {
  return (
    <details open={expanded} className="group mt-3 border-t border-paper-200 pt-3">
      <summary className="flex min-h-tap cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-semibold text-ink-800">{title}</span>
        <span className="whitespace-nowrap text-ink-500">{count} {count === 1 ? "category" : "categories"}</span>
        <span className="ml-auto inline-flex items-center gap-2">
          {amount !== undefined ? <span className="figure font-semibold text-ink-700">{formatMoney(amount)}</span> : null}
          <ChevronDown aria-hidden size={16} className="shrink-0 text-ink-500 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </span>
      </summary>
      <ul className="mt-1 divide-y divide-paper-200">
        {lines.map((line) => <CategoryRow key={line.categoryId} line={line} onSave={onSave} compact />)}
      </ul>
    </details>
  );
}

function CategoryRow({ line, onSave, compact = false, availability }: { line: BudgetCategoryLine; onSave: SaveCategories; compact?: boolean; availability?: BudgetTarget["availability"] }) {
  const daily = categoryDaily(line, availability);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputId = `budget-${line.categoryId}`;
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (!editing && restoreFocus.current) {
      editButton.current?.focus();
      restoreFocus.current = false;
    }
  }, [editing]);

  function cancel() {
    if (saving) return;
    restoreFocus.current = true;
    setEditing(false);
  }
  const unset = compact && line.status === "no_budget";
  const flagged = line.status === "over" || line.status === "at_risk";
  const Icon = BUDGET_ICON[line.status];

  async function submit(amount: number | null) {
    setSaving(true);
    setError(null);
    try {
      await onSave([{ categoryId: line.categoryId, amount }]);
      setEditing(false);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const amount = Number(value);
    if (value.trim() === "" || !Number.isFinite(amount) || amount < 0) {
      setError("Enter an amount of zero or more.");
      return;
    }
    void submit(Math.round(amount * 100) / 100);
  }

  return (
    <li className={compact ? "py-2" : "py-3.5 first:pt-0 last:pb-0"}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {flagged ? <Icon aria-hidden size={16} className={`shrink-0 ${BUDGET_TEXT[line.status]}`} /> : null}
        <h3 className="min-w-0 flex-[1_1_6rem] break-words text-sm font-semibold text-ink-900">{line.name}</h3>
        <span className="sr-only">{BUDGET_STATUS[line.status].label}</span>
        {!unset ? (
          <span className={`figure max-w-full break-words text-sm ${compact ? "text-ink-600" : "font-semibold"} ${line.status === "no_budget" ? "text-ink-500" : flagged ? BUDGET_TEXT[line.status] : compact ? "" : "text-ink-900"}`}>
            {compact ? formatMoney(line.budget) : rowAmountText(line)}
          </span>
        ) : null}
        {!editing ? (
          <button
            type="button"
            id={`edit-${inputId}`}
            ref={editButton}
            className="-my-2 -mr-2 inline-flex min-h-tap min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-lg text-sm text-ink-500 hover:text-ink-900"
            onClick={() => { setValue(line.budget > 0 || line.overridden ? String(line.budget) : ""); setError(null); setEditing(true); }}
            aria-label={unset ? `Set limit for ${line.name}` : `Edit ${line.name} budget`}
          >
            <Pencil aria-hidden size={15} />
            {unset ? "Set limit" : null}
          </button>
        ) : null}
      </div>
      {compact ? null : line.status === "no_budget" ? (
        <p className="mt-1 text-xs text-ink-500">No budget yet. Use the pencil to set one.</p>
      ) : (<>
      <div className="mt-2">
        <SpendBar
          spent={line.spent}
          budget={line.budget}
          projected={line.projected}
          status={line.status}
          label={`${line.name}: ${formatMoney(line.spent)} spent of ${formatMoney(line.budget)}`}
        />
      </div>
      <p className="mt-1.5 break-words text-xs text-ink-500">
        <span className="figure text-ink-700">{formatMoney(line.spent)}</span> of{" "}
        <span className="figure text-ink-700">{formatMoney(line.budget)}</span>
        {line.overridden ? " · your amount" : ""}
        {daily !== null ? <> · <span className="figure text-ink-700">{formatMoney(daily)}</span> {availability?.dayBasis === "operating" ? "per open day" : "a day"} in this category</> : null}
      </p>
      </>)}
      {editing ? (
        <form onSubmit={onSubmit} className="mt-3 flex flex-wrap items-end gap-2">
          <div className="w-40">
            <label htmlFor={inputId} className="mb-1 block break-words text-xs font-semibold text-ink-700">{line.name} budget</label>
            <MoneyInput
              id={inputId}
              value={value}
              min={0}
              autoFocus
              disabled={saving}
              aria-describedby={error ? `${inputId}-error` : undefined}
              aria-invalid={error ? true : undefined}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") cancel(); }}
            />
          </div>
          <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          {line.overridden ? (
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => void submit(null)}>
              Use suggested {formatMoney(line.recommended)}
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={cancel}>Cancel</Button>
          {error ? <p id={`${inputId}-error`} role="alert" className="w-full text-xs text-tone-danger">{error}</p> : null}
        </form>
      ) : null}
    </li>
  );
}

function NextMonthPanel({ data, saving, onUse }: { data: BudgetTarget; saving: boolean; onUse: () => void }) {
  const next = data.nextMonth;
  const lines = next.categories.filter((c) => c.recommended > 0 || c.budget > 0);
  const alreadySaved = lines.length > 0 && lines.every((c) => c.overridden && c.budget === c.recommended);
  const month = monthLabel(next.month).split(" ")[0];
  const suggested = lines.reduce((s, c) => s + c.recommended, 0);
  return (
    <Panel title="Next month" action={next.estimate && lines.length > 0 ? <Pill>Estimate</Pill> : undefined}>
      {lines.length === 0 ? (
        <p className="text-sm text-ink-600">Record this month’s expenses to get a suggestion for next month.</p>
      ) : (
        <>
          <p className="figure text-2xl font-semibold leading-none text-ink-900">{formatMoney(suggested)}</p>
          <p className="mt-1.5 text-sm text-ink-600">
            Suggested for {month}.
          </p>
          {next.basis.capped ? (
            <p className="mt-1 text-xs text-ink-500">FinSight lowered suggested amounts for variable costs using average sales of {formatMoney(next.basis.avgSales)}.</p>
          ) : null}
          <div className="mt-4">
            {alreadySaved ? (
              <Callout tone="brand">Saved as your {month} budget.</Callout>
            ) : (
              <Button onClick={onUse} disabled={saving}>{saving ? "Saving…" : `Use for ${month}`}</Button>
            )}
          </div>
          <details className="group mt-4">
            <summary className="tap-inline inline-flex cursor-pointer list-none items-center gap-1 text-sm font-semibold text-ink-700 hover:text-ink-900">
              By category
              <ChevronDown aria-hidden size={16} className="transition-transform group-open:rotate-180 motion-reduce:transition-none" />
            </summary>
            <dl className="mt-2 divide-y divide-paper-200 text-sm">
              {lines.map((c) => (
                <div key={c.categoryId} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                  <dt className="min-w-0 break-words text-ink-700">{c.name}</dt>
                  <dd className="figure font-semibold text-ink-900">
                    {formatMoney(c.recommended)}
                    {c.overridden && c.budget !== c.recommended ? <span className="ml-2 text-xs font-normal text-ink-500">(saved {formatMoney(c.budget)})</span> : null}
                  </dd>
                </div>
              ))}
            </dl>
          </details>
        </>
      )}
    </Panel>
  );
}
