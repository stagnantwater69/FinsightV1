import type { ReceiptItemEvidenceInput } from "./types";
import { prisma } from "../../config/prisma";
import { logger } from "../../config/logger";
import type { Prisma, ReceiptScanItem } from "@prisma/client";
import {
  categoryAlternatives,
  categoryFromHistory,
  categoryFromRecurringHistory,
  categoryFromSemanticHistory,
  categoryFromSimilarHistory,
  type CategoryAlternative,
  type ConfirmedCategoryChoice,
} from "../../lib/categoryHistory";
import { categoryFromRules, loadCategoryRules, type LoadedCategoryRule } from "../../lib/categoryRules";
import { categoriseReceiptLines, conflictingPurposeChoices, isNonPurchaseLine, stockedProductClasses, type CategoryDecision } from "../../lib/itemCategoriser";
import {
  categoryKind,
  findExistingCategory,
  taxonomyEntry,
  type ExpenseKind,
} from "../../lib/expenseTaxonomy";

const UNCATEGORISED = "Uncategorized";
export type ReceiptCategorisationDb = Prisma.TransactionClient | typeof prisma;

/**
 * The standing home for an item nothing else fits.
 *
 * Created per business profile on first need rather than at signup, so a
 * business that never scans a receipt never acquires a category it doesn't
 * use. Matched case-insensitively first, so an owner who already has their
 * own "Uncategorized" keeps it instead of getting a near-duplicate.
 */
export async function ensureUncategorised(
  businessProfileId: number,
  db: ReceiptCategorisationDb = prisma,
): Promise<number> {
  const existing = await db.expenseCategory.findFirst({
    where: { businessProfileId, name: { equals: UNCATEGORISED, mode: "insensitive" } },
  });
  if (existing) return existing.id;
  // skipDuplicates, not create: two receipts reaching here at once would
  // otherwise both insert and one would fail on the unique name.
  await db.expenseCategory.createMany({
    data: {
      businessProfileId,
      name: UNCATEGORISED,
      description: "Items FinSight could not confidently categorise. Reassign them as you review.",
    },
    skipDuplicates: true,
  });
  const created = await db.expenseCategory.findFirstOrThrow({
    where: { businessProfileId, name: UNCATEGORISED },
    select: { id: true },
  });
  return created.id;
}

/**
 * How many recent confirmed item choices are considered for a local match.
 * Rows are newest first, so a more recent owner correction wins. 500, because
 * one long restocking receipt is over fifty rows and 100 forgot last month.
 */
const PRIOR_CHOICE_LOOKBACK = 500;

/**
 * What this business has confirmed about receipt items before, newest first.
 * Pending scans and Uncategorized rows are not owner category decisions. When
 * the item became an expense, the expense's category is the owner's latest
 * word on it, so a later correction there wins over the scan's pick.
 */
async function recentCategoryChoices(
  businessProfileId: number,
  db: ReceiptCategorisationDb,
): Promise<ConfirmedCategoryChoice[]> {
  const rows = await db.receiptScanItem.findMany({
    where: {
      receiptScan: { businessProfileId, confirmationStatus: "Confirmed" },
      OR: [
        { category: { businessProfileId } },
        { expenseRecord: { is: { businessProfileId, category: { is: { businessProfileId } } } } },
      ],
    },
    select: {
      name: true,
      category: { select: { id: true, name: true, businessProfileId: true } },
      receiptScan: { select: { extractedVendor: true } },
      expenseRecord: {
        select: { vendor: true, category: { select: { id: true, name: true, businessProfileId: true } } },
      },
    },
    orderBy: { id: "desc" },
    take: PRIOR_CHOICE_LOOKBACK,
  });

  return rows.flatMap((r) => {
    const category = r.expenseRecord?.category ?? r.category;
    if (!category || category.businessProfileId !== businessProfileId) return [];
    if (category.name.toLowerCase() === UNCATEGORISED.toLowerCase()) return [];
    return [{
      description: r.name,
      vendor: r.expenseRecord?.vendor ?? r.receiptScan.extractedVendor,
      categoryId: category.id,
      categoryName: category.name,
    }];
  });
}

/**
 * How one item's category was chosen, stored with the item for the review
 * screen: whether to ask the owner to look, and why.
 */
export interface ItemCategorisation {
  /** "high" only from a rule the owner wrote, per D0-03. */
  confidence: "high" | "medium" | "low";
  /** rule: the owner's rule; history: they filed this exact item before; item: its own words; shop: the kind of shop; none: nothing fitted. */
  source: "rule" | "history" | "item" | "shop" | "none";
  kind: ExpenseKind | null;
  /** Owner-facing, shown when the choice needs a look. Null when there is nothing to say. */
  reason: string | null;
  /** The scan created the category. Only scans from before proposals were introduced (2026-12-06) set it; new ones propose instead. */
  newCategory: boolean;
  /** Up to two next-best existing categories, best first. Never on a rule's pick: the owner already decided. */
  alternatives: CategoryAlternative[];
}

/**
 * Categorises the extracted lines and stores them against the scan.
 *
 * LOCAL, per D0-03 — no receipt text leaves this worker for it:
 *
 *   1. The owner's rule for this item or shop, then their earlier decision
 *      for this exact item and vendor.
 *   2. The business-first categoriser (lib/itemCategoriser): what the item is,
 *      read against what the business does and what else is on the receipt.
 *   3. The decision lands in the owner's existing category for it, under any
 *      of its usual names. When there is none, the line waits in Uncategorized
 *      with the standard category as `suggestedCategoryName`, created only if
 *      the owner accepts it (D0-03). Nothing fits at all: Uncategorized.
 *
 * Every assignment is a draft the owner reviews before anything is saved, and
 * the review screen keeps whatever the owner changes.
 */
export async function persistCategorisedItems(
  businessProfileId: number,
  receiptScanId: number,
  parsedItems: { name: string; quantity: number | null; unitPrice: number | null; amount: number }[],
  vendor: string | null,
  extractedByVision = false,
  /** Per-item OCR confidence, positionally aligned with parsedItems. */
  amountConfidences: (number | null)[] = [],
  /** Per-item provenance (page + printed line), positionally aligned. Null entries stay unrecorded. */
  itemEvidence: (ReceiptItemEvidenceInput | null)[] = [],
  db: ReceiptCategorisationDb = prisma,
): Promise<ReceiptScanItem[]> {
  // A recovered attempt replaces any partial result left by the prior worker.
  await db.receiptScanItem.deleteMany({ where: { receiptScanId } });
  if (parsedItems.length === 0) return [];

  const [categories, profile] = await Promise.all([
    // Oldest first, so the choice between two matching categories never depends on row order.
    db.expenseCategory.findMany({ where: { businessProfileId }, select: { id: true, name: true }, orderBy: { id: "asc" } }),
    db.businessProfile.findUnique({ where: { id: businessProfileId }, select: { type: true } }),
  ]);

  // A prior Uncategorized row records no category decision to reuse.
  const assignable = categories.filter((c) => c.name.toLowerCase() !== UNCATEGORISED.toLowerCase());

  let history: ConfirmedCategoryChoice[] = [];
  try {
    history = await recentCategoryChoices(businessProfileId, db);
  } catch {
    logger.error(
      { operation: "receipt-item-categorisation", failureKind: "history-read-failed" },
      "Confirmed category history could not be read; categorising without it",
    );
  }

  let rules: LoadedCategoryRule[] = [];
  try {
    rules = await loadCategoryRules(businessProfileId, db);
  } catch {
    logger.error(
      { operation: "receipt-item-categorisation", failureKind: "rules-read-failed" },
      "Category rules could not be read; categorising without them",
    );
  }

  const assignableIds = new Set(assignable.map((category) => category.id));
  const categoryByIndex = new Map<number, number>();
  const categorisationByIndex = new Map<number, ItemCategorisation>();
  parsedItems.forEach((item, index) => {
    // The owner's own rule is an instruction, not a guess: it goes first.
    const rule = categoryFromRules(rules, item.name, vendor);
    if (rule && categories.some((category) => category.id === rule.categoryId)) {
      categoryByIndex.set(index, rule.categoryId);
      categorisationByIndex.set(index, { confidence: "high", source: "rule", kind: categoryKind(rule.categoryName), reason: null, newCategory: false, alternatives: [] });
      return;
    }
    const exact = categoryFromHistory(history, item.name, vendor);
    if (!exact && isNonPurchaseLine(item.name)) return;
    const prior = exact ?? categoryFromSimilarHistory(history, item.name, vendor);
    const match = prior ?? categoryFromRecurringHistory(history, item.name, vendor)
      ?? categoryFromSemanticHistory(history, item.name, vendor);
    if (match && assignableIds.has(match.categoryId)) {
      categoryByIndex.set(index, match.categoryId);
      categorisationByIndex.set(index, {
        confidence: exact ? "medium" : "low",
        source: "history",
        kind: categoryKind(match.categoryName),
        reason: exact ? null : prior ? "You filed this item here in another size. Check it."
          : "You used this category for similar products from this vendor. Check this one.",
        newCategory: false,
        alternatives: [],
      });
    }
  });

  // The categoriser reads the whole receipt at once — whether a line is stock
  // depends on what else was bought with it — and fills what history did not.
  const decisions = categoriseReceiptLines(
    parsedItems.map((item) => ({ name: item.name, quantity: item.quantity })),
    { businessType: profile?.type ?? null, vendor, stocksGoods: stockedProductClasses(history) },
  );
  // A standard category the business does not have is proposed, not created
  // (D0-03): the line waits in Uncategorized and the review screen offers it.
  const proposalByIndex = new Map<number, string>();
  decisions.forEach((decision: CategoryDecision | null, index) => {
    if (!decision || categoryByIndex.has(index)) return;
    // A business set up before Cooking Gas existed keeps LPG in its Fuel category.
    const existing = findExistingCategory(assignable, decision.key)
      ?? (decision.key === "cooking_gas" ? findExistingCategory(assignable, "fuel") : null);
    if (existing) categoryByIndex.set(index, existing.id);
    else proposalByIndex.set(index, taxonomyEntry(decision.key).name);
    categorisationByIndex.set(index, {
      confidence: decision.confidence,
      source: decision.source,
      kind: decision.kind,
      reason: decision.confidence === "low" ? decision.reason : null,
      newCategory: false,
      alternatives: [],
    });
  });

  // The next-best choices, for lines the owner should look at anyway.
  parsedItems.forEach((item, index) => {
    const categorisation = categorisationByIndex.get(index);
    if (categorisation?.source === "rule" || isNonPurchaseLine(item.name)) return;
    const decision = decisions[index];
    const reviewKey = decision?.competingKey ?? (decision?.confidence !== "low" ? decision?.key : undefined);
    const read = reviewKey ? findExistingCategory(assignable, reviewKey) : null;
    const purposeChoices = !decision && !categorisation ? conflictingPurposeChoices(item.name, assignable) : null;
    const alternatives = purposeChoices ?? categoryAlternatives(history, item.name, {
      pickedId: categoryByIndex.get(index) ?? null,
      assignableIds,
      categoriser: read && decision ? {
        categoryId: read.id,
        categoryName: read.name,
        reason: decision.competingKey ? "This category may fit how you use the item." : decision.source === "shop" ? "Fits the kind of shop this is from." : "Fits what this item is.",
      } : null,
    });
    if (categorisation) categorisation.alternatives = alternatives;
    else if (alternatives.length > 0) {
      categorisationByIndex.set(index, { confidence: "low", source: "none", kind: null, reason: null, newCategory: false, alternatives });
    }
  });

  // Only pay for the Uncategorized category if something actually needs it.
  const needsFallback = parsedItems.some((_, index) => !categoryByIndex.has(index));
  const uncategorisedId = needsFallback ? await ensureUncategorised(businessProfileId, db) : null;

  await db.receiptScanItem.createMany({
    data: parsedItems.map((item, i) => {
      const evidence = itemEvidence[i] ?? null;
      const categorisation: ItemCategorisation = categorisationByIndex.get(i) ?? {
        confidence: "low",
        source: "none",
        kind: null,
        // No note: the Uncategorized picker already says a category is needed.
        reason: null,
        newCategory: false,
        alternatives: [],
      };
      // Provenance only when something can actually be pointed at. An entry
      // that would say {null, null} carries no evidence, so none is claimed —
      // the extraction SOURCE is already on extractedByVision.
      const located = evidence && (evidence.pageNumber !== null || evidence.sourceText !== null);
      return {
        receiptScanId,
        lineNumber: i + 1,
        name: item.name.slice(0, 255),
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        amount: item.amount,
        categoryId: categoryByIndex.get(i) ?? uncategorisedId,
        suggestedCategoryName: proposalByIndex.get(i) ?? null,
        extractedByVision,
        amountConfidence: amountConfidences[i] ?? null,
        // How the category was chosen rides with the line's provenance: both
        // are the pipeline's account of how this row came to be.
        evidence: {
          ...(located
            ? {
                pageNumber: evidence.pageNumber,
                sourceText: evidence.sourceText,
                source: extractedByVision ? "vision" : "ocr",
                ...(evidence.possibleRepeatOf ? { possibleRepeatOf: evidence.possibleRepeatOf } : {}),
              }
            : {}),
          categorisation,
        } as unknown as Prisma.InputJsonValue,
      };
    }),
  });

  return db.receiptScanItem.findMany({ where: { receiptScanId }, orderBy: { lineNumber: "asc" } });
}
