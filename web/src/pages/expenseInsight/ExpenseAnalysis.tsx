import { DashboardAnalysis } from "../../components/DashboardAnalysis";
import { useAiChat } from "../../context/AiChatContext";
import { formatMoney, roundMoneyToCentavos } from "../../lib/money";
import type { PeriodSelection } from "../../lib/reportingPeriod";
import type { CategoryTrend, ExpenseBehavior } from "../../lib/types";

type Props = {
  businessProfileId: number;
  data: ExpenseBehavior;
  selection: PeriodSelection;
  refreshing: boolean;
};

function movement(row: CategoryTrend) {
  return `${row.categoryName} ${row.change > 0 ? "rose" : "fell"} by ${formatMoney(Math.abs(row.change))}`;
}

function describe(rows: CategoryTrend[], comparable: boolean, delta: number) {
  const [first] = rows;
  if (!first) return "There is no category detail for this period.";
  if (!comparable) {
    return `${first.categoryName} accounts for the largest share of recorded spending across ${first.recordCount} ${first.recordCount === 1 ? "entry" : "entries"}. There’s no earlier spending here to compare it with.`;
  }
  const up = rows.find(r => r.change > 0);
  const down = rows.find(r => r.change < 0);
  if (up && down) {
    const overall = !delta ? "Overall spending stayed flat."
      : `Across all categories, spending ${delta > 0 ? "rose" : "fell"} by ${formatMoney(Math.abs(delta))}.`;
    return `${movement(up)} while ${movement(down)}. ${overall}`;
  }
  if (!up && !down) return "The recorded amounts in each category stayed the same across both periods.";
  const largest = rows.reduce((a, b) => a.current > b.current ? a : b);
  const steady = largest.change === 0 && largest.current > 0;
  return `${movement(first)}. ${steady ? largest.categoryName + " is still the largest expense, but its total stayed the same."
    : rows.filter(r => r.change !== 0).length === 1 ? "This accounts for the entire change in spending."
    : "This was the biggest change in pesos across your categories."}`;
}

export function ExpenseAnalysis({ data, businessProfileId, selection, refreshing }: Props) {
  const { askInNewChat } = useAiChat();
  const comparable = selection.kind !== "all" && data.totals.previous > 0;
  const rows = [...data.categoryTrends].sort((a,b) =>
    comparable ? Math.abs(b.change) - Math.abs(a.change) : b.current - a.current);
  const period = data.period;
  const delta = roundMoneyToCentavos(data.totals.current - data.totals.previous);
  const count = rows.reduce((sum, r) => sum + r.recordCount, 0);
  const summary = describe(rows, comparable, delta);
  const evidence = !refreshing && period && count ? { selection, period, totals: data.totals, categories: data.categoryTrends } : null;
  return (
    <DashboardAnalysis businessProfileId={businessProfileId} section="expense" evidence={evidence} summary={summary}
      questions={[
        comparable ? "What changed most?" : "Where did the money go?",
        "Is this unusual?",
        "Which records matter?",
        "What’s included?",
      ].map(label => ({ label, ask: () => askInNewChat("Expense Insights", label, selection) }))}
    />
  );
}
