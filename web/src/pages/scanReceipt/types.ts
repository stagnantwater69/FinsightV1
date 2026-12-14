import type { FieldEvidence, ReceiptWarning } from "../../lib/receiptWarnings";
import type { CategoryAlternative, ImportReviewSummary } from "../../lib/types";

/**
 * Every value the server writes to ReceiptScan.confirmationStatus (a plain
 * varchar, not a Prisma enum): "Pending" and "Confirmed" from the scan
 * pipeline, "Deletion Pending" from receiptPurge.service.ts. The batch and
 * history DTOs pass the column through unfiltered, so all three can appear
 * on any of the shapes below. Not exported: scripts/check-type-parity.mjs
 * compares exported names against mobile, which has no equivalent alias.
 */
type ReceiptConfirmationStatus = "Pending" | "Confirmed" | "Deletion Pending";

export interface ReceiptScanResult {
  id: number;
  confirmationStatus?: ReceiptConfirmationStatus;
  receiptBatchId?: number | null;
  receiptOrdinal?: number | null;
  scanRevision: number;
  extractedDate: string | null;
  extractedVendor: string | null;
  extractedDescription: string | null;
  extractedAmount: number | null;
  /** The lines FinSight read off the receipt. Empty on a total-only receipt. */
  items: ScannedItem[];
  /**
   * True when FinSight could not read the receipt's text at all and had AI
   * interpret the photograph instead. These values are a machine's reading of
   * a picture rather than of text, and the screen says so — see the callout.
   */
  visionAssisted?: boolean;
  /**
   * How readable the photograph itself was. Present only on the upload
   * response — it answers "should you take another one?", which is only worth
   * answering while the owner is still holding the receipt.
   */
  captureQuality?: { sharpness: number; brightness: number; tooBlurredToTrust: boolean } | null;
  /** How sure OCR was about this page, 0-100. Null when not measured. */
  ocrConfidence?: number | null;
  /** The line most likely misread, when the items don't add up. */
  suspectItemId?: number | null;
  /**
   * True when the photograph appears to hold more than one receipt.
   *
   * Advisory only. FinSight cannot tell which items belong to which receipt,
   * so it says what it noticed and leaves the decision with the owner.
   */
  looksLikeMultipleReceipts?: boolean;
  /**
   * Every page's own quality reading, in the order they were photographed.
   * Present only on the upload response, for the same reason captureQuality
   * is — it answers "should you retake one of these?", which stops mattering
   * once the scan is confirmed or abandoned.
   */
  pageQualities?: ({
    sharpness: number;
    brightness: number;
    tooBlurredToTrust: boolean;
    width?: number | null;
    height?: number | null;
    tooSmallToRead?: boolean | null;
  } | null)[];
  /**
   * Which stored variant OCR used for each page, in capture order.
   *
   * The review may still show the local source photo. Keeping that separate
   * from the OCR source prevents an adjusted image from being presented as
   * though it replaced the owner's original evidence.
   */
  pageProcessing?: ReceiptPageProcessing[];
  /** Ordered, provider-neutral source and derived evidence for page review. */
  pageEvidence?: ReceiptPageEvidence[];
  /**
   * 1-indexed page numbers that read as the same page photographed twice.
   * Empty on a single-page scan — there is nothing adjacent to compare.
   */
  duplicatePages?: number[];
  /**
   * How far the server has got READING this scan: "Processing" | "Complete" |
   * "Failed". Distinct from confirmationStatus, which is the owner's own
   * decision afterwards. The upload responds before the read finishes, so
   * this is what pollUntilRead waits on.
   */
  processingStatus?: "Processing" | "Complete" | "Failed";
  /** Why the read failed. Present only when processingStatus is "Failed". */
  processingError?: string | null;
  /** Stable failure code used to choose recovery copy without parsing prose. */
  processingErrorCode?: string | null;
  /**
   * Machine-readable warnings the pipeline recorded, each carrying the
   * server's own actionable guidance sentence.
   *
   * These REPLACE the hardcoded prose this screen used to keep per boolean.
   * Web and mobile each wrote their own wording for the same signals and the
   * two had already drifted; the sentence is now the server's, and rendering
   * anything else here re-creates that bug. See lib/receiptWarnings.ts.
   */
  warnings?: ReceiptWarning[];
  /** The server's advisory "is this a receipt at all" check. Same shape as mobile's. */
  receiptLikelihood?: {
    version: string;
    score: number;
    outcome: "likely-receipt" | "uncertain" | "obvious-non-receipt";
  } | null;
  /**
   * Where each extracted value was read from — page, the visible line, and
   * which engine read it. Null for scans read before evidence was recorded,
   * and nulls inside an entry where the origin could not be located. Never
   * invented.
   */
  fieldEvidence?: Record<string, FieldEvidence> | null;
  receiptDetails?: {
    currency: string | null;
    transactionTime: string | null;
    subtotal: number | null;
    tax: number | null;
    tip: number | null;
    discount: number | null;
    paymentMethod: string | null;
    receiptNumber: string | null;
  };
}

export interface ReceiptPageProcessing {
  pageNumber?: number;
  source: "original" | "processed";
  hasProcessedVariant: boolean;
  captureMetadata: unknown;
}

export interface ReceiptPageEvidenceVariant {
  variant: "source" | "derived";
  label: "Source" | "Composite source" | "Rectified" | "Enhanced color" | "Enhanced grayscale" | "Enhanced black and white" | "Processed";
  width: number | null;
  height: number | null;
}

export interface ReceiptPageEvidence {
  pageNumber: number;
  captureMode: "standard" | "long" | null;
  processingMode: string | null;
  ocrInput: "source" | "derived";
  source: ReceiptPageEvidenceVariant;
  derived: ReceiptPageEvidenceVariant | null;
}

export interface ReceiptPageImage {
  pageNumber: number;
  variant: "source" | "derived";
  label: string;
  width: number | null;
  height: number | null;
  url: string;
  expiresInSeconds: number;
}

export type ReceiptPageQuality = NonNullable<ReceiptScanResult["pageQualities"]>[number];

export interface ScannedItem {
  id: number;
  lineNumber: number;
  name: string;
  quantity: number | null;
  unitPrice: number | null;
  amount: number;
  /** FinSight's automatic assignment; the owner may change it. */
  categoryId: number | null;
  /** True for a line the owner typed in, false for one OCR read. */
  addedByOwner?: boolean;
  /**
   * True for a line AI read off the photograph because OCR found none.
   *
   * Kept distinct from an OCR-read line for the same reason addedByOwner is:
   * this screen tells the owner FinSight *read* these items, and that claim
   * must not quietly stretch to cover one a model inferred from a picture.
   */
  extractedByVision?: boolean;
  /**
   * A category FinSight thinks this item needs but the business doesn't have.
   *
   * Only ever an offer. Nothing is created until the owner accepts it — a
   * category appearing in their books that they never asked for is exactly
   * what the categoriser's grounding rules exist to prevent.
   */
  suggestedCategoryName?: string | null;
  /** How sure OCR was about THIS amount, 0-100, or null if not measured. */
  amountConfidence?: number | null;
  /** Which page and printed line this item was read from, and by what. */
  evidence?: FieldEvidence | null;
  /**
   * The earlier line this one may repeat, where two photos of a long receipt
   * overlap and the receipt's total could not settle it. Null when nothing is
   * in doubt. The owner keeps both or removes this one.
   */
  possibleRepeatOf?: { pageNumber: number; name: string; amount: number } | null;
  /** Values the owner has corrected after OCR completed. */
  ownerEditedFields?: ("name" | "amount")[];
  /**
   * How FinSight chose the category, for the review screen: a "low" choice is
   * one the owner should look at, with the reason to show. Null on older scans.
   */
  categorisation?: ItemCategorisation | null;
}

/** Mirrors ItemCategorisation in backend/src/services/receiptScan/categorisation.ts. */
export interface ItemCategorisation {
  confidence: "high" | "medium" | "low";
  source: "rule" | "history" | "item" | "shop" | "none";
  kind: "business" | "personal" | null;
  reason: string | null;
  /** The category was created by this scan. */
  newCategory: boolean;
  /** Up to two next-best categories; absent on scans from before 2026-12-06. */
  alternatives?: CategoryAlternative[];
}

export type ReceiptCaptureBatchStatus =
  | "COLLECTING"
  | "PROCESSING"
  | "READY_FOR_REVIEW"
  | "PARTIAL_FAILURE"
  | "FAILED"
  | "COMPLETE"
  | "CANCELLED";

export interface ReceiptCaptureBatch {
  id: number;
  businessProfileId: number;
  expectedReceiptCount: number;
  status: ReceiptCaptureBatchStatus;
  uploadedReceiptCount: number;
  createdAt: string;
  finishedAt: string | null;
  receipts: {
    receiptOrdinal: number;
    id: number;
    processingStatus: "Processing" | "Complete" | "Failed";
    confirmationStatus: ReceiptConfirmationStatus;
    processingError: string | null;
    processingErrorCode: string | null;
    extractedDate: string | null;
    extractedVendor: string | null;
    extractedAmount: number | null;
    allowedActions: {
      retryProcessing: boolean;
      reviewResult: boolean;
    };
  }[];
}

export interface ReceiptHistoryItem {
  id: number;
  businessProfileId: number;
  recordId?: number | null;
  receiptBatchId: number | null;
  receiptOrdinal: number | null;
  scanRevision: number;
  processingStatus: "Processing" | "Complete" | "Failed";
  confirmationStatus: ReceiptConfirmationStatus;
  processingError: string | null;
  processingErrorCode: string | null;
  extractedDate: string | null;
  extractedVendor: string | null;
  extractedDescription: string | null;
  extractedAmount: number | null;
  createdAt: string;
  pageCount: number;
  allowedActions: {
    retryProcessing: boolean;
    reviewResult: boolean;
  };
  /** Present on History pages. */
  review?: ImportReviewSummary | null;
}

export interface ReceiptHistoryPage {
  items: ReceiptHistoryItem[];
  nextCursor: string | null;
  totalCount?: number;
}

export interface ReceiptPurgeJob {
  id: number;
  receiptScanId: number;
  reason: string;
  status: string;
  stage: string;
  storageObjectsExpected: number;
  storageObjectsDeleted: number;
  requestedAt: string;
  completedAt: string | null;
  lastErrorCode: string | null;
}

export type ReceiptDuplicateReason =
  | "EXACT_IMAGE"
  | "SAME_VENDOR"
  | "SAME_DESCRIPTION"
  | "SAME_DATE"
  | "SAME_TOTAL";

export interface ReceiptDuplicateCandidate {
  id: number;
  target: { kind: "receipt" | "expense"; id: number };
  vendor: string | null;
  date: string;
  total: number;
  scoreBand: "EXACT" | "LIKELY";
  reasons: ReceiptDuplicateReason[];
}

/**
 * The 409 body from POST /records/receipts/:id/confirm when the server wants
 * the owner to look at possible duplicates before it writes anything.
 * DUPLICATE_REVIEW_CHANGED means the matches moved since the last acknowledgement.
 */
export interface ReceiptDuplicateReview {
  code: "DUPLICATE_REVIEW_REQUIRED" | "DUPLICATE_REVIEW_CHANGED";
  sourceFingerprint: string | null;
  candidateSetHash: string;
  candidates: ReceiptDuplicateCandidate[];
  candidateCount: number;
  candidatesTruncated: boolean;
  nextCursor: string | null;
}

/** The owner's answer to a duplicate review, sent back with the confirm body. */
export interface ReceiptDuplicateDecision {
  action: "SAVE_ANYWAY";
  candidateSetHash: string;
}

export interface ReceiptDuplicateCandidatePage {
  sourceFingerprint: string | null;
  candidateSetHash: string | null;
  candidates: ReceiptDuplicateCandidate[];
  candidateCount: number;
  candidatesTruncated: boolean;
  nextCursor: string | null;
}

/**
 * A line the owner is adding because OCR missed it.
 *
 * Held client-side until Confirm, like every other answer on this screen —
 * nothing is written until the owner accepts the whole receipt.
 */
export interface AddedItem {
  /** Local only, for React keys and edits. Server ids don't exist yet. */
  key: string;
  name: string;
  amount: number | "";
  categoryId: number | "";
}

/** One category's share of a receipt. `""` is the not-yet-entered state. */
export interface Split {
  categoryId: number | "";
  amount: number | "";
}

/**
 * Where a field's current value came from.
 *
 * This is the mechanism behind UAT item 29 ("it was clear I could correct the
 * scanned details before saving"). Previously every field was an ordinary
 * input: a vendor OCR failed to read looked exactly like a vendor the owner had
 * deliberately cleared, and nothing on screen distinguished a value FinSight
 * guessed from one the owner typed. The only signal was a single 12px line
 * above the whole form.
 */
export type Origin = "read" | "derived" | "missing" | "edited";

/**
 * The stages of a read, in the order they happen.
 *
 * Each one corresponds to something the client can actually OBSERVE:
 *
 *   uploading    — the multipart POST is in flight.
 *   reading      — the server accepted the photos and is running OCR; this is
 *                  what `processingStatus: "Processing"` means, and it is what
 *                  the poll is waiting on.
 *   checking     — the read came back Complete. The arithmetic reconciliation
 *                  and warnings are already in that response, so this stage is
 *                  the client resolving them against the owner's categories.
 *   categorising — the category list is being refreshed so every item's
 *                  assigned category has an option to render into.
 *
 * There is no fifth "checking duplicates" stage because duplicate detection
 * happens after the record is SAVED, not during the read — showing it here
 * would be describing work that is not being done.
 */
export const SCAN_STAGES = ["uploading", "reading", "checking", "categorising"] as const;
export type ScanStage = (typeof SCAN_STAGES)[number];
