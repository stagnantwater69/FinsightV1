import { useAiChat } from "../context/AiChatContext";
import { DashboardAnalysis } from "../components/DashboardAnalysis";
import { formatMoney } from "../components/Money";
import type { RecoveryTarget } from "./RecoveryTargetPage";

const monthName = (key: string) =>
  new Date(`${key}-01T00:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/** This month's figures can back an AI summary: confirmed target, this month's margin, nothing under review. */
function isReliable(data: RecoveryTarget) {
  return data.marginBasis === "this_month" && ["below_target", "reached", "exceeded"].includes(data.status)
    && data.target !== null && data.target > 0 && data.progress !== null && data.remaining !== null
    && data.marginRatio !== null && data.marginRatio > 0 && data.marginRatio <= 1 && data.marginPercent !== null
    && !data.marginWarning && !data.reviewReasons.length && !data.pending.count;
}

const costPer100 = (ratio: number) => formatMoney((1 - ratio) * 100);

function summaryFor(data: RecoveryTarget, reliable: boolean) {
  if (data.pending.count) return "Some expenses are still awaiting review. Check them before relying on this month’s result.";
  if (data.marginBasis === "previous_month") {
    return `This month’s target is an estimate based on ${monthName(data.marginBasisMonth)}’s margin. Record this month’s sales and costs to confirm it.`;
  }
  if (!reliable) {
    if (data.status === "no_positive_margin" || data.marginWarning) return "Supplies & sales costs take up all of this month’s sales, so no amount of sales covers your bills yet. Check whether any purchases cover several months.";
    if (data.status === "no_fixed_costs") return "No monthly bills are recorded or expected yet, so there’s no break-even target to reach this month.";
    if (data.status === "insufficient_data") return "Add this month’s sales and costs to see how much you need to sell.";
    return "Some records need checking before this target can be trusted. Review them in Records, then come back.";
  }
  const share = costPer100(data.marginRatio!);
  if (data.status === "below_target") {
    return data.estimatedProfit < 0
      ? `You’re ${formatMoney(-data.estimatedProfit)} short of covering this month’s bills. At this month’s rate, costs use ${share} of every ₱100 sale. That’s why it takes another ${formatMoney(data.remaining!)} in sales to close the gap.`
      : `At this month’s rate, costs use ${share} of every ₱100 sale. It takes another ${formatMoney(data.remaining!)} in sales to reach break-even.`;
  }
  if (data.status === "reached") return `Your sales have covered this month’s bills. At this month’s rate, each extra ₱100 sold adds about ${formatMoney(data.marginRatio! * 100)} to operating profit.`;
  return `You’re ${formatMoney(data.estimatedProfit)} ahead after this month’s bills. Sales are ${formatMoney(data.salesAboveTarget ?? 0)} above break-even, and costs use ${share} of every ₱100 sale.`;
}

export function RecoveryAnalysis({ businessProfileId, data }: { businessProfileId: number; data: RecoveryTarget }) {
  const { askInNewChat } = useAiChat();
  const reliable = isReliable(data);
  return (
    <DashboardAnalysis
      businessProfileId={businessProfileId}
      section="recovery"
      evidence={reliable ? {
        asOf: data.asOf, status: data.status, target: data.target, sales: data.sales,
        remaining: data.remaining, marginPercent: data.marginPercent,
      } : null}
      summary={summaryFor(data, reliable)}
      questions={[
        data.status === "below_target" ? "Why is there a gap?" : "How is the target set?",
        "Which bills count?",
        "What if sales increase?",
        "How did last month compare?",
      ].map(label => ({ label, ask: () => askInNewChat("Recovery Target", label) }))}
    />
  );
}
