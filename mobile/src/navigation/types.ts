import type { BottomTabScreenProps } from "@react-navigation/bottom-tabs";
import type { CompositeScreenProps, NavigationProp, NavigatorScreenParams, ParamListBase } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import type { ExpenseCategoryStatus, RecordWithCost } from "../lib/recordUpdate";
import type { AnomalyFinding, BusinessProfile, RecordItem, UnusualExpense } from "../lib/types";
import type { ReceiptHistoryItem } from "../screens/records/scanReceipt/types";
import { openInTab } from "./openInTab";

/**
 * Every route the signed-in app registers in App.tsx, with the params it is
 * opened with.
 *
 * A screen typed with these props gets its `route.params` checked against
 * what callers actually send, and a `navigate()` to a screen in another tab
 * goes through `{ screen, params }` checked against that tab's stack. Before
 * this, every screen took `any`, so a renamed param or a missing record only
 * surfaced as a crash on a phone.
 *
 * Kept in step with App.tsx by hand; tests/navigationTargets.test.ts checks that every
 * navigate() target is registered there.
 */
export type DashboardStackParamList = {
  DashboardHome: undefined;
  Notifications: undefined;
  MoneyFlow: undefined;
  Onboarding: undefined;
  /** Opened from Home's header. `recorded` is set on the way back from saving a payment; cleared once read. */
  PaymentCalendar: { recorded?: boolean } | undefined;
  /** Also in the Insights stack; here so the calendar's add and edit come back to it. */
  RecurringSchedule: { scheduleId?: number } | undefined;
};

export type RecordsStackParamList = {
  /** `dateFrom`/`dateTo`/`keyword` come from an Ask FinSight "Open … records" button. */
  RecordsList: {
    businessProfileId?: number;
    categoryStatus?: ExpenseCategoryStatus;
    costBehavior?: "UNCLASSIFIED";
    addFunds?: boolean;
    type?: "expense" | "sales";
    categoryId?: number;
    importBatchId?: number;
    dateFrom?: string;
    dateTo?: string;
    keyword?: string;
  } | undefined;
  /** `prefill` comes from the payment calendar; `from` says where to return after saving. */
  AddExpense: {
    prefill?: { description: string; vendor: string; categoryId: number | null; amount: number };
    from?: "PaymentCalendar";
  } | undefined;
  /** `prefill` comes from an Ask FinSight "Add this sale" button. */
  AddSales: { prefill?: { description: string; amount: number } } | undefined;
  EditRecord: { record: RecordWithCost; fromReview?: boolean };
  RecordSourceDetails: { businessProfileId: number; recordType: RecordItem["type"]; recordId: number };
  /** `resumeScan` comes from History's "Review scan"; cleared once used. */
  ScanReceipt: { resumeScan?: ReceiptHistoryItem } | undefined;
  ImportCsv: undefined;
  History: { businessProfileId: number; initialTab?: "all" | "records" | "receipts" | "csv" };
  /** Why one History row needs review, and its fixes. `receipt` is the scan row, for opening it. */
  ImportReview: {
    businessProfileId: number;
    kind: "csv" | "receipt";
    id: number;
    title: string;
    summary: string | null;
    receipt?: ReceiptHistoryItem;
  };
  /** `from` says where to return; cleared once used. */
  /** One flagged record, opened from a row on Expenses → Review. */
  FlagDetail: { record: RecordItem };
  Categories: undefined;
};

export type InsightsStackParamList = {
  /** `section` opens a tab other than Overview; "alerts" is Review. Cleared once used. */
  ExpenseBehavior: {
    section?: "alerts";
  } | undefined;
  /** Prefilled from an Ask FinSight answer; validated by the screen, so typed loosely. */
  SpendingImpact: { plannedAmount?: unknown } | undefined;
  RecoveryTarget: undefined;
  RecurringSchedule: { scheduleId?: number } | undefined;
  /** One finding, or an unusual expense with no finding of its own, from the Review tab. */
  FindingDetail: { finding?: AnomalyFinding; expense?: UnusualExpense };
  /** The flagged duplicates of one CSV import, from the Review tab. */
  ImportDuplicates: { records: RecordItem[]; hasMore: boolean };
};

export type MoreStackParamList = {
  MoreHome: undefined;
  Profile: undefined;
  EditProfile: undefined;
  ChangePassword: undefined;
  DeleteAccount: undefined;
  Settings: undefined;
  PlanUsage: undefined;
  BusinessProfiles: undefined;
  /** No profile: create one. */
  BusinessProfileForm: { profile?: BusinessProfile } | undefined;
  OperatingSchedule: { businessProfileId?: number; from?: "RecoveryTarget" } | undefined;
  Notifications: undefined;
  Faqs: undefined;
  Tutorials: undefined;
  Contact: undefined;
  Support: undefined;
  SupportTicket: { id: number };
  Privacy: undefined;
  Terms: undefined;
};

export type RootTabParamList = {
  Dashboard: NavigatorScreenParams<DashboardStackParamList> | undefined;
  Records: NavigatorScreenParams<RecordsStackParamList> | undefined;
  Scan: undefined;
  Insights: NavigatorScreenParams<InsightsStackParamList> | undefined;
  More: NavigatorScreenParams<MoreStackParamList> | undefined;
};

export type TabStacks = {
  Dashboard: DashboardStackParamList;
  Records: RecordsStackParamList;
  Insights: InsightsStackParamList;
  More: MoreStackParamList;
};

/** A tab and a screen that really is in that tab's stack: the `navigate(tab, { screen })` pair. */
export type TabScreenTarget = { [Tab in keyof TabStacks]: { tab: Tab; screen: keyof TabStacks[Tab] & string } }[keyof TabStacks];

/** For components outside a screen's props that move between tabs (`useNavigation`). */
export type TabNavigation = NavigationProp<RootTabParamList>;

/**
 * Opens a screen in another tab from a table of targets.
 *
 * TypeScript cannot pair a union of tabs with the matching union of screens in
 * a single navigate() call, so the call is widened here, once. The pairing is
 * still checked: `target` can only be a screen that exists in its tab.
 */
export function navigateToTabScreen(navigation: TabNavigation, target: TabScreenTarget, params?: object): void {
  // Widened through openInTab so the screen still lands on top of its tab's root.
  (openInTab as (navigation: TabNavigation, tab: string, screen: string, params?: object) => void)(navigation, target.tab, target.screen, params);
}

type InTab<Stack extends ParamListBase, Route extends keyof Stack & string> = CompositeScreenProps<
  NativeStackScreenProps<Stack, Route>,
  BottomTabScreenProps<RootTabParamList>
>;

export type DashboardScreenProps<Route extends keyof DashboardStackParamList & string> = InTab<DashboardStackParamList, Route>;
export type RecordsScreenProps<Route extends keyof RecordsStackParamList & string> = InTab<RecordsStackParamList, Route>;
export type InsightsScreenProps<Route extends keyof InsightsStackParamList & string> = InTab<InsightsStackParamList, Route>;
export type MoreScreenProps<Route extends keyof MoreStackParamList & string> = InTab<MoreStackParamList, Route>;

/**
 * Notifications is registered in both the Home and More stacks. It only goes
 * back or moves between tabs, which works the same from either, so it is
 * typed against Home.
 */
export type NotificationsScreenProps = DashboardScreenProps<"Notifications">;
