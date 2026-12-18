import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { InfoTip } from "./InfoTip";
import { Button, Card, Checkbox, Disclosure, ErrorNote, Money, T } from "./ui";
import { useTheme } from "../context/ThemeContext";
import { api, errorMessage } from "../lib/api";
import { FinancialPositionGuide, MarkMonthGuide } from "../lib/figureGuides";
import { availableFundsProvenance, monthlyExpenseBasisProvenance } from "../lib/financialPosition";
import * as haptics from "../lib/haptics";
import { formatMonthLabel } from "../lib/monthKeys";
import type { FinancialPosition } from "../lib/types";
import type { useInsight } from "../lib/useInsight";
import { font, space, typeScale } from "../theme/tokens";

/**
 * Shows the server-owned current figures. Monthly expenses are last month's
 * confirmed expenses once the owner marks it complete, otherwise their
 * starting estimate; the client never recomputes either amount. Mirrors web
 * FinancialPositionPanel.
 */
export function FinancialPositionCard({
  businessProfileId,
  positionState,
  onProfileRefresh,
}: {
  businessProfileId: number;
  positionState: ReturnType<typeof useInsight<FinancialPosition>>;
  onProfileRefresh: () => Promise<void>;
}) {
  const t = useTheme();
  const [returnedPosition, setReturnedPosition] = useState<{
    businessProfileId: number;
    value: FinancialPosition;
    queryUpdatedAtBeforeSave: number | null;
  } | null>(null);
  const position =
    returnedPosition?.businessProfileId === businessProfileId
      ? returnedPosition.value
      : positionState.data;
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [noExpenses, setNoExpenses] = useState(false);
  const active = useRef(true);

  useEffect(() => () => {
    active.current = false;
  }, []);

  useEffect(() => {
    if (
      returnedPosition?.businessProfileId === businessProfileId &&
      positionState.data &&
      positionState.lastUpdatedAt !== returnedPosition.queryUpdatedAtBeforeSave
    ) {
      setReturnedPosition(null);
    }
  }, [businessProfileId, positionState.data, positionState.lastUpdatedAt, returnedPosition]);

  async function save(path: "expense-records-completeness", body: object): Promise<boolean> {
    if (saving) return false;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await api.put<FinancialPosition>(
        `/business-profiles/${businessProfileId}/${path}`,
        body,
        { cacheScope: { businessProfileId } },
      );
      if (!active.current) return false;
      setReturnedPosition({ businessProfileId, value: updated, queryUpdatedAtBeforeSave: positionState.lastUpdatedAt });
      haptics.succeeded();
      void onProfileRefresh().catch(() => undefined);
      return true;
    } catch (err) {
      if (!active.current) return false;
      setSaveError(errorMessage(err));
      haptics.failed();
      // A refusal usually means the month changed underneath the card; show the current facts.
      setReturnedPosition(null);
      void positionState.load();
      return false;
    } finally {
      if (active.current) setSaving(false);
    }
  }

  const basis = position?.monthlyExpenseBasis;
  const noEstimate = basis?.source === "owner_estimate" && position?.ownerEstimate.amount === null;
  const last = position?.previousMonth;
  const lastLabel = last ? formatMonthLabel(last.month) : "";
  const savedMonth = basis?.recordsCompleteThroughMonth ?? null;
  // Only the month right before this one feeds Monthly expenses, so an older mark no longer counts.
  const lastMarked = last !== undefined && savedMonth !== null && savedMonth >= last.month;

  return (
    <Card>
      <Disclosure title="Financial position" summary={
        saveError ?? (positionState.error ? "Couldn’t refresh figures" : saving ? "Saving…" :
          last && !lastMarked && last.recordCount > 0 ? `Check ${lastLabel} before marking it complete` :
          "Business funds and monthly expenses")
      }>
        {position ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs, marginBottom: space.sm }}>
            <T variant="caption">How these figures are calculated</T>
            <InfoTip title="How these figures are worked out" label="How the financial position is worked out">
              <FinancialPositionGuide position={position} />
            </InfoTip>
          </View>
        ) : null}
        {positionState.loading && !position ? <T variant="caption">Loading financial position…</T> : null}
        {positionState.error && !position ? (
          <View style={{ gap: space.sm }}>
            <ErrorNote>{positionState.error}</ErrorNote>
            <Button title="Retry" variant="secondary" onPress={() => void positionState.load()} />
          </View>
        ) : null}

        {position && basis ? (
          <>
            {positionState.error ? <ErrorNote>Showing the last result. Refresh failed: {positionState.error}</ErrorNote> : null}
            <T variant="label" style={{ color: t.ink[700] }}>Recorded available funds</T>
            <Money value={position.availableFunds.calculatedAmount} size={24} weight="semibold" style={{ marginTop: 2 }} />
            <T variant="caption" style={{ marginTop: 4, lineHeight: 18 }}>
              {availableFundsProvenance(position.availableFunds)}
            </T>

            <View style={{ height: 1, backgroundColor: t.border, marginVertical: space.lg }} />

            <T variant="label" style={{ color: t.ink[700] }}>Monthly expenses</T>
            {noEstimate ? (
              <T style={{ marginTop: 2, fontSize: typeScale.bodyLg, fontFamily: font.sansSemibold, color: t.textPrimary }}>Not set yet</T>
            ) : (
              <Money value={basis.amount} size={20} weight="semibold" style={{ marginTop: 2 }} />
            )}
            <T variant="caption" style={{ marginTop: 4, lineHeight: 18 }}>
              {noEstimate
                ? "Record a full month of expenses and mark it complete."
                : basis.source === "owner_estimate"
                  ? "Your starting estimate, until you mark a past month of expenses complete."
                  : monthlyExpenseBasisProvenance(basis)}
            </T>
            {position.previousMonth.missingBills.map((bill) => (
              <T key={bill.label} variant="caption" style={{ marginTop: 4, lineHeight: 18 }}>
                {`No ${bill.label} recorded in ${formatMonthLabel(position.previousMonth.month)}. You recorded it in each of the last ${bill.monthsRecorded} months.`}
              </T>
            ))}

            {last ? (
              lastMarked ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.md }}>
                  <Button
                    title="Remove mark"
                    variant="secondary"
                    loading={saving}
                    disabled={saving}
                    onPress={() => void save("expense-records-completeness", { completeThroughMonth: null, replacing: savedMonth })}
                    style={{ flex: 1 }}
                  />
                  <InfoTip title={`${lastLabel} is marked complete`} label={`About the ${lastLabel} mark`}>
                    <MarkMonthGuide position={position} marked />
                  </InfoTip>
                </View>
              ) : (
                <>
                  {last.awaitingReviewCount > 0 ? (
                    <T variant="caption" style={{ marginTop: space.sm, color: t.statusText.warning, fontFamily: font.sansSemibold }}>
                      {`${last.awaitingReviewCount} ${lastLabel} ${last.awaitingReviewCount === 1 ? "expense needs" : "expenses need"} review first, in Records.`}
                    </T>
                  ) : last.recordCount === 0 ? (
                    <Checkbox
                      label={`I had no expenses in ${lastLabel}`}
                      hint="Only tick this if the month really had none. Monthly expenses would be ₱0.00."
                      checked={noExpenses}
                      onChange={setNoExpenses}
                      style={{ marginTop: space.sm }}
                    />
                  ) : null}
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.md }}>
                    <Button
                      title={`Mark ${lastLabel} complete`}
                      loading={saving}
                      disabled={saving || last.awaitingReviewCount > 0 || (last.recordCount === 0 && !noExpenses)}
                      onPress={() => void save("expense-records-completeness", {
                        completeThroughMonth: last.month,
                        ...(last.recordCount === 0 ? { noExpensesConfirmed: true } : {}),
                      })}
                      style={{ flex: 1 }}
                    />
                    <InfoTip title={`Is ${lastLabel} complete?`} label={`About marking ${lastLabel} complete`}>
                      <MarkMonthGuide position={position} marked={false} />
                    </InfoTip>
                  </View>
                </>
              )
            ) : null}

            {saveError ? <ErrorNote>{saveError}</ErrorNote> : null}
          </>
        ) : null}
      </Disclosure>
    </Card>
  );
}

