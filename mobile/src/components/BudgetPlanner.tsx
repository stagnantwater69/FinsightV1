import { useState } from "react";
import { View } from "react-native";
import { api, ApiError, errorMessage } from "../lib/api";
import { newIdempotencyKey } from "../lib/csvImport";
import { formatMoney, MAX_AMOUNT, parseAmountInput } from "../lib/money";
import { useInsight } from "../lib/useInsight";
import type { BudgetAlertPreferences, BudgetPlanIntent, BudgetPlanPreview, BudgetTarget } from "../lib/types";
import { font, space, typeScale } from "../theme/tokens";
import { BudgetAmountRow } from "./BudgetVisuals";
import { Button, Callout, CategorySelect, Checkbox, ErrorNote, Field, SelectChip, T } from "./ui";

const goals = [
  { kind: "maintain", label: "Use suggested budget" },
  { kind: "reduce", label: "Reduce by %" },
  { kind: "cap", label: "Spending limit" },
  { kind: "reserve", label: "Set aside" },
] as const;

type Props = { businessProfileId: number; data: BudgetTarget; onRefresh: () => void };
type Quote = { plan: BudgetPlanIntent; result: BudgetPlanPreview; requestId: string };

export function BudgetPlanner({ businessProfileId, data, onRefresh }: Props) {
  const [kind, setKind] = useState<BudgetPlanIntent["kind"] | null>(null);
  const [raw, setRaw] = useState("");
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const availability = data.availability?.status;
  if (availability === "review" || availability === "unavailable") {
    return (
      <T variant="caption" style={{ marginTop: space.sm }}>
        {availability === "review"
          ? "Check unpaid bills above before setting a goal or transferring budget."
          : "Retry the estimate above to use goals and transfers."}
      </T>
    );
  }
  const transfer = kind === "transfer";
  const hasSuggestion = data.total.recommended > 0;
  const stale = quote && (quote.result.month !== data.month || quote.result.revision !== data.revision);
  const categories = data.categories.map((c) => ({ id: c.categoryId, name: c.name }));
  const protectedAmounts = new Map(data.availability?.protectedByCategory.map((p) => [p.categoryId, p.amount]));
  const sources = data.categories.flatMap((c) => {
    const room = Math.round(c.remaining * 100) - Math.round((protectedAmounts.get(c.categoryId) ?? 0) * 100);
    return c.costBehavior === "VARIABLE" && room > 0 ? [{ id: c.categoryId, name: c.name, room }] : [];
  }).sort((a, b) => b.room - a.room);
  const source = sources.find((c) => c.id === from);
  const proposed = data.suggestedTransfer;
  const donor = sources.find((c) => c.id === proposed?.fromCategoryId);
  const recipient = categories.find((c) => c.id === proposed?.toCategoryId);
  const suggestion = proposed && donor && recipient && proposed.amount <= donor.room / 100 && data.availability?.status === "ready"
    ? { donor, recipient, amount: proposed.amount } : null;
  const label = kind === "reduce" ? "Reduction (%)" : transfer ? "Transfer amount (PHP)" :
    kind === "reserve" ? "Amount to set aside (PHP)" : "Spending limit (PHP)";

  function choose(next: typeof kind) {
    if (next === kind) return;
    setKind(next);
    setRaw("");
    setFrom(null);
    setTo(null);
    setQuote(null);
    setError(null);
    setSaved(false);
  }

  async function preview() {
    if (!kind || busy) return;
    let plan: BudgetPlanIntent;
    if (kind === "maintain") plan = { kind };
    else {
      const amount = parseAmountInput(raw);
      if (amount === null || amount < 0 || (amount === 0 && kind !== "cap") ||
          amount > MAX_AMOUNT || (raw.trim().split(".")[1]?.length ?? 0) > 2 || (kind === "reduce" && amount > 100)) {
        setError(kind === "reduce" ? "Enter a percentage from 0.01 to 100." :
          kind === "cap" ? "Enter a limit of zero or more, with up to two decimal places." : "Enter a positive amount with up to two decimal places.");
        return;
      }
      if (kind === "reserve" && amount > data.total.recommended) {
        setError("Choose an amount within the suggested budget.");
        return;
      }
      if (kind === "transfer") {
        if (!source || !to || source.id === to) {
          setError("Choose two different categories with room in the source budget.");
          return;
        }
        if (Math.round(amount * 100) > source.room) {
          setError(`You can transfer up to ${formatMoney(source.room / 100)} from ${source.name}.`);
          return;
        }
        plan = { kind, fromCategoryId: source.id, toCategoryId: to, amount };
      } else plan = kind === "reduce" ? { kind, percent: amount } : { kind, amount };
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.post<BudgetPlanPreview>("/insights/budget/preview", { businessProfileId, plan });
      if (result.month !== data.month || result.revision !== data.revision) {
        onRefresh();
        setError("Your budget changed. Review the new amounts and preview again.");
      } else if (!result.feasible) {
        setError(result.minimum > result.total
          ? `This goal falls below the minimum budget of ${formatMoney(result.minimum)}. Increase the target by ${formatMoney(result.minimum - result.total)}.`
          : "There are no flexible categories to allocate this amount. Edit category limits directly.");
      } else {
        setQuote({ result, plan, requestId: newIdempotencyKey() });
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!quote || busy || stale) return;
    setBusy(true);
    setError(null);
    try {
      const { result, plan, requestId } = quote;
      await api.put(`/business-profiles/${businessProfileId}/budgets/${result.month}`, {
        categories: result.categories, plan, expectedRevision: result.revision, requestId,
      });
      choose(null);
      setSaved(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setQuote(null);
        onRefresh();
      }
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const changes = quote?.result.categories.flatMap(({ categoryId, amount }) => {
    const current = data.categories.find((c) => c.categoryId === categoryId);
    return current && current.budget !== amount ? [{ ...current, amount }] : [];
  }) ?? [];

  return (
    <View style={{ gap: space.sm, marginTop: space.md }}>
      {!kind ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
          <Button title="Set a goal" variant="secondary" onPress={() => choose(hasSuggestion ? "maintain" : "cap")} />
          {categories.length > 1 && sources.length > 0 ? <Button title="Transfer budget" variant="secondary" onPress={() => choose("transfer")} /> : null}
        </View>
      ) : quote ? (
        <>
          <T variant="label" accessibilityRole="header">{transfer ? "Review transfer" : "Review goal"}</T>
          <BudgetAmountRow label="Current budget" value={data.total.budget} />
          <BudgetAmountRow label="New budget" value={quote.result.total} />
          {changes.map((c) => (
            <View key={c.categoryId}>
              <T variant="label">{c.name}</T>
              <T style={{ fontFamily: font.monoMedium, fontSize: typeScale.bodySm }}>{`${formatMoney(c.budget)} to ${formatMoney(c.amount)}`}</T>
            </View>
          ))}
          {!changes.length ? <T variant="caption">These limits already match your current budget.</T> : null}
          {stale ? <ErrorNote>Your budget changed. Edit the plan and preview it again.</ErrorNote> : null}
          <Button title="Apply changes" loading={busy} disabled={!!stale} onPress={() => void approve()} />
          <Button title="Edit plan" variant="secondary" disabled={busy} onPress={() => { setQuote(null); setError(null); }} />
        </>
      ) : (
        <>
          {transfer ? (
            <>
              <T variant="caption">Only the category limits change. The total stays the same.</T>
              {suggestion && !from && !to && !raw ? (
                <>
                  <T variant="label">{`Move ${formatMoney(suggestion.amount)} from ${suggestion.donor.name} to ${suggestion.recipient.name}?`}</T>
                  <Button title="Use suggestion" variant="secondary" onPress={() => {
                    setFrom(suggestion.donor.id);
                    setTo(suggestion.recipient.id);
                    setRaw(String(suggestion.amount));
                    setError(null);
                  }} />
                </>
              ) : null}
              {sources.length === 0 ? <T variant="label">No flexible categories have room to transfer.</T> : (
                <>
                  <CategorySelect options={sources} value={from} onChange={(id) => { setFrom(id); setError(null); if (id === to) setTo(null); }}
                    sheetTitle="Transfer from" accessibilityContext="Transfer from" placeholder="Transfer from" disabled={busy} />
                  {source && !error ? <T variant="caption">{`Up to ${formatMoney(source.room / 100)} available to transfer.`}</T> : null}
                  <CategorySelect options={categories.filter((c) => c.id !== from)} value={to} onChange={(id) => { setTo(id); setError(null); }}
                    sheetTitle="Transfer to" accessibilityContext="Transfer to" placeholder="Transfer to" disabled={busy} />
                </>
              )}
            </>
          ) : !hasSuggestion ? (
            <T variant="caption">Enter your monthly limit to preview how it splits across categories.</T>
          ) : (
            <>
              <BudgetAmountRow label="Suggested budget" value={data.total.recommended} />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
                {goals.map((g) => <SelectChip key={g.kind} label={g.label} selected={kind === g.kind} disabled={busy} onPress={() => choose(g.kind)} />)}
              </View>
              <T variant="caption">{kind === "reserve" ? "This lowers the suggested budget without moving cash." :
                kind === "reduce" ? "Apply a percentage cut to the suggested budget." : "For custom amounts, edit individual categories below."}</T>
            </>
          )}
          {kind !== "maintain" && (!transfer || sources.length > 0) ? (
            <Field label={label} value={raw} onChangeText={(value) => { setRaw(value); setError(null); }} keyboardType="decimal-pad" editable={!busy} />
          ) : null}
          <Button title="Preview changes" disabled={transfer && !sources.length} loading={busy} onPress={() => void preview()} />
        </>
      )}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {saved ? <Callout>Budget updated.</Callout> : null}
      {kind ? <Button title="Cancel" variant="ghost" disabled={busy} onPress={() => choose(null)} /> : null}
    </View>
  );
}

const alertPath = "/insights/budget/alerts";

export function BudgetAlerts({ businessProfileId }: { businessProfileId: number }) {
  const { data, error, load } = useInsight<BudgetAlertPreferences>(alertPath, { businessProfileId }, [businessProfileId]);
  const [draft, setDraft] = useState<BudgetAlertPreferences | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (error) return <><ErrorNote>{error}</ErrorNote><Button title="Reload alerts" onPress={load} /></>;
  const preferences = draft ?? data;
  if (!preferences) return <T variant="caption">Loading alerts…</T>;
  const thresholds = [...new Set([75, 90, 100, ...preferences.thresholds])].sort((a,b) => a-b);
  function edit(changes: Partial<BudgetAlertPreferences>) {
    if (!preferences) return;
    setSaved(false);
    setFailure(null);
    setDraft({ ...preferences, ...changes });
  }
  async function save() {
    if (busy || !preferences) return;
    setBusy(true);
    setFailure(null);
    try {
      const updated = await api.put<BudgetAlertPreferences>(alertPath, { businessProfileId, preferences });
      setDraft(updated);
      setSaved(true);
    } catch (err) {
      setFailure(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={{ gap: space.sm }}>
      <T variant="caption">Notify me when I use this much of my monthly budget</T>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
        {thresholds.map((threshold) => {
          const selected = preferences.thresholds.includes(threshold);
          return <SelectChip key={threshold} label={`${threshold}%`} selected={selected} disabled={busy || (!selected && preferences.thresholds.length >= 3)}
            onPress={() => edit({ thresholds: selected ? preferences.thresholds.filter((n) => n !== threshold) : [...preferences.thresholds, threshold].sort((a,b) => a-b) })} />;
        })}
      </View>
      <Checkbox label="Likely to go over budget" checked={preferences.forecast} disabled={busy} onChange={(forecast) => edit({ forecast })} />
      <Checkbox label="Upcoming bills exceed the budget" checked={preferences.bills} disabled={busy} onChange={(bills) => edit({ bills })} />
      <Checkbox label="Include individual categories" checked={preferences.categories} disabled={busy} onChange={(categories) => edit({ categories })} />
      {failure ? <ErrorNote>{failure}</ErrorNote> : null}
      {saved ? <Callout>Alert settings saved.</Callout> : null}
      <Button title="Save alerts" onPress={() => void save()} loading={busy} disabled={!draft || saved} />
    </View>
  );
}
