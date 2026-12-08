/**
 * New categories a scan proposes, and where each line starts.
 *
 * A scan can carry a category name the business does not have (the line sits
 * in Uncategorized server-side). The review starts the line on that proposal,
 * as CSV import does, under a negative stand-in id; the category is created
 * only when the owner saves the receipt (D0-03). Web has the same rule in
 * lib/receiptReview.ts.
 */
export interface ProposedCategory {
  /** Negative, so it can never collide with a real category id. */
  id: number;
  name: string;
}

/**
 * Each proposal once (case-insensitive), in first-seen order. The stand-in id
 * comes from the name, not the position, so removing a line or restoring a
 * draft never moves a choice onto another proposal.
 */
export function proposedCategories(items: { suggestedCategoryName?: string | null }[]): ProposedCategory[] {
  const byKey = new Map<string, ProposedCategory>();
  const used = new Set<number>();
  for (const item of items) {
    const name = item.suggestedCategoryName?.trim();
    if (!name || byKey.has(name.toLowerCase())) continue;
    let id = standInId(name.toLowerCase());
    while (used.has(id)) id -= 1;
    used.add(id);
    byKey.set(name.toLowerCase(), { id, name });
  }
  return [...byKey.values()];
}

/**
 * Clears a line still filed under a proposal the scan no longer makes (its
 * only source line was removed, or a draft predates the current ids), so the
 * owner picks again instead of the save failing on an id nothing creates.
 * Returns the same object when nothing changes.
 */
export function dropStaleProposals<T extends number | "" | null>(
  itemCategories: Record<number, T>,
  proposals: ProposedCategory[],
  empty: T,
): Record<number, T> {
  const live = new Set(proposals.map((proposal) => proposal.id));
  const stale = Object.entries(itemCategories).filter(([, id]) => typeof id === "number" && id < 0 && !live.has(id));
  if (stale.length === 0) return itemCategories;
  return { ...itemCategories, ...Object.fromEntries(stale.map(([key]) => [key, empty])) };
}

// shortcut: a 31-bit hash, so two names can collide and the bumped one then depends on order;
// upgrade to a wider hash if proposals ever stop coming from the fixed category names.
function standInId(key: string): number {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.codePointAt(0)!) | 0;
  return -(Math.abs(hash) % 1_000_000_000) - 1;
}

/** The proposal (or an existing category of that name), otherwise the server's pick. */
export function initialItemCategory(
  item: { categoryId: number | null; suggestedCategoryName?: string | null },
  proposals: ProposedCategory[],
  categories: { id: number; name: string }[],
): number | null {
  const name = item.suggestedCategoryName?.trim().toLowerCase();
  if (name) {
    const existing = categories.find((category) => category.name.toLowerCase() === name);
    if (existing) return existing.id;
    const proposal = proposals.find((candidate) => candidate.name.toLowerCase() === name);
    if (proposal) return proposal.id;
  }
  return item.categoryId ?? null;
}

interface CategorisedRow {
  categoryId: number | null;
  categorisation?: {
    confidence: "high" | "medium" | "low";
    reason: string | null;
    newCategory: boolean;
    alternatives?: { categoryId: number; categoryName: string; reason: string }[];
  } | null;
}

/**
 * The next-best categories to offer under a row, while FinSight's pick still
 * stands. Gone once the owner chooses for themselves, never under their own
 * rule, and only categories the business still has. Web applies the same rule
 * inline in ScanReceipt.tsx.
 */
export function alternativesToOffer(
  item: CategorisedRow,
  currentCategoryId: number | null,
  categoryIds: ReadonlySet<number>,
  /** Where FinSight started the row; a proposal when there is one. */
  pickedCategoryId: number | null = item.categoryId,
) {
  const categorisation = item.categorisation;
  if (!categorisation || categorisation.confidence === "high" || currentCategoryId !== pickedCategoryId) return [];
  return (categorisation.alternatives ?? []).filter((alt) => alt.categoryId !== currentCategoryId && categoryIds.has(alt.categoryId));
}

/**
 * Why FinSight is unsure of a row's category, to show under it — until the
 * owner answers by choosing a category themselves, at which point the doubt
 * is theirs to have settled and the note goes.
 */
export function categoryReviewNote(
  item: CategorisedRow,
  currentCategoryId: number | null,
  pickedCategoryId: number | null = item.categoryId,
): string | null {
  const categorisation = item.categorisation;
  if (categorisation?.confidence !== "low" || !categorisation.reason) return null;
  return currentCategoryId === pickedCategoryId ? categorisation.reason : null;
}

/** The categories this scan created, by name, once each, in the order the rows use them. */
export function categoriesCreatedByScan(items: CategorisedRow[], categories: { id: number; name: string }[]): string[] {
  const names: string[] = [];
  for (const item of items) {
    if (!item.categorisation?.newCategory) continue;
    const name = categories.find((category) => category.id === item.categoryId)?.name;
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}
