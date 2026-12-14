import { useState, type FormEvent } from "react";
import { isAxiosError } from "axios";
import { Button } from "../../components/Button";
import { Field, MoneyInput, SelectInput, TextInput } from "../../components/Field";
import { formatMoney } from "../../components/Money";
import { useToast } from "../../components/Toast";
import { api } from "../../lib/api";
import { getErrorMessage } from "../../lib/errors";
import type { BudgetPlanIntent, BudgetPlanPreview, BudgetTarget } from "../../lib/types";
import { randomId } from "../../lib/uuid";
import type { BudgetToolProps } from "./BudgetTools";

type Goal = Exclude<BudgetPlanIntent["kind"], "transfer">;
const goalNames: Record<Goal, string> = {
  cap: "Set a monthly limit",
  reduce: "Reduce spending by a percentage",
  reserve: "Set aside an amount",
  maintain: "Use suggested spending",
};

type Draft = { plan: BudgetPlanIntent; preview: BudgetPlanPreview; requestId: string };

export function BudgetPlan({ data, profileId, replace, reload, transfer, setSaving, onClose }: BudgetToolProps & {
  transfer: boolean; setSaving: (saving: boolean) => void; onClose: () => void;
}) {
  const toast = useToast();
  const [goal, setGoal] = useState<Goal>("cap");
  const [amount, setAmount] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { categories, availability } = data;
  const protectedById = new Map(availability?.protectedByCategory.map(c => [c.categoryId, c.amount]));
  const sources = categories.filter(c => c.costBehavior === "VARIABLE").map(c => ({
    ...c, movable: Math.round((c.remaining - (protectedById.get(c.categoryId) ?? 0)) * 100) / 100,
  })).filter(c => c.movable > 0);
  const limit = sources.find(c => c.categoryId === Number(from))?.movable;
  const suggestion = transfer ? data.suggestedTransfer : null;
  const proposedFrom = sources.find(c => c.categoryId === suggestion?.fromCategoryId);
  const proposedTo = categories.find(c => c.categoryId === suggestion?.toCategoryId);
  const stale = draft && (draft.preview.month !== data.month || (data.revision != null && draft.preview.revision !== data.revision));

  async function preview(event: FormEvent) {
    event.preventDefault();
    const value = Number(amount);
    const plan: BudgetPlanIntent = transfer
      ? { kind: "transfer", fromCategoryId: Number(from), toCategoryId: Number(to), amount: value }
      : goal === "maintain" ? { kind: goal }
      : goal === "reduce" ? { kind: goal, percent: value }
      : { kind: goal, amount: value };
    setBusy(true);
    setSaving(true);
    setError(null);
    try {
      const { data: result } = await api.post<BudgetPlanPreview>("/insights/budget/preview", { businessProfileId: profileId, plan });
      setDraft({ plan, preview: result, requestId: randomId() });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
      setSaving(false);
    }
  }

  async function approve({ plan, preview, requestId }: Draft) {
    setBusy(true);
    setSaving(true);
    setError(null);
    try {
      const { data: fresh } = await api.put<BudgetTarget>(`/business-profiles/${profileId}/budgets/${preview.month}`, {
        categories: preview.categories, plan, expectedRevision: preview.revision, requestId,
      });
      replace(fresh);
      toast(transfer ? "Moved budget between categories" : "Saved monthly goal");
      onClose();
    } catch (err) {
      if (isAxiosError(err) && err.response?.status === 409) {
        setDraft(null);
        await reload();
      }
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
      setSaving(false);
    }
  }

  if (!categories.length) return <p className="text-sm text-ink-600">Add an expense category to start planning.</p>;
  if (transfer && (categories.length < 2 || !sources.length)) {
    return <p className="text-sm text-ink-600">To move budget, you need two categories and unused funds in a flexible category.</p>;
  }

  return (
    <div className="max-w-2xl space-y-3">
      {draft ? (
        <>
          <div aria-live="polite">
            {stale ? <p role="alert">Your budget changed. Review your goal or transfer again.</p> :
              draft.preview.feasible ? <Preview data={data} result={draft.preview} transfer={transfer} /> :
              draft.preview.total >= draft.preview.minimum ? (
                <p className="text-sm text-tone-accent">There's no flexible category for the extra budget. Edit individual limits below.</p>
              ) :
              <p className="text-sm text-tone-accent">
                The minimum budget is <strong className="figure">{formatMoney(draft.preview.minimum)}</strong>.
                {" "}Increase your target by <strong className="figure">{formatMoney(Math.max(0, draft.preview.minimum - draft.preview.total))}</strong> to cover expenses and commitments.
              </p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {draft.preview.feasible && !stale ? (
              <Button size="sm" disabled={busy} onClick={() => void approve(draft)}>
                {busy ? "Saving…" : transfer ? "Confirm transfer" : "Apply goal"}
              </Button>
            ) : null}
            <Button size="sm" disabled={busy} variant="secondary" onClick={() => { setDraft(null); setError(null); }}>Edit</Button>
            <Button size="sm" disabled={busy} variant="ghost" onClick={onClose}>Cancel</Button>
          </div>
        </>
      ) : (
        <form onSubmit={preview}>
          <fieldset disabled={busy}>
            <legend className="mb-3 text-sm text-ink-600">
              {transfer ? "Move unused budget between categories. Your monthly total stays the same." : (
                data.total.recommended > 0 ? <>FinSight suggests <strong className="figure text-ink-900">{formatMoney(data.total.recommended)}</strong> this month. Edit individual limits below.</> :
                  "Enter a monthly limit to preview how it splits across categories."
              )}
            </legend>
            {suggestion && proposedFrom && proposedTo ? (
              <div className="mb-3 flex flex-wrap items-center gap-x-2 break-words text-sm text-ink-700">
                <span>Move <strong className="figure">{formatMoney(suggestion.amount)}</strong> from {proposedFrom.name} to {proposedTo.name}?</span>
                <Button type="button" variant="secondary" size="sm" onClick={() => {
                  setFrom(String(proposedFrom.categoryId));
                  setTo(String(proposedTo.categoryId));
                  setAmount(String(suggestion.amount));
                  setError(null);
                }}>Use suggestion</Button>
              </div>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2">
              {transfer ? (
                <>
                  <Field label="From category">
                    <SelectInput required value={from} onChange={e => { setFrom(e.target.value); if (e.target.value === to) setTo(""); }}>
                      <option value="">Choose a source</option>
                      {sources.map(c => <option key={c.categoryId} value={c.categoryId}>{c.name}</option>)}
                    </SelectInput>
                  </Field>
                  <Field label="To category">
                    <SelectInput required value={to} onChange={e => setTo(e.target.value)}>
                      <option value="">Choose a destination</option>
                      {categories.filter(c => c.categoryId !== Number(from)).map(c => <option key={c.categoryId} value={c.categoryId}>{c.name}</option>)}
                    </SelectInput>
                  </Field>
                </>
              ) : (
                <Field label="Goal">
                  <SelectInput value={goal} onChange={e => { setGoal(e.target.value as Goal); setAmount(""); }}>
                    {Object.entries(goalNames).filter(([key]) => key === "cap" || data.total.recommended > 0).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
                  </SelectInput>
                </Field>
              )}
              {!transfer && goal === "reduce" ? (
                <Field label="Reduction (%)">
                  <TextInput required type="number" min={0.01} max={100} step={0.01} value={amount} onChange={e => setAmount(e.target.value)} />
                </Field>
              ) : transfer || goal !== "maintain" ? (
                <Field label={transfer ? "Amount to move" : goal === "cap" ? "Monthly limit" : "Amount to set aside"}
                  hint={transfer && limit !== undefined ? `Up to ${formatMoney(limit)} after bills.` : undefined}>
                  <MoneyInput required min={transfer || goal === "reserve" ? 0.01 : 0} max={transfer ? limit : goal === "reserve" ? data.total.recommended : undefined}
                    value={amount} onChange={e => setAmount(e.target.value)} />
                </Field>
              ) : null}
            </div>
            {!transfer && (goal === "reserve" || goal === "reduce") ? (
              <p className="mt-2 text-xs text-ink-600">This lowers the suggested total. Your cash balance stays the same.</p>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button type="submit" size="sm">{busy ? "Calculating…" : "Preview changes"}</Button>
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
            </div>
          </fieldset>
        </form>
      )}
      {error ? <p role="alert" className="text-sm text-tone-danger">{error}</p> : null}
    </div>
  );
}

function Preview({ data, result, transfer }: { data: BudgetTarget; result: BudgetPlanPreview; transfer: boolean }) {
  const existing = new Map(data.categories.map(c => [c.categoryId, c]));
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Proposed category limits">
      <table className="w-full text-right text-sm text-ink-800">
        <caption className="pb-2 text-left font-semibold text-ink-900">{transfer ? "Review transfer" : "Review your monthly budget"}</caption>
        <thead><tr><th className="text-left">Category</th><th>Current</th><th>Proposed</th></tr></thead>
        <tbody>
          {result.categories.map(line => {
            const previous = existing.get(line.categoryId);
            if (!previous || previous.budget === line.amount) return null;
            return (
              <tr key={line.categoryId} className="border-b border-paper-200">
                <th scope="row" className="max-w-48 break-words py-2 pr-2 text-left font-normal">{previous.name}</th>
                <td className="figure px-2">{formatMoney(previous.budget)}</td><td className="figure">{formatMoney(line.amount)}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot className="font-semibold"><tr><th className="py-2 text-left">Total</th><td className="figure px-2">{formatMoney(data.total.budget)}</td><td className="figure">{formatMoney(result.total)}</td></tr></tfoot>
      </table>
    </div>
  );
}
