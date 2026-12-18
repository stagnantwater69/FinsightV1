import type { PeriodWindow } from "./reportingPeriod";

/**
 * API response types.
 *
 * Hand-kept in sync with web/src/lib/types.ts — both clients consume the same
 * endpoints, so the shapes must not diverge. There is no shared codegen, so
 * "in sync" means a human copied a change across; `node
 * scripts/check-type-parity.mjs` (from the repo root) is the tripwire that
 * catches an exported type/interface existing on one side and not the other.
 * It does not check field-level shape, so review the diff on both files when
 * you touch either one. A handful of types are platform-only (e.g. the
 * cashflow types below, which back a mobile-only chart) and are listed in
 * that script's EXEMPT set with the reason.
 */

export interface Profile {
  id: number;
  firstName: string;
  middleName: string | null;
  lastName: string;
  suffix?: string | null;
  email: string;
  phoneNumber: string | null;
  status: string;
  /** A public URL for the owner's photo, or null if they haven't set one. */
  avatarUrl: string | null;
  createdAt: string;
  /** "ADMIN" opens the administrator portal on web; the server checks it on every admin request. */
  role?: "OWNER" | "ADMIN";
  /**
   * Only GET /auth/me carries this. The sibling writers — PATCH /auth/me and
   * the avatar upload — answer with the bare identity block, so this is
   * optional at the type level rather than a lie the moment a name is saved.
   * AuthContext keeps preferences in their own state for that reason; nothing
   * should read them off `profile`.
   */
  preferences?: UserPreferences;
}

/** The four tour states the server accepts (TOUR_STATUSES in auth.controller.ts). */
export type TourStatus = "not_started" | "in_progress" | "completed" | "skipped";

/**
 * Account-level preferences, stored on the user row and shared across devices.
 *
 * `tourStatus`/`tourStep` are nullable and that null is load-bearing: it means
 * "the server has never been told anything about this account's tour", which is
 * what lets a client push locally stored progress up exactly once instead of
 * having a server default overwrite a tour someone already finished. See
 * lib/tourStorage.ts.
 *
 * Appearance is deliberately NOT here — it is a per-device choice and stays in
 * the keystore (see lib/themeStore.ts).
 */
export interface UserPreferences {
  showDashboardMascotMessage: boolean;
  tourStatus: TourStatus | null;
  tourStep: number | null;
  tourAlwaysShow: boolean;
}

export interface AuthSession {
  access_token: string;
  refresh_token: string;
  [key: string]: unknown;
}

export interface RegisterInput {
  email: string;
  password: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  suffix?: string;
  phoneNumber?: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface UpdateProfileInput {
  firstName?: string;
  middleName?: string | null;
  lastName?: string;
  suffix?: string | null;
  phoneNumber?: string | null;
}

export interface BusinessProfile {
  id: number;
  timezone?: string;
  name: string;
  type: string;
  /** Owner-entered opening amount. Current recorded funds are returned by FinancialPosition. */
  availableFunds: number;
  /** Owner-entered fallback used until a complete past month is confirmed. */
  /** Null when the owner chose "I'm not sure yet". */
  expectedMonthlyExpenses: number | null;
  /** YYYY-MM whose confirmed expenses became the estimate; null when the owner typed it. */
  expectedMonthlyExpensesSourceMonth?: string | null;
  /** Exact instant when the current available-funds baseline took effect. */
  availableFundsBaselineAt?: string;
  /** Business-local calendar date for that same baseline. */
  availableFundsBaselineDate?: string;
  /** Latest past month the owner has confirmed complete, as YYYY-MM. */
  expenseRecordsCompleteThroughMonth?: string | null;
  /** When the completeness assertion was last confirmed. */
  expenseRecordsCompleteThroughConfirmedAt?: string | null;
  operatingDays: number;
  largeExpenseThresholdPercent: number;
  /** A public URL for the business logo, or null if none was uploaded. */
  logoUrl: string | null;
  createdAt: string;
  /** Null when active. Archiving hides a business without deleting anything. */
  archivedAt: string | null;
  isArchived: boolean;
  /** Expense + sales reference records combined. */
  recordCount: number;
}

export interface BusinessProfileInput {
  name: string;
  type: string;
  availableFunds: number;
  /** Null when the owner chose "I'm not sure yet". */
  expectedMonthlyExpenses: number | null;
  operatingDays: number;
  largeExpenseThresholdPercent: number;
  starterCategoryKeys?: string[];
}

export interface AvailableFundsCalculation {
  calculatedAmount: number;
  baselineAmount: number;
  baselineAt: string;
  baselineDate: string;
  confirmedSalesAdded: number;
  ownerFundsAdded?: number;
  confirmedSalesRecordCount: number;
  confirmedExpensesDeducted: number;
  confirmedExpenseRecordCount: number;
  asOfDate: string;
}

export interface MonthlyExpenseBasis {
  amount: number;
  source: "owner_estimate" | "previous_complete_month";
  sourceMonth: string | null;
  ownerEstimate: number;
  recordsCompleteThroughMonth: string | null;
  recordsCompleteThroughConfirmedAt: string | null;
  eligibleRecordCount: number;
}

/** The month before this one, so the owner can judge it before marking it complete. */
export interface PreviousMonthExpenses {
  month: string;
  recordedAmount: number;
  recordCount: number;
  awaitingReviewCount: number;
  /** Monthly bills recorded the three months before but not in this one. A reminder, never a block. */
  missingBills: { label: string; monthsRecorded: number }[];
}

/** Extra fields for PUT /business-profiles/:id/expense-records-completeness. */
export interface CompletenessOptions {
  /** The owner's separate acknowledgement that a month with no expense records had none. */
  noExpensesConfirmed?: boolean;
  /** Undo: the marker being replaced; the server refuses if it has changed since. */
  replacing?: string;
  /** Undo: when the restored marker was first confirmed. */
  restoreConfirmedAt?: string;
}

/** Server-owned financial position derived from starting values and confirmed records. */
export interface FinancialPosition {
  asOfDate: string;
  availableFunds: AvailableFundsCalculation;
  monthlyExpenseBasis: MonthlyExpenseBasis;
  previousMonth: PreviousMonthExpenses;
  /** The owner's own estimate and where it came from: typed, or a month's confirmed expenses. */
  ownerEstimate: { amount: number | null; sourceMonth: string | null };
  /** The latest finished month with confirmed expenses, offered as the estimate. */
  estimateCandidate: EstimateCandidate | null;
}

export interface EstimateCandidate {
  month: string;
  amount: number;
  recordCount: number;
  /** Records still on hold in the month; the offer waits until this is 0. */
  heldCount: number;
}

/** PUT /business-profiles/:id/monthly-estimate: adopt a month, or undo an adoption. */
export type MonthlyEstimateRequest =
  | { month: string; includesAllExpenses: true; expectedAmount: number; noExpensesConfirmed?: boolean }
  | { restore: { replacingSourceMonth: string; amount: number | null; sourceMonth: string | null } };

/**
 * Owner-controlled cost-behavior classification — Expense Reduction
 * Opportunities plan §5.2/§15 Phase 5. Uppercase, mirroring the Prisma enum
 * `ExpenseCostBehavior` exactly (see
 * backend/src/controllers/expenseCategory.controller.ts's `costBehaviorSchema`).
 * This is the CATEGORY-record casing; the reduction-opportunity response
 * below uses a separate, lowercase `ExpenseCostBehaviorApi` for the same
 * four values — that casing difference is the backend's own convention, not
 * a mistake here.
 */
export type ExpenseCostBehavior = "FIXED" | "VARIABLE" | "MIXED" | "UNCLASSIFIED";

/** MIXED is retained for older records. */
export const EXPENSE_COST_TYPE_LABELS: Record<ExpenseCostBehavior, string> = {
  FIXED: "Same every month",
  VARIABLE: "Goes up when you sell more",
  MIXED: "Being set by FinSight",
  UNCLASSIFIED: "Undetermined",
};

/** The cost types an owner can pick. */
export const COST_TYPE_CHOICES = ["FIXED", "VARIABLE", "UNCLASSIFIED"] as const;

export interface ExpenseCategory {
  id: number;
  businessProfileId: number;
  name: string;
  description: string | null;
  createdAt: string;
  /**
   * Fixed or Variable: FinSight sets it, the owner may change it. Optional so
   * fixtures built before this field existed still type-check.
   */
  costBehavior?: ExpenseCostBehavior;
  /** Who chose the cost type. Absent on older servers. */
  costBehaviorSetBy?: "finsight" | "owner";
  /**
   * Business or personal spending, read by the server from the category's
   * name. Optional for the same reason as costBehavior; absent means business.
   */
  kind?: "business" | "personal";
  /** Report group from FinSight's list ("Utilities"); null for Uncategorized and older custom categories. Absent on older servers. */
  group?: string | null;
}

/** One entry in FinSight's category list, which owners pick from (GET /records/categories/catalog). */
export interface CategoryCatalogEntry {
  key: string;
  name: string;
  group: string;
  kind: "business" | "personal";
  description: string;
}

export type ReviewStatus = "Reviewed" | "Needs Review";
export type DuplicateStatus = "Not a Duplicate" | "Flagged";

export interface RecordItem {
  /** Set by the review queue for an expense still awaiting a Fixed or Variable choice. */
  undeterminedCost?: boolean;
  id: number;
  type: "expense" | "sales";
  businessProfileId: number;
  categoryId?: number;
  receiptScanId?: number | null;
  importBatchId?: number | null;
  duplicateOfRecordId: number | null;
  date: string;
  description: string;
  vendor?: string | null;
  amount: number;
  /**
   * The part of `amount` that is this record's share of receipt-level tax,
   * service charge or discount rather than the price of its own items.
   * Signed — negative for a discount. Null when the receipt reconciled
   * exactly, and on records predating the column.
   */
  allocatedCharges?: number | null;
  source: string;
  reviewStatus: ReviewStatus;
  duplicateStatus: DuplicateStatus;
  largeExpenseFlag?: boolean;
  /** Whether this same-day transaction was already counted in the recorded balance. */
  includedInAvailableFundsBaseline?: boolean | null;
  /** The exact balance anchor the classification above belongs to. */
  availableFundsDeltaBaselineAt?: string | null;
  createdAt: string;
}

/** One line read off a receipt (or typed in by the owner) on a saved record. */
export interface RecordOriginItem {
  id: number;
  lineNumber: number;
  name: string;
  quantity: number | null;
  unitPrice: number | null;
  amount: number;
  categoryId: number | null;
  categoryName: string | null;
  /** True when the owner typed this line in rather than FinSight reading it. */
  addedByOwner: boolean;
  /**
   * True when AI read this line off the receipt photograph because OCR could
   * read no text. Distinct from an OCR-read line, and kept on the saved
   * record so the distinction outlives the confirm screen.
   */
  extractedByVision?: boolean;
}

/**
 * Where a record came from, returned only by the single-record endpoint.
 *
 * `null` for a hand-typed record — there is nothing behind it but what the
 * owner entered, and showing an empty "where this came from" panel would be
 * noise on the common case.
 */
export type RecordOrigin =
  | {
      kind: "receipt_scan";
      scanId: number;
      scannedAt: string;
      extractedVendor: string | null;
      /** A short-lived signed link. Null when it couldn't be minted. */
      imageUrl: string | null;
      items: RecordOriginItem[];
      itemsSubtotal: number;
      /** The receipt's other lines: another record's (recordId) or none's (null). */
      otherLines: {
        lineNumber: number;
        name: string;
        quantity: number | null;
        unitPrice: number | null;
        amount: number;
        recordId: number | null;
      }[];
      siblings: {
        id: number;
        description: string;
        amount: number;
        categoryId: number;
        categoryName: string;
      }[];
    }
  | {
      kind: "csv_import";
      batchId: number;
      title: string;
      uploadDate: string;
      fileReference: string;
      /** A short-lived signed download link. Null when it couldn't be minted. */
      fileUrl: string | null;
      status: string;
      rowCount: number;
    };

/** A single record fetched on its own, which carries its provenance. */
export interface RecordDetail extends RecordItem {
  origin: RecordOrigin | null;
}

export interface SourceRecord {
  id: number;
  type: "expense" | "sales";
  description: string;
  amount: number;
  date: string;
  categoryName?: string | null;
}

export interface RecordSourceDetails {
  kind: "receipt_scan" | "csv_import";
  sourceId: number;
  title: string;
  selectedRecord: SourceRecord;
  records: SourceRecord[];
  nextCursor: string | null;
  files: { label: string; url: string }[];
  csvSummary?: {
    totalRows: number;
    mixedTypes: boolean;
    firstDate: string | null;
    lastDate: string | null;
    categories: { id: number; name: string }[];
  };
  selectedPosition?: number;
}

/**
 * GET /records/flagged?limit=…&cursor=… — the paginated envelope.
 *
 * Asking with NO `limit`/`cursor` still answers with a bare `RecordItem[]`,
 * but the server caps that legacy shape at 200 and only signals the rest
 * through an `X-Next-Cursor` HEADER, which `api.get` does not surface. So this
 * client always sends `limit` and always reads the envelope: a business with
 * more than 200 flagged records must be able to reach all of them.
 */
export interface FlaggedRecordPage {
  items: RecordItem[];
  nextCursor: string | null;
}

/**
 * GET /records/flagged/count — how many records need review, without sending
 * them. Rendering a number must not download the list it counts.
 */
export interface FlaggedRecordCounts {
  expenses: number;
  sales: number;
  total: number;
}

/**
 * The sort orders `GET /records` accepts (`?sort=`). Shared with web so the
 * value set the server validates is spelled once per client, not inlined.
 * A cursor is minted FOR a sort and is rejected under any other one — change
 * the sort, drop the cursor.
 */
export const RECORD_SORTS = ["date_desc", "date_asc", "amount_desc", "amount_asc"] as const;

export type RecordSort = (typeof RECORD_SORTS)[number];

/** A CSV import listed in Records and import history. */
export interface ImportBatchSummary {
  id: number;
  title: string;
  uploadDate: string;
  status: string;
  processingStatus?: CsvProcessingStatus;
  sourceRecord?: { id: number; type: "expense" | "sales" } | null;
  /** Present on History pages. */
  review?: ImportReviewSummary | null;
}

/** Why History marks a CSV import or receipt scan as needing review. `summary` is null when nothing is open. */
export interface ImportReviewSummary {
  summary: string | null;
  possibleDuplicates: number;
  largeExpenses: number;
  skippedRows?: number;
  duplicateImport?: { id: number; title: string; uploadDate: string } | null;
}

/** A record as History's review shows it. */
export interface ImportReviewRecord {
  id: number;
  type: "expense" | "sales";
  businessProfileId: number;
  date: string;
  description: string;
  vendor: string | null;
  amount: number;
  source: string;
  reviewStatus: string;
  duplicateStatus: string;
  duplicateOfRecordId: number | null;
  largeExpenseFlag: boolean;
  createdAt: string;
}

/** A flagged copy and the record it matched; `match` is null when that record was deleted since. */
export interface ImportReviewPair {
  record: ImportReviewRecord;
  match: ImportReviewRecord | null;
}

/** A row the import skipped. `cells` is null when the original file is no longer stored. */
export interface SkippedRowReview {
  row: number;
  reason: string;
  cells: { date: string; description: string; amount: string; vendor: string; category: string } | null;
}

/** What one CSV import added, for comparing two imports of the same file. */
export interface ImportFootprint {
  id: number;
  title: string;
  uploadDate: string;
  expenses: number;
  sales: number;
  expenseTotal: number;
  salesTotal: number;
  firstDate: string | null;
  lastDate: string | null;
}

/** The shape GET /records/csv-imports/batches/:batchId/review returns. */
export interface CsvImportReview {
  batch: { id: number; title: string; uploadDate: string; status: string; processingStatus: CsvProcessingStatus };
  possibleDuplicates: ImportReviewPair[];
  possibleDuplicateCount: number;
  largeExpenses: ImportReviewRecord[];
  largeExpenseCount: number;
  skippedRows: SkippedRowReview[];
  skippedRowsTruncated: boolean;
  sourceAvailable: boolean;
  duplicateImport: { earlier: ImportFootprint; current: ImportFootprint } | null;
}

/** A receipt or saved expense an unconfirmed scan looks like. */
export interface ReceiptReviewCandidate {
  id: number;
  target: { kind: "receipt" | "expense"; id: number };
  vendor: string | null;
  date: string;
  total: number;
}

/** The shape GET /records/receipts/:id/review returns. */
export interface ReceiptScanReview {
  scan: {
    id: number;
    processingStatus: "Processing" | "Complete" | "Failed";
    confirmationStatus: string;
    extractedDate: string | null;
    extractedVendor: string | null;
    extractedDescription: string | null;
    extractedAmount: number | null;
    createdAt: string;
  };
  candidates: ReceiptReviewCandidate[];
  candidateCount: number;
  records: ImportReviewPair[];
}

/** The shape GET /records/csv-imports/batches/:batchId/preview returns. */
export interface CsvBatchPreview {
  headers: string[];
  previewRows: Record<string, string>[];
  totalRows: number;
  /** Asked with `expenseId`: the 1-based row number of previewRows[0], moved so the record's row is in view. */
  firstRowNumber?: number;
  /** Asked with `expenseId`: the rows that read as that record. Empty when none could be found. */
  matchedRowNumbers?: number[];
  /** Asked with `otherExpenseId`: the rows of the record it may duplicate, inside the same window. */
  otherRowNumbers?: number[];
}

// ============================================================
// CSV import lifecycle (ADR-3)
// ============================================================

/** The date conventions the owner may state. "month-name" is detected only —
 *  a month spelled out cannot be ambiguous, so it is never a choice. */
export type CsvDateFormat = "iso" | "dmy" | "mdy" | "month-name";
export type CsvConfirmDateFormat = "iso" | "dmy" | "mdy";

/** How far the server has got WRITING an import — separate from the owner-facing
 *  review `status`, exactly as receipt scans separate the two. */
export type CsvProcessingStatus = "PENDING" | "PROCESSING" | "COMPLETE" | "FAILED";

/** GET /records/csv-imports/batches/:batchId/status. Safe to poll — not rate limited. */
export interface CsvImportStatus {
  batchId: number;
  status: string;
  processingStatus: CsvProcessingStatus;
  totalRows: number;
  processedRows: number;
  importedRows: number;
  skippedRows: number;
  flaggedRows: number;
  /** Which stage failed, when it did: "upload" | "validate" | "insert" | … */
  failureStage: string | null;
  /**
   * Everything the synchronous response reports that isn't an Int column,
   * accumulated across chunks by the worker so a resumed import still adds up.
   */
  resultSummary: {
    importedExpenses?: number;
    importedSales?: number;
    largeExpenseFlagged?: number;
    uncategorised?: number;
    skipped?: { row: number; reason: string }[];
    skippedTruncated?: boolean;
  } | null;
}

export interface ExpenseRecordInput {
  businessProfileId: number;
  categoryId: number;
  date: string;
  description: string;
  vendor?: string;
  amount: number;
}

export interface SalesRecordInput {
  businessProfileId: number;
  date: string;
  description: string;
  amount: number;
}

export type RecordSource = "MANUAL_ENTRY" | "CSV_UPLOAD" | "RECEIPT_SCAN";

export const RECORD_SOURCE_LABELS: Record<RecordSource, string> = {
  MANUAL_ENTRY: "Manual Entry",
  CSV_UPLOAD: "CSV Upload",
  RECEIPT_SCAN: "Receipt Scan",
};

export interface RecordFilters {
  businessProfileId: number;
  type?: "expense" | "sales" | "all";
  categoryId?: number;
  dateFrom?: string;
  dateTo?: string;
  keyword?: string;
  source?: RecordSource;
}

export interface Notification {
  id: number;
  businessProfileId: number;
  /** The expense this alert is about, or null for business-wide alerts. */
  expenseRecordId: number | null;
  message: string;
  type: string;
  dateCreated: string;
  readStatus: boolean;
}

export interface DashboardFigureChange {
  previous: number;
  changeAmount: number;
  /** Null when the previous period was zero. */
  changePercent: number | null;
}

/** The same figures for the window before this one. Absent for All time and older responses. */
export interface DashboardPeriodComparison {
  previousStart: string;
  previousEnd: string;
  sales: DashboardFigureChange;
  expenses: DashboardFigureChange;
  net: DashboardFigureChange;
}

export interface DashboardSummary {
  periodDays: number;
  periodStart: string;
  periodEnd: string;
  period?: PeriodWindow;
  periodComparison?: DashboardPeriodComparison | null;
  overview: {
    availableFunds: number;
    /** Provenance for `availableFunds`. Optional while cached responses roll forward. */
    availableFundsCalculation?: AvailableFundsCalculation;
    totalExpenses: number;
    totalSalesReference: number;
  };
  expenseCategoryBreakdown: {
    categoryId: number;
    categoryName: string;
    total: number;
    percent: number;
  }[];
  recordsNeedingReview: number;
  alerts: Notification[];
  /** Every unread alert for the business; `alerts` holds only the newest ten. */
  unreadAlertCount: number;
  /**
   * What this business has EVER recorded, outside the period selector.
   *
   * The screen asks two different questions and only had period data to answer
   * both: "what happened lately" and "is there anything here at all". Optional
   * because an older server will not send it.
   */
  lifetime?: {
    recordCount: number;
    /** ISO date of the most recent record, or null for a business with none. */
    latestRecordDate: string | null;
  };
}

export type CashflowGranularity = "daily" | "monthly";

/** One day's or one month's money in vs money out — a row of the cashflow chart. */
export interface CashflowPoint {
  date: string;
  sales: number;
  expenses: number;
  /** Cash on hand at the bucket's end, when asked for; null before the opening balance. */
  balance?: number | null;
}

export interface DashboardCashflow {
  granularity: CashflowGranularity;
  points: CashflowPoint[];
}

/**
 * One weekday's open/closed setting — `GET`/`PUT
 * /business-profiles/:id/operating-schedule`. 1=Monday .. 7=Sunday, matching
 * the backend's `BusinessOperatingDay.weekday` convention exactly so no
 * client-side remapping is needed.
 */
export interface OperatingScheduleEntry {
  weekday: number;
  isOpen: boolean;
}

export type OperatingDayOverrideType = "OPEN" | "CLOSED";

/**
 * A single date exception — a holiday closure or a special opening —
 * `GET`/`POST`/`DELETE /business-profiles/:id/operating-overrides`. Takes
 * precedence over the weekly schedule for that one date.
 */
export interface OperatingDayOverride {
  id: number;
  businessProfileId: number;
  date: string;
  type: OperatingDayOverrideType;
  reason: string | null;
}

export interface OperatingDayOverrideInput {
  date: string;
  type: OperatingDayOverrideType;
  /** Owner-entered context only — never treated as financial evidence. Max 120 chars. */
  reason?: string;
}

export interface CategoryTrend {
  categoryId: number;
  categoryName: string;
  current: number;
  previous: number;
  direction: "up" | "down" | "flat";
  percentChange: number | null;
  /** Number of expense records in the current period. */
  recordCount: number;
  /** Absolute peso movement, `current - previous`. */
  change: number;
}

export interface UnusualExpense {
  id: number;
  description: string;
  amount: number;
  date: string;
  categoryId: number;
  categoryName: string;
  zScore: number;
  categoryMean: number;
  categoryStdDev: number;
}

/** One day's expense total, for the spending trend. */
export interface DailyExpenseTotal {
  date: string;
  total: number;
  count: number;
}

export interface ExpenseBehavior {
  periodDays: number;
  periodStart: string;
  periodEnd: string;
  /** Null for all time, which has nothing before it to compare with. */
  previousPeriodStart: string | null;
  previousPeriodEnd: string | null;
  period?: PeriodWindow;
  /** "month" when `dailyTotals` holds one point per month (all time). */
  dailyBucket?: "day" | "month";
  /**
   * Daily totals across the period. The endpoint has always returned these —
   * mobile's copy of the type simply never declared them, so the data arrived
   * and was thrown away. Web has charted them all along.
   */
  dailyTotals: DailyExpenseTotal[];
  /**
   * Period totals, summed SERVER-SIDE so every surface shows the same figure.
   *
   * Declared here for the same reason `dailyTotals` was: the endpoint has
   * always returned it and web has always used it, and mobile's copy of the
   * type simply never said so — which meant the figure arrived on every
   * request and was discarded, while the screen had nothing to headline.
   */
  totals: { current: number; previous: number };
  categoryTrends: CategoryTrend[];
  unusualExpenses: UnusualExpense[];
  insufficientHistoryCategories: { categoryId: number; categoryName: string; historyCount: number }[];
  /**
   * The most recent expense this business has, independent of the window above.
   *
   * Lets an empty period tell "you have never recorded an expense" apart from
   * "you have plenty, just none lately" — opposite situations that produced an
   * identical screen and identical, wrong advice. Optional for older servers.
   */
  latestExpenseDate?: string | null;
}

/**
 * Reduction-opportunity contract — Expense Reduction Opportunities plan §8.2.
 *
 * Copied verbatim from the approved plan (docs/EXPENSE-REDUCTION-OPPORTUNITIES-PLAN.md).
 * This is the exact shape `GET /insights/reduction-opportunities` returns; keep
 * it in lockstep with the backend contract rather than reshaping it client-side.
 * MIRRORS web/src/lib/types.ts — same fields, same names.
 */
export type ReductionOpportunityType =
  | "CATEGORY_PRESSURE"
  | "FREQUENT_PURCHASE_ACCUMULATION"
  | "RECORD_REVIEW_FIRST";

export interface ReductionOpportunityEvidence {
  currentAmount: number;
  previousAmount: number | null;
  changeAmount: number | null;
  changePercent: number | null;
  expenseSharePercent: number;
  recordCount: number;
  unusualRecordCount: number;
  possibleDuplicateCount: number;
}

/**
 * The category's owner-controlled cost-behavior classification, as returned
 * on the opportunity itself — Phase 5, plan §5.2/§15. LOWERCASE: this is the
 * API-response convention for this endpoint specifically (see
 * `ExpenseCostBehaviorApi` in backend/src/services/reductionOpportunity.service.ts),
 * distinct from the uppercase `ExpenseCostBehavior` a category record itself
 * carries.
 */
export type ExpenseCostBehaviorApi = "fixed" | "variable" | "mixed" | "unclassified";

export interface ReductionOpportunity {
  id: string;
  type: ReductionOpportunityType;
  categoryId: number;
  categoryName: string;
  priority: "high" | "medium" | "low";
  confidence: "strong" | "moderate" | "limited";
  observation: string;
  rationale: string;
  evidence: ReductionOpportunityEvidence;
  /** Never changes eligibility or ranking — evidence/copy only. See ReductionOpportunitiesSection.tsx. */
  costBehavior: ExpenseCostBehaviorApi;
  suggestedChecks: string[];
  relatedRecordIds: number[];
  limitations: string[];
  /** Why `confidence` is what it is, in plain words. Absent from older servers. */
  confidenceReason?: string;
}

/**
 * "Helpful" / "Not relevant" feedback on one card — plan §15 Phase 5.
 * `POST /insights/reduction-opportunities/feedback`. Write-only: resubmitting
 * for the same opportunity is "changing your answer" (the server upserts),
 * so the client never fetches prior feedback before showing the buttons.
 */
export type ReductionOpportunityFeedbackRating = "helpful" | "not_relevant";

export interface ReductionOpportunityFeedbackInput {
  businessProfileId: number;
  opportunityId: string;
  rating: ReductionOpportunityFeedbackRating;
}

export interface ReductionOpportunityFeedbackResult {
  opportunityId: string;
  rating: ReductionOpportunityFeedbackRating;
  createdAt: string;
}

export interface ReductionOpportunityResponse {
  period: {
    days: number;
    /** Null for all time. */
    start: string | null;
    end: string;
    kind?: PeriodWindow["kind"];
    month?: string | null;
  };
  dataQuality: {
    status: "sufficient" | "limited" | "insufficient";
    currentRecordCount: number;
    previousRecordCount: number;
    message: string | null;
  };
  opportunities: ReductionOpportunity[];
  detectorVersion: string;
}

/**
 * Reduction-simulation contract — plan §12.2. PHASE 4.
 *
 * `POST /insights/reduction-simulation`. Copied verbatim from the approved
 * plan, same as the opportunity types above — keep in lockstep with the
 * backend contract (backend/src/services/reductionOpportunity.service.ts).
 * MIRRORS web/src/lib/types.ts — same fields, same names.
 *
 * Never carries `availableFunds` anywhere in this shape or in what the client
 * sends: the server derives every baseline figure from the owner's own
 * expense records for the category and period, and this simulation does not
 * touch available funds at all — see §12.1.
 */
export type ReductionSpec = { kind: "percent"; value: number } | { kind: "amount"; value: number };

export interface ReductionSimulationInput {
  businessProfileId: number;
  categoryId: number;
  periodDays?: number;
  endDate?: string;
  period?: "week" | "month" | "all";
  month?: string;
  reduction: ReductionSpec;
}

export interface ReductionSimulation {
  categoryId: number;
  categoryName: string;
  period: { days: number; start: string | null; end: string };
  categoryExpenses: { before: number; after: number };
  totalExpenses: { before: number; after: number };
  hypotheticalReduction: number;
  requestedReductionPercent: number;
  assumptions: string[];
}

export type AnomalyFindingStatus = "OPEN" | "CONFIRMED" | "DISMISSED" | "RESOLVED" | "SUPERSEDED";
export type AnomalyFindingFeedback = "CONFIRMED_UNUSUAL" | "EXPECTED_TRANSACTION" | "DUPLICATE" | "INCORRECT_MATCH" | "NO_LONGER_RELEVANT";

/**
 * The detector types a finding card can be handed.
 *
 * ML_OUTLIER is the Isolation Forest detector's own member (ADR-1/ADR-4). It
 * is listed because the card must render one if it ever arrives, NOT because
 * one is expected today: that detector writes SHADOW-status findings and
 * `listFindings` excludes SHADOW server-side, so this client never sees them
 * until promotion out of shadow is a deliberate release decision.
 */
export type AnomalyFindingType =
  | "AMOUNT_OUTLIER"
  | "POSSIBLE_DUPLICATE"
  | "VELOCITY_ANOMALY"
  | "RECURRING_CHANGE"
  | "TREND_CHANGE"
  | "BEHAVIORAL_NOVELTY"
  | "ML_OUTLIER";

/** Whatever the detector recorded as evidence. Shapes differ per detector, so
 *  the queue reads it defensively and never requires a particular key. */
export type AnomalyFindingMetadata = Record<string, unknown> | null;

export interface AnomalyFinding {
  id: number;
  expenseRecordId: number | null;
  type: AnomalyFindingType;
  severity: "LOW" | "MEDIUM" | "HIGH";
  /**
   * The detector's own raw number. NEVER the primary cue on screen — ADR-4
   * forbids showing a model score as the explanation; it only ever breaks a
   * tie inside `findingSignalStrength`.
   */
  score: number | null;
  title: string;
  reasons: string[];
  status: AnomalyFindingStatus;
  detectedAt: string;
  method?: string;
  detectorVersion?: string;
  metadata?: AnomalyFindingMetadata;
  /** What the owner already said about it, when they have said something. */
  feedback?: AnomalyFindingFeedback | null;
  /** The flagged expense, on the findings list. Absent from older servers and from review responses. */
  expense?: { amount: number; date: string; description: string } | null;
}

export interface AnomalyFindingPage { items: AnomalyFinding[]; nextCursor: number | null; }

export interface RecurringPattern {
  id: number; description: string; vendor: string | null; intervalDays: number;
  expectedAmount: number; confidence: number; nextExpectedDate: string;
  status: "CANDIDATE" | "CONFIRMED" | "DISMISSED" | "DISABLED";
  category: { name: string };
}

/**
 * Where a schedule sits relative to today, as the SERVER computed it.
 *
 * Never derived on the client. Web and mobile both group the agenda by this,
 * and two independent implementations of "is it due soon" drift the moment one
 * of them is edited — the same bill would then sit under "Due soon" on the
 * phone and under "Later" on the laptop. One rule, one place, shipped in the
 * payload.
 */
export type RecurringDueState = "OVERDUE" | "DUE_SOON" | "SCHEDULED";

/**
 * A repeating payment the OWNER declared, as opposed to `RecurringPattern`
 * above, which is one FinSight noticed and is only ever a candidate to review.
 *
 * The distinction is the whole point of the two shapes existing: a pattern is
 * an inference and carries `confidence`; a schedule is a fact, is editable,
 * and is what the watchdog actually watches.
 */
export interface RecurringSchedule {
  id: number;
  businessProfileId: number;
  categoryId: number;
  categoryName: string;
  /** What the owner calls this payment. */
  label: string;
  vendor: string | null;
  intervalDays: number;
  expectedAmount: number;
  /** A fraction of the amount, 0..1 — how far it may move before it is a change. */
  amountTolerance: number;
  /**
   * A date-only value. Serialized from a `@db.Date`, so it arrives as
   * midnight UTC and MUST be rendered with `timeZone: "UTC"` or it shows the
   * previous day anywhere behind UTC. See lib/recurringAgenda.ts.
   */
  nextDueDate: string;
  /** Detector-maintained tracking only; the owner never sets this. */
  lastRecordedDate: string | null;
  /** False means paused — watched by nobody, but not deleted. */
  isActive: boolean;
  /** The pattern this was promoted from, when it came from one. Provenance only. */
  sourcePatternId: number | null;
  dueState: RecurringDueState;
  createdAt: string;
  updatedAt: string;
}

export type ImpactBand = "Low Impact" | "Noticeable Impact" | "High Impact";

export interface SpendingImpact {
  periodDays: number;
  periodStart: string | null;
  periodEnd: string;
  period?: PeriodWindow;
  plannedAmount: number;
  thresholdPercent: number;
  thresholdAmount: number;
  percentOfFunds: number;
  impactBand: ImpactBand;
  exceedsFunds: boolean;
  funds: { before: number; after: number };
  periodExpenses: { before: number; after: number };
  availableFunds: number;
  /** Present on newer responses; explains the resolved availableFunds alias. */
  availableFundsCalculation?: AvailableFundsCalculation;
  resultingFunds: number;
}

/**
 * Spending Impact's read of the ITEM, alongside its read of the money.
 *
 * `kind` is the bookkeeping question in the owner's language rather than an
 * accountant's: something the business keeps and uses, or something used up
 * that has to be bought again. `questions` are for the owner to answer — the
 * server refuses any answer that crosses from asking into advising, so a card
 * that renders is a card that only describes and asks. See
 * backend/src/services/ai.service.ts.
 */
export type PurchaseKind = "asset" | "running-cost" | "mixed" | "unclear";

export interface PurchaseReview {
  kind: PurchaseKind;
  kindReason: string;
  businessUse: string;
  ongoingCosts: string | null;
  /**
   * What to CHECK about the price — never what the price should be. The server
   * drops anything that names a figure or calls the amount fair, cheap or
   * steep: FinSight has no price feed, and the "is this normal for me" half is
   * answered by `PurchasePriceContext` below, from the owner's own records.
   */
  priceCheck: string | null;
  questions: string[];
}

/**
 * The planned amount against what this owner has actually paid.
 *
 * Every figure here is arithmetic over their own expense records — no model
 * sees them and no model produces them, which is why this half of the answer
 * still stands when the AI is unreachable.
 */
export type PriceComparison = "no-history" | "no-amount" | "below" | "in-line" | "above" | "far-above";

export interface SimilarPurchase {
  description: string;
  amount: number;
  date: string;
  categoryName: string;
}

export interface PurchasePriceContext {
  categoryId: number | null;
  categoryName: string | null;
  recordCount: number;
  /** The median, which one outlier cannot drag around. */
  typicalAmount: number | null;
  smallestAmount: number | null;
  largestAmount: number | null;
  multipleOfTypical: number | null;
  comparison: PriceComparison;
  similar: SimilarPurchase[];
  windowDays: number;
}

export type InteractionModule = "Recovery Target" | "Expense Insights" | "Spending Impact" | "Budget Target" | "Dashboard" | "Records Review";

export interface AIInteraction {
  id: number;
  module: InteractionModule;
  question: string;
  answer: string;
  timestamp: string;
}

export interface AskResponse extends AIInteraction {
  provider: "gemini" | "openrouter" | "local" | "unavailable";
  detectedAmount: number | null;
}

/**
 * Named conversations, which is what Ask FinSight actually talks to now.
 *
 * The two above describe the OLD per-module log — `/ai/ask` and `/ai/history`,
 * which the backend still serves and which nothing in the sheet calls any
 * more. Where an AIInteraction was one row in an implicit append-only log, a
 * ChatMessage is one half of an exchange inside a named thread.
 */

/** A conversation as it appears in the history list — no messages. */
export interface Conversation {
  id: number;
  title: string;
  /** Where the thread started. Metadata only — a conversation is not bound to it. */
  originModule: InteractionModule;
  createdAt: string;
  lastMessageAt: string;
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  /**
   * Assistant replies only — what the server resolved alongside the text.
   * Null on user messages and on replies stored before this existed.
   */
  metadata?: ChatAnswerMetadata | null;
  /** The owner's rating of an assistant reply. */
  feedback?: "up" | "down" | null;
  /** Assistant replies: the question this answers. Missing on older payloads. */
  replyToId?: number | null;
  /** 1-based position among this question's answers; missing means 1 of 1. */
  versionIndex?: number;
  versionCount?: number;
  /** Every answer to this question, oldest first, when there is more than one. */
  versions?: ChatMessageVersion[];
}

/** One stored answer to a question. The thread shows the active one. */
export interface ChatMessageVersion {
  id: number;
  content: string;
  createdAt: string;
  metadata?: ChatAnswerMetadata | null;
  feedback?: "up" | "down" | null;
}

/** A record an answer mentioned, as the SERVER read it (never the model's wording). */
export interface ChatRecordReference {
  kind: "record";
  recordType: "expense" | "sales";
  id: number;
  label: string;
  amount: number;
  date: string;
}

/** Pages Fin may point to. The screen each opens is the client's (see lib/chatLinks.ts). */
export type ChatPageKey =
  | "dashboard"
  | "records"
  | "review-queue"
  | "expense-insights"
  | "budget"
  /** Only in answers saved before Budget Target replaced Recovery Target. */
  | "recovery"
  | "spending-impact"
  | "categories"
  | "add-expense"
  | "add-sales"
  | "scan-receipt";

/** A one-tap action the server offered. Nothing runs until the owner presses it. */
export type ChatAction =
  | {
      kind: "review-finding";
      findingId: number;
      label: string;
      status: "CONFIRMED" | "DISMISSED" | "RESOLVED";
      feedback: "CONFIRMED_UNUSUAL" | "EXPECTED_TRANSACTION" | "DUPLICATE" | "INCORRECT_MATCH" | "NO_LONGER_RELEVANT";
    }
  | { kind: "open-spending-impact"; amount: number; label: string }
  | { kind: "prefill-record"; recordType: "expense" | "sales"; amount: number; description: string; label: string }
  | { kind: "watch-recurring-pattern"; patternId: number; label: string }
  /** Opens Records filtered to what the answer was about; every filter came from the server's own read. */
  | {
      kind: "open-records";
      recordType: "expense" | "sales";
      dateFrom: string;
      dateTo: string;
      categoryId?: number;
      keyword?: string;
      label: string;
    };

/** A ranked list FinSight computed for an answer (never the model's text). */
export interface ChatAnswerTable {
  title: string;
  valueLabel: string;
  rows: { label: string; amount: number; count: number; note?: string }[];
  total: number;
}

/** How many records an answer's figures came from. */
export interface ChatAnswerBasis {
  expenseRecords: number;
  salesRecords: number;
  /** YYYY-MM-DD, or null for all time. */
  from: string | null;
  to: string;
}

export interface ChatAnswerMetadata {
  references: ChatRecordReference[];
  pages: { key: ChatPageKey; label: string }[];
  actions: ChatAction[];
  followUps: string[];
  /** The period the answer was grounded in, e.g. "January 2022". */
  period: string | null;
  /** "trimmed" means part of the answer was removed for using an unverified figure. */
  amountCheck: "passed" | "revised" | "trimmed";
  table?: ChatAnswerTable;
  basis?: ChatAnswerBasis;
  /** What the question was read as; for rating analysis, not shown. */
  intents?: string[];
  /** "How Fin got this": the steps the server ran for this answer, in plain words. Absent on older answers. */
  trace?: string[];
}

/** The flag or record a chat was opened from — ids only; the server loads the row. */
export type ChatFocus =
  | { kind: "finding"; findingId: number }
  | { kind: "record"; recordType: "expense" | "sales"; recordId: number };

/** `GET /ai/conversations/:id` — the conversation plus its messages, oldest first. */
export interface ConversationDetail extends Conversation {
  businessProfileId?: number;
  messages: ChatMessage[];
  nextCursor?: string | null;
}

export interface ConversationPage {
  items: Conversation[];
  nextCursor: string | null;
}

export interface ImportBatchPage {
  items: ImportBatchSummary[];
  nextCursor: string | null;
  totalCount?: number;
}

export interface OperatingDayOverridePage {
  items: OperatingDayOverride[];
  nextCursor: string | null;
}

/**
 * The shared response of both send routes — `POST /ai/conversations` (which
 * lazily creates the thread) and `POST /ai/conversations/:id/messages`.
 *
 * `provider` and `detectedAmount` are carried through from the existing ask
 * path unchanged, so the sheet can show the same "AI is unreachable" banner and
 * the same parsed-amount disclosure it always did.
 */
export interface ChatSendResponse {
  conversation: Conversation;
  userMessage: ChatMessage;
  assistantMessage: ChatMessage;
  provider: "gemini" | "openrouter" | "local" | "unavailable";
  detectedAmount: number | null;
}

/** `POST /ai/conversations/:id/messages/:messageId/regenerate`: a new answer to the latest question. */
export interface ChatRegenerateResponse {
  kind: "regenerate";
  conversation: Conversation;
  replyToId: number;
  assistantMessage: ChatMessage;
  provider: "gemini" | "openrouter" | "local" | "unavailable";
  detectedAmount: number | null;
}

/** `PATCH /ai/conversations/:id/messages/:messageId/active`. */
export interface ChatVersionSwitchResponse {
  replyToId: number;
  activeMessageId: number;
  versionIndex: number;
  versionCount: number;
}

export interface ChatSendStatus {
  status: "PROCESSING" | "COMPLETE" | "FAILED" | "DELETED";
  result: ChatSendResponse | ChatRegenerateResponse | null;
  error: { status: number; code: string; message: string } | null;
  createdAt: string;
  completedAt: string | null;
}

export interface CategorySuggestion {
  categoryId: number;
  categoryName: string;
  source?: "rule" | "history" | "local" | "ai";
  reason?: string;
  /** Up to two next-best categories, best first. */
  alternatives?: CategoryAlternative[];
}

export interface CategorySuggestionResult {
  decision?: "autoSelect" | "review" | "none";
  suggestion: CategorySuggestion | null;
  proposal?: { categoryKey: string; categoryName: string; reason: string };
  alternatives?: CategoryAlternative[];
  clarification?: "purchasePurpose";
  ruleOffer?: Pick<CategorySuggestion, "categoryId" | "categoryName">;
}

/** A next-best category and the owner-facing reason it is offered. */
export interface CategoryAlternative {
  categoryId: number;
  categoryName: string;
  reason: string;
}

/** GET/POST /records/categories/rules: an owner's "always file this here". */
export interface CategoryRule {
  id: number;
  kind: "item" | "vendor" | "itemVendor";
  /** The item or shop name as the owner gave it. */
  label: string;
  categoryId: number;
  categoryName: string;
  createdAt: string;
}

export interface FutureDatedRecord {
  id: number;
  type: "expense" | "sales";
  date: string;
  description: string;
  amount: number;
  vendor: string | null;
  categoryName: string | null;
}

export interface FutureDatedRecords {
  today: string;
  total: number;
  records: FutureDatedRecord[];
  truncated: boolean;
}

/** Plans and allowances: GET /subscription, and the 402 PLAN_LIMIT_REACHED body. */
export type PlanCode = "FREE" | "PLUS";
export type UsageFeature = "RECEIPT_SCAN" | "AI_CREDIT" | "CSV_IMPORT";
export type LimitedFeature = UsageFeature | "BUSINESS_PROFILES";

/** What ran out. `resetsAt` is null for business profiles, which are a total, not monthly. */
export interface PlanLimit {
  feature: LimitedFeature;
  plan: PlanCode;
  limit: number;
  used: number;
  resetsAt: string | null;
}

/** One plan's allowance per feature: monthly, except business profiles, which are a total. */
export interface PlanAllowance {
  RECEIPT_SCAN: number;
  AI_CREDIT: number;
  CSV_IMPORT: number;
  BUSINESS_PROFILES: number;
}

export interface SubscriptionSummary {
  plan: PlanCode;
  billingMode: "sandbox" | "manual";
  isSimulated: boolean;
  unlimited: boolean;
  startsAt: string | null;
  /** When Pro ends; null on Free. */
  endsAt: string | null;
  /** When a past Pro ended, while the account is back on Free. */
  lapsedAt: string | null;
  cycle: { start: string; resetsAt: string };
  features: { feature: UsageFeature; used: number; limit: number }[];
  businessProfiles: { used: number; limit: number };
  catalogue: {
    provisional: boolean;
    cycleTimezone: string;
    plus: { priceCentavos: number; periodDays: number };
    limits: { FREE: PlanAllowance; PLUS: PlanAllowance };
  };
  /** The owner's latest payments, newest first. */
  payments: OwnerPayment[];
  /** Where to send a Pro payment; null for a channel that is not set up. */
  paymentAccounts: { GOTYME: PaymentAccount | null; MAYA: PaymentAccount | null };
  /** Data URL of the QR an admin uploaded for each set-up account, or null. */
  paymentQr: { GOTYME: string | null; MAYA: string | null };
}

export type PaymentChannel = "GOTYME" | "MAYA";
export type PaymentStatus = "PENDING" | "APPROVED" | "REJECTED";

export interface PaymentAccount {
  name: string;
  number: string;
}

/** A Pro payment as its owner sees it. */
export interface OwnerPayment {
  id: number;
  channel: PaymentChannel;
  reference: string;
  amountCentavos: number;
  /** YYYY-MM-DD. */
  paidOn: string;
  status: PaymentStatus;
  rejectReason: string | null;
  createdAt: string;
  decidedAt: string | null;
}

/** Same shapes as web/src/lib/types.ts. */
export type SupportCategory = "ACCOUNT" | "PAYMENT" | "RECEIPT_SCAN" | "OTHER";
export type SupportStatus = "OPEN" | "RESOLVED";

export interface SupportMessage {
  id: number;
  fromAdmin: boolean;
  body: string;
  readAt: string | null;
  createdAt: string;
}

export interface SupportTicketSummary {
  id: number;
  subject: string;
  category: SupportCategory;
  status: SupportStatus;
  lastMessageAt: string;
  resolvedAt: string | null;
  createdAt: string;
  unread: number;
}

export interface SupportTicketDetail extends Omit<SupportTicketSummary, "unread"> {
  messages: SupportMessage[];
}

// ============================================================
// Budget Target: GET /insights/budget, PUT /business-profiles/:id/budgets/:month
// ============================================================

export type BudgetStatus = "over" | "at_risk" | "on_track" | "no_budget";

export interface BudgetBasis {
  /** The finished months the recommendation averages, newest first (YYYY-MM). */
  months: string[];
  avgSales: number;
  capped: boolean;
}

export interface BudgetCategoryLine {
  categoryId: number;
  name: string;
  costBehavior: ExpenseCostBehavior;
  recommended: number;
  budget: number;
  overridden: boolean;
  spent: number;
  remaining: number;
  projected: number;
  status: BudgetStatus;
}

export interface BudgetNextMonthLine {
  categoryId: number;
  name: string;
  recommended: number;
  budget: number;
  overridden: boolean;
}

export type BudgetAdviceKind = "variable_over" | "variable_at_risk" | "fixed_over" | "spike" | "unbudgeted" | "above_sales" | "on_track";

export interface BudgetAdvice {
  kind: BudgetAdviceKind;
  message: string;
  categoryId: number | null;
  amount: number;
}

export interface BudgetAvailability {
  asOf: string;
  status: "ready" | "no_budget" | "review" | "unavailable";
  daysRemaining: number;
  dayBasis: "operating" | "calendar";
  billCoverage: "included" | "disabled" | "review" | "unavailable";
  protectedAmount: number;
  billsTotal: number;
  available: number | null;
  shortfall: number | null;
  dailyAmount: number | null;
  bills: { scheduleId: number; categoryId: number; label: string; dueDate: string; amount: number; needsReview: boolean; matchingRecords?: { id: number; date: string }[] }[];
  protectedByCategory: { categoryId: number; amount: number }[];
}

export interface BudgetHistory {
  months: { month: string; original: number | null; revised: number; actual: number; source: "approved" | "captured" | "estimated"; revision: number }[];
  month: string;
  days: { date: string; planned: number; actual: number | null; forecast: number | null }[];
  categories: { categoryId: number; name: string }[];
}

export type BudgetPlanIntent =
  | { kind: "maintain" }
  | { kind: "cap" | "reserve"; amount: number }
  | { kind: "transfer"; fromCategoryId: number; toCategoryId: number; amount: number };

export interface BudgetPlanPreview {
  categories: { categoryId: number; amount: number }[];
  total: number;
  minimum: number;
  feasible: boolean;
  revision: number;
  month: string;
}

export interface BudgetAlertPreferences {
  thresholds: number[];
  forecast: boolean;
  bills: boolean;
  categories: boolean;
}

export interface BudgetTarget {
  suggestedTransfer?: { fromCategoryId: number; toCategoryId: number; amount: number } | null;
  availability?: BudgetAvailability | null;
  revision?: number;
  month: string;
  asOf: string;
  daysElapsed: number;
  daysInMonth: number;
  basis: BudgetBasis;
  total: {
    budget: number;
    recommended: number;
    spent: number;
    remaining: number;
    projected: number;
    status: BudgetStatus;
  };
  categories: BudgetCategoryLine[];
  nextMonth: {
    revision?: number;
    month: string;
    /** True while the month is still running: its projected spend stands in for the real figure. */
    estimate: boolean;
    basis: BudgetBasis;
    total: number;
    categories: BudgetNextMonthLine[];
  };
  advice: BudgetAdvice[];
}
