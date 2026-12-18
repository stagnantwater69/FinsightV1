import { useRef, useState } from "react";
import { Button } from "../components/Button";
import { Field, FormError, MoneyInput } from "../components/Field";
import { InfoTip } from "../components/InfoTip";
import { Modal } from "../components/Modal";
import { formatMoney } from "../components/Money";
import { Panel } from "../components/ui";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { MAX_AMOUNT } from "../lib/recordFormValidation";
import { invalidateServerState } from "../lib/serverStateCache";
import type { RecoveryTarget } from "./RecoveryTargetPage";

export interface SalesTarget {
  desiredProfit: number | null;
  monthly: number | null;
  daily: number | null;
  operatingDays: number | null;
  dayBasis: "schedule" | "estimate" | "unavailable";
  week?: { openWeekdays: number[] | null; weekdayCounts: number[]; specialOpenDays: number } | null;
  marginRatio: number | null;
  provisional: boolean;
}

type Props = { data: RecoveryTarget; goal: SalesTarget };

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function useTargetWeek(goal: SalesTarget) {
  const [draft, setDraft] = useState<number[] | null>(null);
  const stored = goal.week?.openWeekdays ?? [];
  const selected = draft ?? stored;
  const changed = draft !== null && selected.join() !== stored.join();
  const days = changed && goal.week
    ? goal.week.weekdayCounts.reduce((total, count, i) => total + (selected.includes(i + 1) ? count : 0), goal.week.specialOpenDays)
    : goal.operatingDays;
  const invalid = changed && !selected.length;
  const toggle = (day: number) => setDraft(selected.includes(day)
    ? selected.filter(d => d !== day) : [...selected, day].sort((a, b) => a - b));
  return {
    selected, changed, invalid, toggle, reset: () => setDraft(null),
    preview: changed ? { ...goal, operatingDays: days, dayBasis: "schedule" as const } : goal,
    count: days ? `${days} open ${days === 1 ? "day" : "days"} this month` : "No open days this month",
    hint: invalid ? "Select at least one day or reset your changes."
      : changed ? "Saving updates this business’s weekly schedule. Holidays and special openings stay the same."
      : goal.week?.openWeekdays ? "Select the days this business opens each week."
      : "Using your monthly estimate. Select your usual open days to set a weekly schedule.",
  };
}

function preview(data: RecoveryTarget, goal: SalesTarget, profit: number) {
  const ratio = goal.marginRatio;
  if (!ratio || ratio <= 0 || !Number.isFinite(ratio)) return { monthly: null, daily: null };
  const cents = profit === 0 && data.target !== null
    ? Math.round(data.target * 100)
    : Math.round((Math.round(data.costs.fixed * 100) + Math.round(profit * 100)) / ratio);
  if (!Number.isSafeInteger(cents)) return { monthly: null, daily: null };
  const days = goal.operatingDays;
  return {
    monthly: cents / 100,
    daily: days && days > 0 && goal.dayBasis !== "unavailable" ? Math.round(cents / days) / 100 : null,
  };
}

function TargetFigures({ data, goal, draft }: Props & { draft?: number }) {
  const { monthly, daily } = draft === undefined ? goal : preview(data, goal, draft);
  const review = goal.provisional || data.status === "needs_review" || data.pending.count > 0 || !!data.undetermined?.count || !!data.undeterminedCost?.count;
  const days = goal.operatingDays;
  const showDaily = monthly !== null && daily !== null && days !== null && days > 0 && goal.dayBasis !== "unavailable";
  const rows = [
    { label: draft === undefined ? "Desired profit" : "Break-even", value: draft === undefined ? goal.desiredProfit : data.target },
    { label: "Monthly sales target", value: monthly },
    ...(showDaily ? [{ label: "Average per open day", value: daily }] : []),
  ];
  return (
    <div className="space-y-2">
      <dl className={draft === undefined ? "grid gap-3 sm:grid-cols-3" : "space-y-2"}>
        {rows.map(({ label, value }) => (
          <div key={label} className={draft === undefined ? "min-w-0" : "flex flex-wrap justify-between gap-x-3"}>
            <dt className="text-sm text-ink-600">{label}</dt>
            <dd className={`figure min-w-0 break-words font-bold ${draft === undefined ? "text-xl" : "text-base"} ${label === "Monthly sales target" ? "text-tone-brand" : "text-ink-900"}`}>
              {value === null ? "Unavailable" : formatMoney(value)}
            </dd>
          </div>
        ))}
      </dl>
      {showDaily && (draft === undefined || !goal.week) && <p className="text-xs text-ink-600">{goal.dayBasis === "estimate" ? "Estimated using" : "Based on"} {days} open {days === 1 ? "day" : "days"} for the full month.</p>}
      {monthly === null ? (
        <p className="text-sm text-ink-700">{goal.marginRatio && goal.marginRatio > 0
          ? "This target is too large to show accurately. Check the costs and profit amount."
          : "You need a positive contribution margin to estimate sales. Check your sales and variable costs."}</p>
      ) : review ? (
        <p className="text-sm font-semibold text-tone-accent">Provisional target. Review this month’s figures before relying on this estimate.</p>
      ) : null}
    </div>
  );
}

export function SalesTargetSummary({ data, goal }: Props) {
  if (goal.desiredProfit === null) return null;
  return (
    <Panel title="Sales target" action={
      <InfoTip title="Sales target" label="About the sales target">
        <p>We add your desired profit to fixed costs and divide by the share of each sale left after variable costs.</p>
        <p>The daily average spreads that target across all open days this month, including days that have already passed.</p>
      </InfoTip>
    }>
      <TargetFigures data={data} goal={goal} />
    </Panel>
  );
}

export function SalesTargetAction({ data, goal, businessProfileId, disabled }: Props & {
  businessProfileId: number; disabled: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const week = useTargetWeek(goal);
  const [error, setError] = useState<string | null>(null);
  const editing = goal.desiredProfit !== null;
  const title = editing ? "Edit Sales Target" : "Add Sales Target";
  const month = new Date(data.month + "-01T00:00:00Z").toLocaleDateString("en-PH", { month: "long", year: "numeric", timeZone: "UTC" });
  const amount = Number(draft);
  const invalid = draft !== "" && (!/^(?:\d+\.?\d{0,2}|\.\d{1,2})$/.test(draft) || amount > MAX_AMOUNT);
  const valid = draft !== "" && !invalid;

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  async function save(desiredProfit: number | null) {
    if (busy || disabled || (desiredProfit !== null && (!valid || week.invalid))) return;
    setBusy(true);
    setError(null);
    try {
      const updateWeek = desiredProfit !== null && week.changed;
      await api.put("/insights/recovery-target/sales-target", {
        businessProfileId, month: data.month, desiredProfit,
        ...(updateWeek ? { openWeekdays: week.selected } : {}),
      });
      invalidateServerState(updateWeek ? { businessProfileId } : { businessProfileId, tags: ["recovery-target"] });
      close();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button ref={trigger} type="button" size="sm" disabled={disabled} aria-haspopup="dialog" onClick={() => {
        week.reset();
        setDraft(goal.desiredProfit?.toString() ?? "");
        setError(null);
        setOpen(true);
      }}>{title}</Button>
      {open && <Modal open title={title} subtitle={month} onClose={close} busy={busy}>
        <form className="space-y-4" noValidate onSubmit={(event) => { event.preventDefault(); void save(amount); }}>
          <Field label="Desired profit" required hint="How much do you want to earn after costs this month? Enter 0 to break even."
            error={invalid ? "Enter 0 to 9,999,999,999.99 with up to two decimal places." : undefined}>
            <MoneyInput value={draft} min={0} max={MAX_AMOUNT} required disabled={busy}
              onChange={event => { setDraft(event.target.value); setError(null); }} />
          </Field>
          {goal.week && (
            <fieldset disabled={busy || disabled} className="min-w-0 space-y-2">
              <legend className="text-sm font-semibold text-ink-900">Operating days</legend>
              <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-7">
                {WEEKDAYS.map((name, i) => {
                  const selected = week.selected.includes(i + 1);
                  return (
                    <button key={name} type="button" aria-label={name} aria-pressed={selected} onClick={() => week.toggle(i + 1)}
                      className={`tap rounded-lg border text-sm font-semibold focus-visible:outline-2 focus-visible:outline-focus ${selected
                        ? "border-edge-brand bg-tint-brand text-tone-brand"
                        : "border-paper-200 text-ink-600 hover:bg-paper-50"}`}>
                      {name.slice(0, 3)}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <span aria-live="polite" className="figure text-sm text-ink-800">{week.count}</span>
                {week.changed && <button className="tap-inline text-sm font-semibold link-action" type="button" onClick={week.reset}>Reset days</button>}
              </div>
              <p className={week.invalid ? "text-sm text-tone-danger" : "text-xs text-ink-600"}>{week.hint}</p>
            </fieldset>
          )}
          <div aria-live="polite" aria-atomic="true">
            {valid && <TargetFigures data={data} goal={week.preview} draft={amount} />}
          </div>
          {error && <FormError>{error}</FormError>}
          <div className="flex flex-wrap justify-end gap-2 border-t border-paper-200 pt-4">
            {editing && <Button type="button" variant="danger" size="sm" className="mr-auto" disabled={busy || disabled}
              onClick={() => void save(null)}>Remove target</Button>}
            <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={close}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy || disabled || !valid || week.invalid}>{busy ? "Saving…" : "Save target"}</Button>
          </div>
        </form>
      </Modal>}
    </>
  );
}
