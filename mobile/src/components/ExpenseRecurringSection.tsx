import { ActivityIndicator, useWindowDimensions, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { ConnectionNotice } from "./ConnectionNotice";
import { ExpenseActionButton } from "./ExpenseActionButton";
import { Button, Card, ErrorNote, ListCardRow, RowIcon, T } from "./ui";
import { listCard } from "../theme/card";
import { formatDueDate, groupSchedules, overdueScheduleCount } from "../lib/recurringAgenda";
import { formatMoney } from "../lib/money";
import { font, radius, space, typeScale } from "../theme/tokens";
import { useTheme } from "../context/ThemeContext";
import type { RecurringPattern, RecurringSchedule } from "../lib/types";
import type { LoadNotice } from "../lib/connectionState";

export function ExpenseRecurringSection({ patternActionError, scheduleState, schedules, candidates, canConfirm, scheduleNotice, refreshSchedules, scheduleRefreshing, openSchedule, confirmPattern, dismissPattern, visibleScheduleIds, visibleCandidateIds }: {
  visibleScheduleIds?: number[];
  visibleCandidateIds?: number[];
  patternActionError: string | null;
  scheduleState: { data: RecurringSchedule[] | null; loading: boolean };
  schedules: RecurringSchedule[] | null;
  candidates: RecurringPattern[];
  canConfirm: boolean;
  scheduleNotice: LoadNotice | null;
  refreshSchedules: () => void | Promise<void>;
  scheduleRefreshing: boolean;
  openSchedule: (scheduleId?: number) => void;
  confirmPattern: (id: number) => void | Promise<void>;
  dismissPattern: (id: number) => void | Promise<void>;
}) {
  const t = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const compact = width >= 360 && fontScale <= 1.1;
  const visibleCandidates = visibleCandidateIds ? candidates.filter((pattern) => visibleCandidateIds.includes(pattern.id)) : candidates;
  const overdue = overdueScheduleCount(schedules ?? []);
  const groups = groupSchedules(schedules ?? []).map((group) => ({ ...group, total: group.items.length, items: visibleScheduleIds ? group.items.filter((schedule) => visibleScheduleIds.includes(schedule.id)) : group.items })).filter((group) => group.items.length > 0);
  const empty = schedules !== null && schedules.length === 0 && candidates.length === 0 && !scheduleState.loading;
  return (
    <>
      <ConnectionNotice notice={scheduleNotice} onRetry={() => void refreshSchedules()} busy={scheduleRefreshing} />
      {patternActionError ? <ErrorNote>{patternActionError}</ErrorNote> : null}
      {schedules === null && !scheduleNotice ? (
        <View style={{ borderWidth: 1, borderColor: t.brandBorder, borderRadius: radius.lg, backgroundColor: t.brandSurface, padding: space.md, gap: space.md }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
            <Ionicons name="repeat-outline" size={24} color={t.textMuted} accessible={false} importantForAccessibility="no" />
            <T variant="heading" accessibilityRole="header" style={{ flex: 1 }}>Repeating payments unavailable</T>
          </View>
          <T style={{ color: t.textSecondary }}>Your payment agenda is unavailable right now. Retry before adding or confirming a repeating payment.</T>
          <Button title="Retry repeating payments" variant="secondary" loading={scheduleRefreshing} onPress={() => void refreshSchedules()} />
        </View>
      ) : null}
      {scheduleState.loading && scheduleState.data === null && schedules !== null ? <ActivityIndicator accessibilityLabel="Loading repeating payments" color={t.brand[600]} /> : null}
      {schedules !== null && schedules.length > 0 ? (
        <View style={{ gap: space.md }}>
          {groups.length > 0 ? (
            // Same header as Duplicate imports on Review: title left, count chip right.
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <T accessibilityRole="header" style={{ flex: 1, fontSize: typeScale.body, fontFamily: font.sansSemibold, color: t.textPrimary }}>Repeating payments</T>
              {overdue > 0 ? (
                <View style={{ borderRadius: radius.full, paddingHorizontal: space.md, paddingVertical: space.xs, backgroundColor: t.statusSurface.warning }}>
                  <T style={{ fontSize: typeScale.caption, fontFamily: font.sansSemibold, color: t.statusText.warning }}>{`${overdue} overdue`}</T>
                </View>
              ) : null}
            </View>
          ) : null}
          {groups.map((group) => {
            const warning = group.key === "OVERDUE";
            const paused = group.key === "PAUSED";
            // Colour only where it means something: overdue is red, the rest stays quiet.
            const color = warning ? t.statusText.serious : t.textMuted;
            return (
              <View key={group.key} style={{ gap: space.sm }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
                  <Ionicons name={warning ? "alert-circle-outline" : paused ? "pause-circle-outline" : "time-outline"} size={16} color={color} />
                  <T accessibilityRole="header" style={{ fontSize: typeScale.label, fontFamily: font.sansMedium, color, flex: 1 }}>{group.title} · {group.total}</T>
                </View>
                {group.items.map((schedule) => (
                  <ListCardRow
                    key={schedule.id}
                    icon={paused ? "pause" : "repeat"}
                    title={schedule.label}
                    // When and how often first, coloured only when overdue; who and what after it.
                    subtitle={<><T variant="caption" style={{ fontFamily: font.sansMedium, color: warning ? t.statusText.serious : t.textSecondary }}>{paused ? `Paused · Next date ${formatDueDate(schedule.nextDueDate)}` : `Due ${formatDueDate(schedule.nextDueDate)}`}</T>{[` · Every ${schedule.intervalDays} days`, schedule.categoryName, schedule.vendor].filter(Boolean).join(" · ")}</>}
                    amount={formatMoney(schedule.expectedAmount)}
                    accessibilityLabel={`${schedule.label}, ${formatMoney(schedule.expectedAmount, { decimals: true })}, due ${formatDueDate(schedule.nextDueDate)}, ${schedule.isActive ? group.title : "paused"}. Edit this payment.`}
                    onPress={() => openSchedule(schedule.id)}
                  />
                ))}
              </View>
            );
          })}
          <ExpenseActionButton title="Add a repeating payment" variant="secondary" onPress={() => openSchedule()} />
        </View>
      ) : null}
      {empty ? (
        <Card style={{ gap: space.md }}>
          <T variant="heading" accessibilityRole="header">No repeating payments yet</T>
          <T style={{ color: t.textSecondary }}>Add rent, wages or another regular expense. FinSight will watch its due date.</T>
          <ExpenseActionButton title="Add a repeating payment" variant="primary" onPress={() => openSchedule()} />
        </Card>
      ) : null}
      {schedules !== null && schedules.length === 0 && candidates.length > 0 && !scheduleState.loading ? (
        <View style={{ gap: space.md }}>
          <T variant="heading" accessibilityRole="header">No confirmed payments yet</T>
          <ExpenseActionButton title="Add a repeating payment" variant="secondary" onPress={() => openSchedule()} />
        </View>
      ) : null}
      {visibleCandidates.length > 0 ? (
        <View style={{ gap: space.md, marginTop: space.sm }}>
          <View style={{ gap: space.xs }}>
            <T variant="heading" accessibilityRole="header" style={{ color: t.textPrimary }}>Possible repeating payments</T>
            <T style={{ color: t.textSecondary }}>{canConfirm ? "Based on your recent expenses. Confirm a pattern to watch its due date." : "Patterns found in your records. You can dismiss a wrong match."}</T>
          </View>
          {visibleCandidates.map((pattern) => (
            <View key={pattern.id} style={{ ...listCard(t), gap: space.md }}>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.md }}>
                <RowIcon name="repeat" />
                <View style={{ flex: 1, gap: 2 }}>
                  <T numberOfLines={2} style={{ fontSize: typeScale.body, fontFamily: font.sansSemibold, color: t.textPrimary }}>{pattern.description}</T>
                  <T style={{ fontSize: typeScale.bodyLg, fontFamily: font.monoSemibold, fontVariant: ["tabular-nums"], color: t.textPrimary }}>{formatMoney(pattern.expectedAmount, { decimals: true })}</T>
                  <T style={{ fontSize: typeScale.caption, color: t.textSecondary }}>Expected {formatDueDate(pattern.nextExpectedDate)} · About every {pattern.intervalDays} days</T>
                  <T variant="caption">{[pattern.category.name, pattern.vendor].filter(Boolean).join(" · ")}</T>
                </View>
              </View>
              <View style={{ gap: space.sm, flexDirection: compact ? "row" : "column" }}>
                {canConfirm ? <View style={compact ? { flex: 1 } : undefined}><ExpenseActionButton title="Confirm" style={compact ? { flexGrow: 1 } : undefined} variant="brand" onPress={() => void confirmPattern(pattern.id)} /></View> : null}
                <View style={compact ? { flex: 1 } : undefined}><ExpenseActionButton title="Not recurring" style={compact ? { flexGrow: 1 } : undefined} variant="secondary" onPress={() => void dismissPattern(pattern.id)} /></View>
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}
