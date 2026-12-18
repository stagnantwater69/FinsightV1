import { DashboardAnalysis } from "../../components/DashboardAnalysis";
import { Field, SelectInput } from "../../components/Field";
import { useAiChat } from "../../context/AiChatContext";
import { formatMoney, roundMoneyToCentavos } from "../../lib/money";
import type { InstallmentOption, InstallmentTerm } from "../../lib/spendingImpactPlans";

export type SpendingRateFields =
  | { monthlyRate: number; annualRate?: undefined }
  | { annualRate: number; monthlyRate?: undefined };

const EXAMPLE_RATE = 3;

function termLabel(term: number) {
  return term === 1 ? "1 month" : `${term} months`;
}

function tradeoff(a: InstallmentOption, b: InstallmentOption) {
  const [short, long] = a.term < b.term ? [a,b] : [b,a];
  const monthly = roundMoneyToCentavos(short.monthlyPayment - long.monthlyPayment);
  const extra = roundMoneyToCentavos(long.totalCost - short.totalCost);
  const payment = monthly === 0 ? "keeps the same regular payment"
    : `${monthly > 0 ? "lowers" : "raises"} the regular payment by ${formatMoney(Math.abs(monthly))}`;
  const cost = !extra ? "The total cost stays the same."
    : `You pay ${formatMoney(Math.abs(extra))} ${extra > 0 ? "more" : "less"} overall.`;
  return `Going from ${termLabel(short.term)} to ${termLabel(long.term)} ${payment}. ${cost}`;
}

export function SpendingAnalysis({ businessProfileId, purchaseAmount, rates, options, pair, onChange }: {
  businessProfileId: number;
  purchaseAmount: number;
  rates: SpendingRateFields;
  options: InstallmentOption[];
  pair: [InstallmentOption, InstallmentOption];
  onChange: (index: number, term: InstallmentTerm) => void;
}) {
  const { askInNewChat } = useAiChat();
  const rate = rates.annualRate ?? rates.monthlyRate;
  const rateLabel = `${rate}% ${rates.annualRate !== undefined ? "yearly" : "monthly"}`;
  const adjusted = pair.some(o => o.monthlyPayment !== o.lastPayment);
  const summary = tradeoff(...pair) + (adjusted ? " The final payment includes rounding." : "")
    + (rate === EXAMPLE_RATE ? ` Replace the ${rateLabel} example with your quoted rate.` : "");
  const question = `Compare ${pair[0].term} and ${pair[1].term} months for ${formatMoney(purchaseAmount)} at ${rateLabel} flat interest.`;
  return (
    <DashboardAnalysis section="spending" businessProfileId={businessProfileId}
      evidence={{ purchaseAmount, ...rates, options }} summary={summary}>
      <div className="mt-3 grid grid-cols-2 items-end gap-x-3 gap-y-1 sm:flex sm:flex-wrap">
        {pair.map((selected, i) => (
          <Field key={i} label={i ? "Second term" : "First term"}>
            <SelectInput value={selected.term} onChange={event => onChange(i, Number(event.target.value) as InstallmentTerm)}>
              {options.map(o => <option key={o.term} value={o.term}>{termLabel(o.term)}</option>)}
            </SelectInput>
          </Field>
        ))}
        <button type="button" aria-haspopup="dialog" title="Send to Ask FinSight"
          className="link-action col-span-2 inline-flex min-h-tap items-center gap-1 text-sm font-bold"
          onClick={() => askInNewChat("Spending Impact", question)}>
          Compare the trade-offs
        </button>
      </div>
    </DashboardAnalysis>
  );
}
