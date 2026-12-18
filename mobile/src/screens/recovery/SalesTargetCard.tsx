import { useRef, useState } from "react";
import { View } from "react-native";
import { Button, Card, Disclosure, ErrorNote, Field, Money, SelectChip, T } from "../../components/ui";
import { api, ApiError, errorMessage } from "../../lib/api";
import { formatMoney, MAX_AMOUNT, parseAmountInput } from "../../lib/money";
import { monthLabel } from "../../lib/reportingPeriod";
import { invalidateServerState } from "../../lib/serverStateCache";
import { space, typeScale } from "../../theme/tokens";
import type { RecoveryTarget } from "../RecoveryTargetScreen";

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
  const cents = profit === 0 && data.target !== null
    ? Math.round(data.target * 100)
    : ratio !== null && ratio > 0 && Number.isFinite(ratio)
      ? Math.round((Math.round(data.costs.fixed * 100) + Math.round(profit * 100)) / ratio)
      : null;
  if (cents === null || !Number.isSafeInteger(cents)) return { monthly: null, daily: null };
  const days = goal.operatingDays;
  return {
    monthly: cents / 100,
    daily: days && days > 0 && goal.dayBasis !== "unavailable" ? Math.round(cents / days) / 100 : null,
  };
}

function SalesFigures({ data, goal, draft }: { data: RecoveryTarget; goal: SalesTarget; draft: number | null }) {
  const { monthly, daily } = draft === null ? goal : preview(data, goal, draft);
  const profit = draft ?? goal.desiredProfit;
  const days = goal.operatingDays;
  const review = goal.provisional || data.status === "needs_review" || data.pending.count > 0 || !!data.undetermined?.count || !!data.undeterminedCost?.count;
  return (
    <View style={{ gap: space.sm }} accessibilityLiveRegion="polite">
      {monthly !== null ? (
        <>
          <T variant="caption">{draft === null ? "Monthly sales target" : "Estimated monthly sales target"}</T>
          <Money value={monthly} weight="semibold" size={typeScale.titleLg} />
          {daily !== null && days !== null && days > 0 && goal.dayBasis !== "unavailable" ? (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: space.xs }}>
                <T>Average per open day</T>
                <Money value={daily} weight="medium" />
              </View>
              {(draft === null || !goal.week) && <T variant="caption">
                {`${goal.dayBasis === "estimate" ? "Estimated using" : "Based on"} ${days} open ${days === 1 ? "day" : "days"} for the full month.`}
              </T>}
            </>
          ) : null}
          {review ? <T variant="caption">Provisional target. Review this month’s figures before relying on it.</T> : null}
          <Disclosure title="How does profit affect my target?">
            <T>Break-even covers costs. To include profit, we add your desired profit to monthly bills and divide by the share of each sale left after supplies and sales costs.</T>
            {profit !== null && goal.marginRatio !== null && goal.marginRatio > 0 ? (
              <T style={{ marginTop: space.sm, fontVariant: ["tabular-nums"], fontSize: typeScale.bodySm }}>
                {`(${formatMoney(data.costs.fixed)} + ${formatMoney(profit)}) ÷ ${Number(goal.marginRatio.toPrecision(5))} ≈ ${formatMoney(monthly)}`}
              </T>
            ) : null}
          </Disclosure>
        </>
      ) : (
        <T>{goal.marginRatio && goal.marginRatio > 0
          ? "This target is too large to show accurately. Check the costs and desired profit."
          : "We need a positive contribution margin to estimate a sales target. Check your sales and variable costs."}</T>
      )}
    </View>
  );
}

export function SalesTargetCard({ businessProfileId, data, goal, disabled }: {
  businessProfileId: number; data: RecoveryTarget; goal: SalesTarget; disabled: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const week = useTargetWeek(goal);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const amount = draft === null ? null : parseAmountInput(draft);
  const valid = draft !== null && amount !== null && amount >= 0 && amount <= MAX_AMOUNT &&
    !draft.trim().startsWith("-") && (draft.trim().split(".")[1]?.length ?? 0) <= 2;
  const refresh = () => invalidateServerState({ businessProfileId, pathPrefixes: ["/insights/recovery-target", "/activity-history"] });

  async function save(desiredProfit: number | null) {
    if (disabled || sending.current || (desiredProfit !== null && (!valid || week.invalid))) return;
    sending.current = true;
    setSaving(true);
    setError(null);
    try {
      const updateWeek = desiredProfit !== null && week.changed;
      await api.put("/insights/recovery-target/sales-target", {
        businessProfileId, month: data.month, desiredProfit,
        ...(updateWeek ? { openWeekdays: week.selected } : {}),
      });
      setDraft(null);
      if (updateWeek) invalidateServerState({ businessProfileId });
      else refresh();
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError && err.status === 409) refresh();
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }

  function edit() {
    week.reset();
    setError(null);
    setDraft(goal.desiredProfit?.toString() ?? "");
  }

  if (draft === null && goal.desiredProfit === null) {
    return <Button title="Add sales target" variant="secondary" onPress={edit} disabled={disabled} />;
  }
  return (
    <Card style={{ gap: space.md }}>
      <T variant="heading" accessibilityRole="header">{`Sales target for ${monthLabel(data.month)}`}</T>
      {draft !== null ? (
        <Field label="Desired profit (₱)" required keyboardType="decimal-pad" value={draft} editable={!saving}
          hint="How much do you want to earn after costs? Enter 0 to break even."
          error={draft.trim() && !valid ? "Enter 0 to 9,999,999,999.99 with up to two decimal places." : undefined}
          onChangeText={(value) => { setDraft(value); setError(null); }} />
      ) : goal.desiredProfit !== null ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: space.xs }}>
          <T>Desired profit</T>
          <Money value={goal.desiredProfit} />
        </View>
      ) : null}
      {draft !== null && goal.week ? (
        <View style={{ gap: space.xs }}>
          <T variant="label">Operating days</T>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
            {WEEKDAYS.map((name, i) => (
              <SelectChip key={name} label={name.slice(0, 3)} accessibilityLabel={name}
                selected={week.selected.includes(i + 1)} disabled={saving || disabled} onPress={() => week.toggle(i + 1)} />
            ))}
          </View>
          <T accessibilityLiveRegion="polite">{week.count}</T>
          {week.invalid ? <ErrorNote>{week.hint}</ErrorNote> : <T variant="caption">{week.hint}</T>}
          {week.changed && <Button title="Reset days" variant="ghost" disabled={saving} onPress={week.reset} />}
        </View>
      ) : null}
      {draft === null || valid ? <SalesFigures data={data} goal={draft === null ? goal : week.preview} draft={amount} /> : null}
      {draft === null ? (
        <Button title="Edit sales target" variant="secondary" disabled={disabled} onPress={edit} />
      ) : (
        <>
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
            <Button title="Cancel" variant="secondary" disabled={saving} onPress={() => setDraft(null)}
              style={{ flexGrow: 1, flexBasis: 96 }} />
            <Button title="Save target" loading={saving} disabled={disabled || saving || !valid || week.invalid}
              onPress={() => void save(amount)} style={{ flexGrow: 2, flexBasis: 128 }} />
          </View>
          {goal.desiredProfit !== null ? (
            <Button title="Remove target" variant="danger" disabled={disabled || saving} onPress={() => void save(null)} />
          ) : null}
        </>
      )}
    </Card>
  );
}
