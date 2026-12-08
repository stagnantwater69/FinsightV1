/**
 * The arithmetic behind the itemised receipt review screen.
 *
 * WHY THIS IS ITS OWN MODULE. These few functions decide how an owner's money
 * is split across categories, what subtotal each one shows, and whether
 * Confirm is allowed at all — and they used to live inline in a 1,500-line
 * component, where nothing could reach them to check. That is the same reason
 * lib/receiptConfirm exists: the payload builder was extracted after a request
 * silently broke against the server's schema, because logic that decides what
 * gets saved has to be testable on its own.
 *
 * EVERYTHING IS IN CENTAVOS, and that is not a stylistic preference. Peso
 * amounts do not survive repeated addition as binary floats: 10.10 + 20.20 +
 * 30.30 gives 60.599999999999994, not 60.60. Summing integers and dividing
 * once at the end is what keeps a category subtotal equal to the sum of the
 * lines an owner can see in it.
 */

/** A line as this screen holds it: a scanned item or one the owner typed. */
export interface ReviewLine {
  key: string;
  centavos: number;
  /** `""` is the not-yet-chosen state, which is distinct from any real id. */
  categoryId: number | "";
}

export interface CategoryGroup {
  categoryId: number | "";
  /** In pesos — divided once, at the end, from an integer sum. */
  subtotal: number;
  count: number;
}

/** A scanned line, as the confirm screen holds it. */
export interface ScannedLine {
  id: number;
  amount: number;
}

/** A line the owner is adding because OCR missed it. */
export interface AddedLine {
  key: string;
  name: string;
  amount: number | "";
  categoryId: number | "";
}

/**
 * Scanned lines and owner-added lines as one list.
 *
 * An added line is included as soon as it has an amount — before it is
 * otherwise complete — so that typing a missed item closes the gap on screen
 * immediately rather than only after it has a name and a category. Whether it
 * is complete enough to SAVE is a separate question, answered by
 * `everyLineIsReady`.
 */
export function toReviewLines(
  items: ScannedLine[],
  itemCategories: Record<number, number | "">,
  addedItems: AddedLine[],
): ReviewLine[] {
  return [
    ...items.map((item) => ({
      key: `scanned-${item.id}`,
      centavos: Math.round(item.amount * 100),
      categoryId: itemCategories[item.id] ?? ("" as number | ""),
    })),
    ...addedItems
      .filter((a) => a.amount !== "")
      .map((a) => ({
        key: a.key,
        centavos: Math.round(Number(a.amount) * 100),
        categoryId: a.categoryId,
      })),
  ];
}

/**
 * One entry per category, each carrying what will be saved as a single expense
 * record. Uncategorised lines group under `""` together, so the screen can show
 * them as one outstanding thing to resolve rather than scattering them.
 */
export function groupByCategory(lines: ReviewLine[]): CategoryGroup[] {
  const groups = new Map<number | "", { centavos: number; count: number }>();
  for (const line of lines) {
    const group = groups.get(line.categoryId) ?? { centavos: 0, count: 0 };
    group.centavos += line.centavos;
    group.count += 1;
    groups.set(line.categoryId, group);
  }
  return [...groups.entries()].map(([categoryId, g]) => ({
    categoryId,
    subtotal: g.centavos / 100,
    count: g.count,
  }));
}

export function sumCentavos(lines: ReviewLine[]): number {
  return lines.reduce((sum, l) => sum + l.centavos, 0);
}

/**
 * Whether an added line is usable.
 *
 * A half-typed row must not enable Confirm — a line with an amount but no
 * category would otherwise be saved into nothing, and one with no name would
 * be saved as a blank description.
 */
export function isAddedLineComplete(line: AddedLine): boolean {
  return (
    line.name.trim() !== "" && line.amount !== "" && Number(line.amount) > 0 && line.categoryId !== ""
  );
}

/**
 * Whether every line is ready to save: each scanned item has a category, and
 * every added row is complete.
 */
export function everyLineIsReady(
  items: ScannedLine[],
  itemCategories: Record<number, number | "">,
  addedItems: AddedLine[],
): boolean {
  const everyScannedHasCategory = items.every(
    (i) => itemCategories[i.id] !== "" && itemCategories[i.id] !== undefined,
  );
  return everyScannedHasCategory && addedItems.every(isAddedLineComplete);
}

/** A category FinSight proposed for scanned lines, held under a stand-in id until the receipt is saved. */
export interface ProposedCategory {
  /** Negative, so it can never collide with a real category id. */
  id: number;
  name: string;
}

/**
 * The new categories this scan proposes, once each (case-insensitive), in
 * first-seen order. Each stand-in id comes from the name, not the position, so
 * removing a line or restoring a draft never moves a choice onto another
 * proposal. Nothing is created until the owner saves (D0-03).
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

/**
 * What a scanned line starts out filed under: the proposed category when there
 * is one (an existing category of that name if the owner has since made it),
 * otherwise the server's pick.
 */
export function initialItemCategory(
  item: { categoryId: number | null; suggestedCategoryName?: string | null },
  proposals: ProposedCategory[],
  categories: { id: number; name: string }[],
): number | "" {
  const name = item.suggestedCategoryName?.trim().toLowerCase();
  if (name) {
    const existing = categories.find((category) => category.name.toLowerCase() === name);
    if (existing) return existing.id;
    const proposal = proposals.find((candidate) => candidate.name.toLowerCase() === name);
    if (proposal) return proposal.id;
  }
  return item.categoryId ?? "";
}
