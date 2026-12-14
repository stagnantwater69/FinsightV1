import { useId, useState } from "react";
import { Button } from "../../components/Button";
import { Money, Percent, formatMoney } from "../../components/Money";
import { EMPTY_MARGIN_DRAFT, marginResult, percentText, type MarginResult } from "../../lib/netMargin";

export function GrossMarginPreview({ sales, result }: { sales: number; result: MarginResult | null }) {
  if (!result) return null;

  const loss = result.grossProfit < 0;
  const coveredCost = Math.min(result.costOfGoods, sales);
  const costShare = coveredCost / Math.max(sales, result.costOfGoods) * 100;
  const outcomeColor = loss ? "bg-tone-danger" : "bg-tone-brand";

  return (
    <div className="min-w-0 space-y-3 rounded-lg border border-paper-200 bg-paper p-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <p className="text-sm font-semibold text-ink-900">Gross margin</p>
        <Percent value={result.grossMargin} className={`ml-auto min-w-0 text-right text-2xl font-bold ${loss ? "text-tone-danger" : "text-tone-brand"}`} />
      </div>
      <div aria-hidden="true" className={`h-3 overflow-hidden rounded-full ${outcomeColor}`}>
        <div className="h-full bg-ink-300 motion-safe:transition-[width] motion-safe:duration-200" style={{ width: `${costShare}%` }} />
      </div>
      <dl className="space-y-1.5 text-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <dt className="flex items-baseline gap-2 text-ink-700">
            <span aria-hidden="true" className="size-2 shrink-0 self-center rounded-sm bg-ink-300" />
            {loss ? "Cost covered by sales" : "Cost of goods sold"}
          </dt>
          <dd className="ml-auto font-semibold text-ink-900"><Money value={coveredCost} /></dd>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <dt className="flex items-baseline gap-2 text-ink-700">
            <span aria-hidden="true" className={`size-2 shrink-0 self-center rounded-sm ${outcomeColor}`} />
            {loss ? "Cost beyond sales" : "Gross profit"}
          </dt>
          <dd className="ml-auto font-semibold text-ink-900"><Money value={Math.abs(result.grossProfit)} /></dd>
        </div>
      </dl>
      <p className="border-t border-paper-200 pt-2 text-sm text-ink-700">
        {loss ? "Your sales don’t cover the cost of the goods you sold."
          : result.grossProfit === 0 ? "Sales cover the goods you sold, with nothing left for other costs."
          : "Gross profit is what’s left for rent, bills, and other expenses."}
      </p>
    </div>
  );
}

const EXAMPLE_SALE = 100;
const EXAMPLE_MAX_COST = 140;

export function GrossMarginExample() {
  const [cost, setCost] = useState(60);
  const costId = useId();
  const result = marginResult(EXAMPLE_SALE, 0, { ...EMPTY_MARGIN_DRAFT, costOfGoods: String(cost) });

  return (
    <div className="grid items-start gap-4 sm:grid-cols-2">
      <div className="min-w-0 space-y-3">
        <div>
          <h4 className="text-base font-semibold text-ink-900">Example: A <Money value={EXAMPLE_SALE} decimals={false} /> snack box</h4>
          <p className="mt-1 text-sm text-ink-700">Move the slider to see how the cost of making one box changes your margin.</p>
        </div>
        <div>
          <div className="flex flex-wrap justify-between gap-x-2 text-sm font-semibold text-ink-900">
            <label htmlFor={costId}>Cost to make one box</label>
            <Money value={cost} decimals={false} />
          </div>
          <input
            id={costId}
            type="range"
            min={0}
            max={EXAMPLE_MAX_COST}
            value={cost}
            aria-valuetext={result ? `${formatMoney(cost, { decimals: false })} cost, ${percentText(result.grossMargin)} gross margin` : undefined}
            className="spending-range block w-full"
            onChange={(event) => setCost(event.currentTarget.valueAsNumber)}
          />
          <div aria-hidden="true" className="flex justify-between text-xs text-ink-600">
            <Money value={0} decimals={false} />
            <Money value={EXAMPLE_MAX_COST} decimals={false} />
          </div>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={() => setCost(EXAMPLE_SALE)}>
          Match the selling price
        </Button>
      </div>
      <div aria-live="polite">
        <GrossMarginPreview sales={EXAMPLE_SALE} result={result} />
      </div>
    </div>
  );
}
