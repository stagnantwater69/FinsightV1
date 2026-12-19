import type { FinancialPosition } from "./types";

export type MonthlyForecast = {
  asOf: string;
  status: "ready" | "review" | "history" | "sparse" | "bills" | "month_end";
  recorded: number;
  amount: number | null;
  remaining: number | null;
  unpaid: number;
  pending: number;
  months: number;
  billsIncluded: boolean;
  nextBill: string | null;
  driver: string | null;
  usesPace: boolean;
  concentrated: boolean;
  version: string;
};

export type DashboardPosition = FinancialPosition & {
  forecast?: MonthlyForecast | null;
};
