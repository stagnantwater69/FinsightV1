import { formatMoney, roundMoneyToCentavos } from "./money";

/**
 * The Net calculator: gross margin from a total cost of goods, or per item
 * from units sold and the cost of one item. Every input is typed by the
 * owner; FinSight records neither, so results are worded as theirs.
 * Kept identical in web/src/lib and mobile/src/lib.
 */

/** Mirrors MAX_AMOUNT in both clients (a Decimal(12,2) column). */
const MAX_MONEY = 9_999_999_999.99;
const MAX_UNITS = 1_000_000;

export type MarginMode = "total" | "item";
export interface MarginDraft { mode: MarginMode; costOfGoods: string; units: string; costPerItem: string }
export const EMPTY_MARGIN_DRAFT: MarginDraft = { mode: "total", costOfGoods: "", units: "", costPerItem: "" };
export type MarginErrors = Partial<Record<"costOfGoods" | "units" | "costPerItem", string>>;

export interface MarginResult {
  costOfGoods: number;
  grossProfit: number;
  /** Percent of sales. */
  grossMargin: number;
  /**
   * Recorded expenses beyond the cost of goods, assuming the goods are among them.
   * When the cost entered is larger than every recorded expense it cannot be, so all of them count.
   */
  otherCosts: number;
  /** The cost of goods entered is more than every recorded expense, so it is counted on top of them. */
  costExceedsExpenses: boolean;
  perItem: {
    units: number;
    averagePrice: number;
    costPerItem: number;
    profitPerItem: number;
    /** Items that cover the other costs at this profit per item; null when an item earns nothing. */
    breakEvenUnits: number | null;
  } | null;
  /** Sales that cover the other costs at this margin; null when the margin is zero or less. */
  breakEvenSales: number | null;
  /** Where the gap is: each sale itself, the other costs, or neither. */
  diagnosis: "per-item" | "other-costs" | "covered";
}

function readMoney(raw: string): number | null | undefined {
  const value = raw.trim().replace(/,/g, "");
  if (value === "") return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return undefined;
  const amount = Number(value);
  return amount <= MAX_MONEY ? amount : undefined;
}

const MONEY_ERROR = "Enter ₱0 to ₱9,999,999,999.99 using up to 2 decimal places.";

/** The draft's numbers, or the error under each field. Blank fields are not errors, just not ready. */
export function readMarginDraft(draft: MarginDraft): { costOfGoods: number | null; units: number | null; costPerItem: number | null; errors: MarginErrors } {
  const errors: MarginErrors = {};
  const costOfGoods = readMoney(draft.costOfGoods);
  const costPerItem = readMoney(draft.costPerItem);
  const unitsText = draft.units.trim().replace(/,/g, "");
  const units = unitsText === "" ? null : /^\d+$/.test(unitsText) && Number(unitsText) >= 1 && Number(unitsText) <= MAX_UNITS ? Number(unitsText) : undefined;
  if (draft.mode === "total" && costOfGoods === undefined) errors.costOfGoods = MONEY_ERROR;
  if (draft.mode === "item" && costPerItem === undefined) errors.costPerItem = MONEY_ERROR;
  if (draft.mode === "item" && units === undefined) errors.units = `Enter a whole number from 1 to ${MAX_UNITS.toLocaleString("en-US")}.`;
  return { costOfGoods: costOfGoods ?? null, units: units ?? null, costPerItem: costPerItem ?? null, errors };
}

export function marginResult(sales: number, expenses: number, draft: MarginDraft): MarginResult | null {
  if (sales <= 0) return null;
  const read = readMarginDraft(draft);
  if (Object.keys(read.errors).length > 0) return null;
  const perItem = draft.mode === "item";
  if (perItem && (read.units === null || read.costPerItem === null)) return null;
  const costOfGoods = perItem ? roundMoneyToCentavos(read.units! * read.costPerItem!) : read.costOfGoods;
  if (costOfGoods === null) return null;

  const grossProfit = roundMoneyToCentavos(sales - costOfGoods);
  const grossMargin = (grossProfit / sales) * 100;
  const costExceedsExpenses = costOfGoods > expenses;
  const otherCosts = roundMoneyToCentavos(costExceedsExpenses ? expenses : expenses - costOfGoods);
  const exactProfitPerItem = perItem ? grossProfit / read.units! : 0;
  return {
    costOfGoods,
    grossProfit,
    grossMargin,
    otherCosts,
    costExceedsExpenses,
    perItem: perItem ? {
      units: read.units!,
      averagePrice: roundMoneyToCentavos(sales / read.units!),
      costPerItem: read.costPerItem!,
      profitPerItem: roundMoneyToCentavos(exactProfitPerItem),
      breakEvenUnits: exactProfitPerItem > 0 ? Math.ceil(otherCosts / exactProfitPerItem) : null,
    } : null,
    breakEvenSales: grossMargin > 0 ? roundMoneyToCentavos(otherCosts / (grossMargin / 100)) : null,
    diagnosis: grossProfit <= 0 ? "per-item" : grossProfit < otherCosts ? "other-costs" : "covered",
  };
}

const items = (count: number) => `${count.toLocaleString("en-US")} ${count === 1 ? "item" : "items"}`;
export const percentText = (value: number) => `${value.toFixed(1)}%`;

/** The answer to "fixed costs or cost per item?", from the owner's own figures only. */
export function marginAdvice(result: MarginResult): { title: string; body: string } {
  const item = result.perItem;
  if (result.diagnosis === "per-item") {
    return {
      title: item ? "Fix the price or the cost per item first" : "Fix your prices or stock costs first",
      body: item
        ? `Each item sells for about ${formatMoney(item.averagePrice)} but costs you ${formatMoney(item.costPerItem)}, so selling more ${item.profitPerItem < 0 ? "loses more" : "earns nothing"}. Cutting rent or bills can't close this gap: raise the price or find a cheaper supplier.`
        : `The goods cost you ${formatMoney(result.costOfGoods)}, as much as or more than they sold for. Cutting rent or bills can't close this gap: raise your prices or pay less for stock.`,
    };
  }
  if (result.diagnosis === "other-costs") {
    const target = item && item.breakEvenUnits !== null
      ? ` At ${formatMoney(item.profitPerItem)} per item, you would need to sell ${items(item.breakEvenUnits)} to cover them, ${items(Math.max(item.breakEvenUnits - item.units, 0))} more than this period.`
      : result.breakEvenSales !== null ? ` At this margin, sales of ${formatMoney(result.breakEvenSales)} would cover them.` : "";
    return {
      title: "Your other costs are the gap",
      body: `Your items make money: sales leave ${formatMoney(result.grossProfit)} after the cost of goods (a ${percentText(result.grossMargin)} gross margin). But your other costs are ${formatMoney(result.otherCosts)}.${target} Lower fixed costs like rent and bills, or sell more.`,
    };
  }
  return {
    title: "Your sales cover your costs",
    body: `After the cost of goods, sales leave ${formatMoney(result.grossProfit)}, which covers the ${formatMoney(result.otherCosts)} in other costs. A better price or a cheaper supplier would grow every sale's share.`,
  };
}

/** The question handed to Ask FinSight: the owner's entries, said as theirs, so the answer can use them. */
export function marginQuestion(phrase: string, result: MarginResult | null): string {
  const base = `How can I improve my Net ${phrase}?`;
  if (!result) return base;
  const item = result.perItem;
  const detail = item
    ? ` I entered ${items(item.units)} sold at a cost of ${formatMoney(item.costPerItem)} each, so my average selling price is ${formatMoney(item.averagePrice)} and my cost of goods sold is ${formatMoney(result.costOfGoods)}.`
    : ` I entered ${formatMoney(result.costOfGoods)} as my cost of goods sold.`;
  const breakEven = item && item.breakEvenUnits !== null ? ` I would need to sell ${items(item.breakEvenUnits)} to break even.` : "";
  return `${base}${detail} That is a ${percentText(result.grossMargin)} gross margin, with ${formatMoney(result.otherCosts)} in other costs.${breakEven} Should I lower my fixed costs or my cost per item?`;
}
