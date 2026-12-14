import { useState } from "react";
import { View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { useTheme } from "../context/ThemeContext";
import { formatFinancialDate } from "../lib/financialPosition";
import { formatMoney } from "../lib/money";
import { monthLabel } from "../lib/reportingPeriod";
import type { BudgetHistory } from "../lib/types";
import { useInsight } from "../lib/useInsight";
import { space } from "../theme/tokens";
import { BudgetAmountRow } from "./BudgetVisuals";
import { ChartPlotPressArea, ChartValueReadout, useChartSelection } from "./ChartInteraction";
import { Button, Disclosure, DropdownPill, ErrorNote, SegmentedControl, T } from "./ui";

const ranges = [3, 6, 12].map((value) => ({ value, label: `${value} mo` }));
const chartLabel = "Budget trend";

function BudgetTrend({ days }: { days: BudgetHistory["days"] }) {
  const t = useTheme();
  const hasForecast = days.some((d) => d.forecast !== null);
  const values = days.map((d) => ({
    key: d.date,
    label: formatFinancialDate(d.date),
    values: [
      { label: "Planned", value: d.planned, color: t.textSecondary },
      ...(d.actual == null ? [] : [{ label: "Spent", value: d.actual, color: t.brandText }]),
      ...(d.forecast == null ? [] : [{ label: "Forecast", value: d.forecast, color: t.textPrimary }]),
    ],
  }));
  const selection = useChartSelection(values);
  const max = Math.max(1, ...days.flatMap((d) => [d.planned, d.actual ?? 0, d.forecast ?? 0]));
  const x = (i: number) => 4 + (292 * i) / Math.max(days.length - 1, 1);
  const y = (v: number) => 124 - 120 * v / max;
  function path(key: "planned" | "actual" | "forecast") {
    let line = "";
    days.forEach((day, i) => {
      const value = day[key];
      if (value == null) return;
      const previous = days[i - 1]?.actual;
      if (key === "forecast" && !line && previous != null) line = `M${x(i - 1)},${y(previous)}`;
      line += `${line ? "L" : "M"}${x(i)},${y(value)}`;
    });
    return line;
  }
  if (!days.length) return <T variant="caption">No daily figures for this month.</T>;
  return (
    <View>
      <T variant="caption">{`Solid: spent · Dashed: planned${hasForecast ? " · Dotted: forecast" : ""}`}</T>
      <T variant="caption" style={{ marginTop: space.sm }}>{formatMoney(max)}</T>
      <ChartPlotPressArea selection={selection} count={days.length} chartLabel={chartLabel} accessiblePlot>
        <Svg height={130} width="100%" viewBox="0 0 300 130" preserveAspectRatio="none">
          <Path d="M4,4H296 M4,64H296 M4,124H296" stroke={t.border} />
          <Path d={path("planned")} fill="none" stroke={t.textSecondary} strokeWidth={2} strokeDasharray="7 4" />
          {hasForecast ? <Path d={path("forecast")} fill="none" stroke={t.textPrimary} strokeWidth={2} strokeDasharray="2 4" /> : null}
          {days.some((d) => d.actual !== null) ? <Path d={path("actual")} fill="none" stroke={t.brandText} strokeWidth={3} /> : null}
          {days.map((d, i) => d.actual != null && days[i + 1]?.actual == null ?
            <Circle key={d.date} cx={x(i)} cy={y(d.actual)} r={3} fill={t.brandText} /> : null)}
          {selection.selectedIndex !== null ? <Path d={`M${x(selection.selectedIndex)},4V124`} stroke={t.textPrimary} /> : null}
        </Svg>
      </ChartPlotPressArea>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <T variant="caption">Day 1</T>
        <T variant="caption">{`Day ${days.length}`}</T>
      </View>
      <ChartValueReadout selection={selection} data={values} chartLabel={chartLabel} />
      <Disclosure title="Daily totals">
        {values.map((entry) => (
          <View key={entry.key} style={{ paddingVertical: space.sm, gap: space.xs, borderTopWidth: 1, borderTopColor: t.border }}>
            <T variant="label">{entry.label}</T>
            {entry.values.map((item) => <BudgetAmountRow key={item.label} label={item.label} value={item.value} />)}
          </View>
        ))}
      </Disclosure>
    </View>
  );
}

function MonthComparison({ row }: { row: BudgetHistory["months"][number] }) {
  const t = useTheme();
  const revised = row.source === "estimated" ? "Estimated budget" : "Revised budget";
  const original = row.source === "captured" ? "First captured" : "Original";
  const variance = (base: number) => {
    const difference = row.actual - base;
    return difference === 0 ? "On budget" : `${formatMoney(Math.abs(difference))} ${difference > 0 ? "over" : "under"}`;
  };
  return (
    <View style={{ gap: space.xs, paddingVertical: space.md, borderTopColor: t.border, borderTopWidth: 1 }}>
      <T variant="label" accessibilityRole="header">{monthLabel(row.month)}</T>
      {row.original !== null ? <BudgetAmountRow label={original} value={row.original} /> : null}
      <BudgetAmountRow label={revised} value={row.revised} />
      <BudgetAmountRow label="Spent" value={row.actual} />
      <T variant="caption">{`${variance(row.revised)} vs. ${revised.toLowerCase()}`}</T>
      {row.original !== null && row.original !== row.revised ? <T variant="caption">{`${variance(row.original)} vs. ${original.toLowerCase()}`}</T> : null}
    </View>
  );
}

export function BudgetHistoryPanel({ businessProfileId, month }: { businessProfileId: number; month: string }) {
  const [months, setMonths] = useState(3);
  const [detail, setDetail] = useState(month);
  const [categoryId, setCategoryId] = useState(0);
  const { data, error, load } = useInsight<BudgetHistory>(
    "/insights/budget/history",
    { businessProfileId, months, month: detail, ...(categoryId ? { categoryId } : {}) },
    [businessProfileId, months, detail, categoryId],
  );
  return (
    <View style={{ gap: space.md }}>
      <SegmentedControl options={ranges} value={months} accessibilityLabel="History length"
        onChange={(value) => { setMonths(value); setDetail(month); setCategoryId(0); }} />
      {error ? (
        <>
          <ErrorNote>{error}</ErrorNote>
          <Button title="Reload history" variant="secondary" onPress={load} />
          {categoryId || detail !== month ? <Button title="Show this month" variant="ghost" onPress={() => { setDetail(month); setCategoryId(0); }} /> : null}
        </>
      ) : !data ? <T variant="caption">Loading history…</T> : !data.months.length ? <T variant="caption">No budget history yet.</T> : (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
            <DropdownPill options={[...data.months].reverse().map((m) => ({ value: m.month, label: monthLabel(m.month) }))}
              sheetTitle="Budget month" value={detail} onChange={(value) => { setDetail(value); setCategoryId(0); }} />
            <DropdownPill options={[{ value: 0, label: "All categories" }, ...data.categories.map((c) => ({ value: c.categoryId, label: c.name }))]}
              sheetTitle="Budget category" value={categoryId} onChange={setCategoryId} />
          </View>
          <BudgetTrend days={data.days} />
          <T variant="caption">Planned dates are estimates. Expenses include corrections to past records.</T>
          {[...data.months].reverse().map((row) => <MonthComparison key={row.month} row={row} />)}
        </>
      )}
    </View>
  );
}
