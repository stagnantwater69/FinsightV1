import { useRef, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { ContentScrollView } from "../components/ContentScrollView";
import { Button, Callout, Card, Disclosure, ErrorNote, Field, Money, Screen, T } from "../components/ui";
import { SkeletonCard } from "../components/Skeleton";
import { SectionTitle } from "../components/CoachKit";
import { BudgetBar, BudgetBreakdown, BudgetFigure, BudgetStatusLine, useBudgetColor } from "../components/BudgetVisuals";
import { BudgetHistoryPanel } from "../components/BudgetHistoryPanel";
import { BudgetAlerts, BudgetPlanner } from "../components/BudgetPlanner";
import { AskFinSight } from "../components/AskFinSight";
import { AskFinSightFab } from "../components/AskFinSightFab";
import { useFabClearance } from "../components/floatingTabBarLayout";
import { InsightHeader } from "../components/InsightsShared";
import { Reveal } from "../components/Reveal";
import { TAP_FLOOR } from "../components/touchTarget";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { useAiChat } from "../context/AiChatContext";
import { useTheme } from "../context/ThemeContext";
import { api, ApiError } from "../lib/api";
import { newIdempotencyKey } from "../lib/csvImport";
import { BUDGET_ICON, BUDGET_STATUS, budgetAskQuestion, budgetBasisText, budgetCategoryQuestion, groupCategories, perDay, rowAmountText, statusCounts } from "../lib/budget";
import { formatMoney, MAX_AMOUNT, parseAmountInput } from "../lib/money";
import { monthLabel } from "../lib/reportingPeriod";
import { useInsight } from "../lib/useInsight";
import { openInTab } from "../navigation/openInTab";
import { font, space, typeScale } from "../theme/tokens";
import type { BudgetAdviceKind, BudgetCategoryLine, BudgetStatus, BudgetTarget } from "../lib/types";
import type { InsightsScreenProps } from "../navigation/types";

const ASK_MODULE = "Budget Target" as const;

type SaveBudgets = (month: string, categories: { categoryId: number; amount: number | null }[]) => Promise<void>;

export function BudgetTargetScreen({ navigation }: InsightsScreenProps<"BudgetTarget">) {
  const t = useTheme();
  const fabClearance = useFabClearance();
  const { selected } = useBusinessProfiles();
  const chat = useAiChat();
  const [askOpen, setAskOpen] = useState(false);
  const pending = useRef<{ signature: string; requestId: string } | null>(null);
  const { data, loading, error, load } = useInsight<BudgetTarget>(
    "/insights/budget",
    { businessProfileId: selected?.id },
    [selected?.id],
    { enabled: Boolean(selected) },
  );

  if (!selected) return null;

  const openRecords = (categoryId: number, dates: string[] = []) => {
    if (!data) return;
    openInTab(navigation, "Records", "RecordsList", {
      type: "expense",
      categoryId,
      dateFrom: dates[0] ?? `${data.month}-01`,
      dateTo: dates[dates.length - 1] ?? data.asOf,
    });
  };

  const ask = (question: string) => {
    chat.prepareQuestion(question, undefined, undefined, ASK_MODULE);
    setAskOpen(true);
  };
  // The PUT invalidates this business's cached insights, so the screen reloads itself.
  const save: SaveBudgets = async (month, categories) => {
    const path = `/business-profiles/${selected.id}/budgets/${month}`;
    const expectedRevision = month === data?.month ? data.revision : data?.nextMonth.revision;
    const signature = JSON.stringify([path, expectedRevision, categories]);
    if (pending.current?.signature !== signature) pending.current = { signature, requestId: newIdempotencyKey() };
    try {
      await api.put(path, { categories, ...(expectedRevision == null ? {} : { expectedRevision, requestId: pending.current.requestId }) });
      if (pending.current?.signature === signature) pending.current = null;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) void load();
      throw err;
    }
  };

  return (
    <Screen safeTop>
      <ContentScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl + fabClearance }}>
        <InsightHeader navigation={navigation} active="BudgetTarget" title="Budget target" />
        {data ? (
          <T variant="caption" style={{ marginTop: -space.sm, marginBottom: space.md }}>
            {monthLabel(data.month)}
            {data.basis.months.length ? ` · ${budgetBasisText(data.basis)}` : ""}
          </T>
        ) : null}

        {error && data ? (
          <View style={{ marginBottom: space.md }}>
            <ErrorNote>Showing the last successful result. Refreshing failed: {error}</ErrorNote>
            <Button title="Retry" variant="secondary" onPress={load} style={{ marginTop: space.sm }} />
          </View>
        ) : null}

        {loading && !data ? (
          <View style={{ gap: space.lg }}>
            <SkeletonCard style={{ height: 180 }} />
            <SkeletonCard style={{ height: 260 }} />
          </View>
        ) : error && !data ? (
          <View style={{ gap: space.md }}>
            <ErrorNote>{error}</ErrorNote>
            <Button title="Retry" variant="secondary" onPress={load} />
          </View>
        ) : data ? (
          <Reveal key={`${selected.id}:${data.month}`} style={{ gap: space.xl }}>
            <TotalCard data={data} onRetry={load} onRecords={openRecords} />

            {data.revision !== undefined ? (
              <Card>
                <Disclosure title="Budget history">
                  <BudgetHistoryPanel businessProfileId={selected.id} month={data.month} />
                </Disclosure>
                <Disclosure title="Budget alerts">
                  <BudgetAlerts businessProfileId={selected.id} />
                </Disclosure>
              </Card>
            ) : null}

            <Card>
              <SectionTitle question="By category" icon="pricetags-outline" />
              {data.categories.length === 0 ? (
                <View style={{ marginTop: space.sm }}>
                  <T variant="caption">Add an expense category to start budgeting.</T>
                  <LinkText label="Open expense categories" onPress={() => openInTab(navigation, "Records", "Categories")} />
                </View>
              ) : (
                <>
                  {data.revision !== undefined ? (
                    <BudgetPlanner key={data.total.recommended > 0 ? "suggested" : "manual"} businessProfileId={selected.id} data={data} onRefresh={load} />
                  ) : null}
                  <CategoryGroups key={data.revision} data={data} onSave={(categoryId, amount) => save(data.month, [{ categoryId, amount }])} />
                </>
              )}
            </Card>

            {data.advice.length > 0 ? (
              <Card>
                <SectionTitle question="Tips" icon="bulb-outline" />
                <View style={{ marginTop: space.sm }}>
                  {data.advice.map((tip, index) => {
                    const category = data.categories.find((c) => c.categoryId === tip.categoryId);
                    return (
                      <View key={`${tip.kind}:${tip.categoryId ?? "all"}`} style={{ flexDirection: "row", gap: space.sm, paddingVertical: space.md, borderTopWidth: index === 0 ? 0 : 1, borderTopColor: t.border }}>
                        <TipIcon kind={tip.kind} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <T variant="body">{tip.message}</T>
                          {category ? (
                            <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: space.lg }}>
                              <LinkText
                                label="Records"
                                accessibilityLabel={`See ${category.name} records`}
                                onPress={() => openRecords(category.categoryId)}
                              />
                              {category.costBehavior === "VARIABLE" ? (
                                <LinkText label="Ask FinSight" accessibilityLabel={`Ask FinSight about ${category.name} spending`} onPress={() => ask(budgetCategoryQuestion(category.name))} />
                              ) : null}
                            </View>
                          ) : null}
                        </View>
                      </View>
                    );
                  })}
                </View>
              </Card>
            ) : null}

            <NextMonthCard data={data} onSave={save} />

            <Button title="Ask FinSight about my budget" variant="secondary" onPress={() => ask(budgetAskQuestion(data))} />
          </Reveal>
        ) : null}
      </ContentScrollView>

      <AskFinSightFab onPress={() => (data ? ask(budgetAskQuestion(data)) : setAskOpen(true))} />
      <AskFinSight visible={askOpen} onClose={() => setAskOpen(false)} module={ASK_MODULE} />
    </Screen>
  );
}

const TIP_STATUS: Record<BudgetAdviceKind, BudgetStatus> = {
  variable_over: "over",
  fixed_over: "over",
  variable_at_risk: "at_risk",
  above_sales: "at_risk",
  spike: "at_risk",
  unbudgeted: "no_budget",
  on_track: "on_track",
};

function TipIcon({ kind }: { kind: BudgetAdviceKind }) {
  const status = TIP_STATUS[kind];
  const color = useBudgetColor().text(status);
  return (
    <Ionicons
      name={kind === "spike" ? "trending-up" : BUDGET_ICON[status]}
      size={18}
      color={color}
      style={{ marginTop: 2 }}
      accessibilityElementsHidden
      importantForAccessibility="no"
    />
  );
}

function LinkText({ label, accessibilityLabel, onPress }: { label: string; accessibilityLabel?: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: TAP_FLOOR, justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
    >
      <T style={{ fontSize: typeScale.label, fontFamily: font.sansSemibold, color: t.brandText }}>{label}</T>
    </Pressable>
  );
}

function TotalCard({ data, onRetry, onRecords }: { data: BudgetTarget; onRetry: () => void; onRecords: (categoryId: number, dates: string[]) => void }) {
  const t = useTheme();
  const colors = useBudgetColor();
  const { total } = data;
  const daysLeft = data.availability?.daysRemaining ?? data.daysInMonth - data.daysElapsed;
  const day = data.availability?.dayBasis === "operating" ? "open day" : "day";
  const empty = total.budget === 0 && total.spent === 0 && !data.categories.some((c) => c.overridden);
  const fill = colors.fill(total.status);
  return (
    <Card tint>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: space.sm }}>
        {empty ? <T variant="title" accessibilityRole="header">Set your budget</T> : <BudgetStatusLine status={total.status} shortfall={!!data.availability?.shortfall} large />}
        <T variant="caption">{daysLeft > 0 ? `${daysLeft} ${day}${daysLeft === 1 ? "" : "s"} left` : `No ${day}s left after today`}</T>
      </View>
      {empty ? (
        <T variant="body" style={{ marginTop: space.sm, color: t.textSecondary }}>
          {data.basis.months.length === 0 ? "No finished months to average yet. " : ""}
          {data.categories.length ? "Tap a pencil below to set a category budget." : "Add a category below to get started."}
        </T>
      ) : <BudgetFigure data={data} />}
      <BudgetBreakdown data={data} onRecords={onRecords} onRetry={onRetry} />
      {!empty ? (
        <>
          <View style={{ marginTop: space.lg }}>
            <BudgetBar
              large
              spent={total.spent}
              budget={total.budget}
              projected={total.projected}
              status={total.status}
              label={`${formatMoney(total.spent)} spent of a ${formatMoney(total.budget)} budget. On pace for ${formatMoney(total.projected)} by month end.`}
            />
          </View>
          <View style={{ marginTop: space.md, gap: space.xs }}>
            <LegendRow swatch={<View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: fill }} />} label="Spent" value={total.spent} />
            <LegendRow swatch={<View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: fill, opacity: 0.3 }} />} label="By month end" value={total.projected} />
            <LegendRow swatch={<View style={{ width: 2, height: 12, borderRadius: 1, backgroundColor: t.textPrimary }} />} label="Budget" value={total.budget} />
          </View>
          <StatusCounts data={data} />
        </>
      ) : null}
      {data.basis.capped ? (
        <T variant="caption" style={{ marginTop: space.md }}>
          {`FinSight reduced suggested variable budgets using average sales of ${formatMoney(data.basis.avgSales)}.`}
        </T>
      ) : null}
    </Card>
  );
}

/** "2 over · 1 heading over · 13 on track": why the total can be on track while a category is not. */
function StatusCounts({ data }: { data: BudgetTarget }) {
  const t = useTheme();
  const colors = useBudgetColor();
  const counts = statusCounts(data.categories);
  const items = (["over", "at_risk", "on_track"] as const).filter((s) => counts[s] > 0);
  if (items.length === 0) return null;
  const words = { over: "over", at_risk: "heading over", on_track: "on track" } as const;
  return (
    <View style={{ marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: t.border, gap: space.xs }}>
      {items.map((s) => (
        <View key={s} style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <Ionicons name={BUDGET_ICON[s]} size={16} color={colors.text(s)} accessibilityElementsHidden importantForAccessibility="no" />
          <T style={{ flex: 1, fontSize: typeScale.bodySm, color: t.textSecondary }}>
            <T style={{ fontSize: typeScale.bodySm, fontFamily: font.monoSemibold, color: colors.text(s) }}>{String(counts[s])}</T>
            {` ${counts[s] === 1 ? "category" : "categories"} ${words[s]}`}
          </T>
        </View>
      ))}
    </View>
  );
}

function CategoryGroups({ data, onSave }: { data: BudgetTarget; onSave: (categoryId: number, amount: number | null) => Promise<void> }) {
  const { active, unspent, unset } = groupCategories(data.categories);
  return (
    <View style={{ marginTop: space.sm }}>
      {active.map((line, index) => (
        <CategoryRow key={line.categoryId} line={line} first={index === 0} availability={data.availability} onSave={(amount) => onSave(line.categoryId, amount)} />
      ))}
      {unspent.length > 0 ? (
        <FoldedGroup title="Not spent yet" lines={unspent} amount={unspent.reduce((sum, c) => sum + c.budget, 0)} onSave={onSave} />
      ) : null}
      {unset.length > 0 ? (
        <FoldedGroup title="No budget" lines={unset} defaultOpen={!active.length && (!unspent.length || !data.basis.months.length)} onSave={onSave} />
      ) : null}
    </View>
  );
}

/** A collapsed group of quiet categories: one line until opened, then a compact row each. */
function FoldedGroup({ title, lines, amount, defaultOpen = false, onSave }: {
  title: string;
  lines: BudgetCategoryLine[];
  amount?: number;
  defaultOpen?: boolean;
  onSave: (categoryId: number, amount: number | null) => Promise<void>;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(defaultOpen);
  const count = `${lines.length} ${lines.length === 1 ? "category" : "categories"}`;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: t.border }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${count}${amount !== undefined ? `, ${formatMoney(amount)}` : ""}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={({ pressed }) => ({ minHeight: TAP_FLOOR, flexDirection: "row", alignItems: "center", gap: space.sm, opacity: pressed ? 0.7 : 1 })}
      >
        <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.sm }}>
          <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.textPrimary }}>{title}</T>
          <T variant="caption" style={{ flexGrow: 1 }}>{count}</T>
          {amount !== undefined ? <Money value={amount} size={typeScale.bodySm} weight="semibold" /> : null}
        </View>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color={t.textMuted} accessibilityElementsHidden importantForAccessibility="no" />
      </Pressable>
      {open
        ? lines.map((line) => <CategoryRow key={line.categoryId} line={line} first={false} compact onSave={(value) => onSave(line.categoryId, value)} />)
        : null}
    </View>
  );
}

function LegendRow({ swatch, label, value }: { swatch: ReactNode; label: string; value: number }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
      <View style={{ width: 12, alignItems: "center" }} accessibilityElementsHidden importantForAccessibility="no">{swatch}</View>
      <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: space.sm }}>
        <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>{label}</T>
        <Money value={value} size={typeScale.bodySm} weight="semibold" />
      </View>
    </View>
  );
}

function CategoryRow({ line, first, compact = false, availability, onSave }: { line: BudgetCategoryLine; first: boolean; compact?: boolean; availability?: BudgetTarget["availability"]; onSave: (amount: number | null) => Promise<void> }) {
  const daily = line.status === "on_track" ? perDay(line, availability) : null;
  const t = useTheme();
  const colors = useBudgetColor();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const flagged = line.status === "over" || line.status === "at_risk";

  async function submit(amount: number | null) {
    setSaving(true);
    setError(null);
    try {
      await onSave(amount);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t save this budget.");
    } finally {
      setSaving(false);
    }
  }

  function onSubmit() {
    const amount = parseAmountInput(value);
    const decimals = value.trim().replace(/,/g, "").split(".")[1] ?? "";
    if (amount === null || amount < 0 || amount > MAX_AMOUNT || decimals.length > 2) {
      setError("Enter an amount of zero or more, like 2500.");
      return;
    }
    void submit(amount);
  }

  const editButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Edit ${line.name} budget`}
      onPress={() => { setValue(line.overridden || line.budget > 0 ? String(line.budget) : ""); setError(null); setEditing(true); }}
      style={({ pressed }) => ({ minHeight: TAP_FLOOR, minWidth: TAP_FLOOR, alignItems: "flex-end", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
    >
      <Ionicons name="create-outline" size={20} color={t.textMuted} />
    </Pressable>
  );

  return (
    <View style={{ paddingVertical: compact ? space.xs : space.md, borderTopWidth: first ? 0 : 1, borderTopColor: t.border }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        {flagged ? (
          <Ionicons name={BUDGET_ICON[line.status]} size={16} color={colors.text(line.status)} accessibilityElementsHidden importantForAccessibility="no" />
        ) : null}
        <View
          style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: space.sm }}
          accessible
          accessibilityLabel={`${line.name}, ${BUDGET_STATUS[line.status].label}, ${line.status === "no_budget" ? `no budget set${line.spent > 0 ? `, ${formatMoney(line.spent)} spent` : ""}` : rowAmountText(line)}`}
        >
          <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.textPrimary }}>{line.name}</T>
          <T style={{ fontSize: typeScale.bodySm, fontFamily: font.monoSemibold, fontVariant: ["tabular-nums"], color: line.status === "no_budget" ? t.textMuted : flagged ? colors.text(line.status) : compact ? t.textSecondary : t.textPrimary }}>
            {compact && line.status !== "no_budget" ? formatMoney(line.budget) : rowAmountText(line)}
          </T>
        </View>
        {compact && !editing ? editButton : null}
      </View>
      {compact ? null : (
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        <View style={{ flex: 1 }}>
          {line.status === "no_budget" ? (
            <T variant="caption" style={{ marginTop: space.xs }}>No budget yet. Tap the pencil to set one.</T>
          ) : (<>
          <BudgetBar spent={line.spent} budget={line.budget} projected={line.projected} status={line.status} label={`${line.name}: ${formatMoney(line.spent)} spent of ${formatMoney(line.budget)}`} />
          <T variant="caption" style={{ marginTop: space.xs }}>
            {`${formatMoney(line.spent)} of ${formatMoney(line.budget)}${line.overridden ? " · your amount" : ""}${daily !== null ? ` · ${formatMoney(daily)} per ${availability?.dayBasis === "operating" ? "open " : ""}day in this category` : ""}`}
          </T>
          </>)}
        </View>
        {!editing ? editButton : null}
      </View>
      )}
      {editing ? (
        <View style={{ marginTop: space.sm, gap: space.sm }}>
          <Field
            label={`${line.name} budget (PHP)`}
            value={value}
            onChangeText={(next) => { setValue(next); setError(null); }}
            keyboardType="decimal-pad"
            returnKeyType="done"
            onSubmitEditing={onSubmit}
            error={error}
            editable={!saving}
            autoFocus
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
            <Button title="Save" accessibilityLabel={`Save ${line.name} budget`} onPress={onSubmit} loading={saving} disabled={saving} />
            {line.overridden ? (
              <Button title={`Use suggested ${formatMoney(line.recommended)}`} variant="ghost" onPress={() => void submit(null)} disabled={saving} />
            ) : null}
            <Button title="Cancel" accessibilityLabel={`Cancel editing ${line.name} budget`} variant="ghost" onPress={() => setEditing(false)} disabled={saving} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function NextMonthCard({ data, onSave }: { data: BudgetTarget; onSave: SaveBudgets }) {
  const t = useTheme();
  const next = data.nextMonth;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const lines = next.categories.filter((c) => c.recommended > 0 || c.budget > 0);
  const alreadySaved = lines.length > 0 && lines.every((c) => c.overridden && c.budget === c.recommended);
  const month = monthLabel(next.month).split(" ")[0];

  async function saveAmounts() {
    setSaving(true);
    setError(null);
    try {
      // Skip zero recommendations: saving them would turn "no budget" into an explicit ₱0 limit.
      await onSave(next.month, next.categories
        .filter((c) => c.recommended > 0)
        .map((c) => ({ categoryId: c.categoryId, amount: c.recommended })));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t save next month’s budget.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <SectionTitle
        eyebrow={next.estimate && lines.length > 0 ? "Estimate" : undefined}
        question="Next month"
        icon="calendar-outline"
      />
      {lines.length === 0 ? (
        <T variant="caption" style={{ marginTop: space.sm }}>Record this month’s expenses to get a suggestion for next month.</T>
      ) : (
        <>
          <Money value={lines.reduce((s, c) => s + c.recommended, 0)} size={typeScale.title} weight="semibold" style={{ marginTop: space.md }} />
          <T variant="caption" style={{ marginTop: 2 }}>
            {`Suggested for ${month}.`}
            {next.basis.capped ? ` FinSight reduced variable budgets using average sales of ${formatMoney(next.basis.avgSales)}.` : ""}
          </T>
          <View style={{ marginTop: space.md }}>
            {alreadySaved ? (
              <Callout>{`Saved as your ${month} budget.`}</Callout>
            ) : (
              <Button title={`Use for ${month}`} onPress={() => void saveAmounts()} loading={saving} disabled={saving} />
            )}
            {error ? <ErrorNote>{error}</ErrorNote> : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${month} budget by category`}
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen((v) => !v)}
            style={({ pressed }) => ({ minHeight: TAP_FLOOR, flexDirection: "row", alignItems: "center", gap: space.xs, marginTop: space.sm, opacity: pressed ? 0.7 : 1 })}
          >
            <T style={{ fontSize: typeScale.label, fontFamily: font.sansSemibold, color: t.textPrimary }}>By category</T>
            <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color={t.textMuted} accessibilityElementsHidden importantForAccessibility="no" />
          </Pressable>
          {open ? (
            <View>
              {lines.map((c) => (
                <View key={c.categoryId} style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: space.sm, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: t.border }}>
                  <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>{c.name}</T>
                  <Money value={c.recommended} size={typeScale.bodySm} weight="semibold" />
                </View>
              ))}
            </View>
          ) : null}
        </>
      )}
    </Card>
  );
}
