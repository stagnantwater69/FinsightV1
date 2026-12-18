/**
 * One-time conversion to two cost types: every category still MIXED or
 * UNCLASSIFIED, and not chosen by its owner, gets the type FinSight would set
 * for a new category (lib/expenseCostBehavior). Run after the
 * 20261219120000_category_cost_type_auto migration.
 *
 *   npm run convert:cost-types            # dry run: counts only
 *   npm run convert:cost-types -- --apply # writes
 *
 * Safe to rerun: a second run finds nothing to change. Each update is guarded
 * on the old value and the manual flag, so an owner's choice made meanwhile wins.
 * Prints counts only, no names.
 */
import { prisma } from "../src/config/prisma";
import { defaultCostBehavior } from "../src/lib/expenseCostBehavior";

export async function convertCostTypes(apply: boolean) {
  const legacy = await prisma.expenseCategory.findMany({
    where: { costBehavior: { in: ["MIXED", "UNCLASSIFIED"] }, costBehaviorIsManual: false },
    select: { id: true, name: true, costBehavior: true, businessProfile: { select: { type: true } } },
  });
  const counts = { found: legacy.length, fixed: 0, variable: 0, undetermined: 0, written: 0 };
  for (const category of legacy) {
    const type = defaultCostBehavior(category.name, category.businessProfile.type);
    if (type === "UNCLASSIFIED") {
      counts.undetermined++;
      continue;
    }
    counts[type === "FIXED" ? "fixed" : "variable"] += 1;
    if (!apply) continue;
    const { count } = await prisma.expenseCategory.updateMany({
      where: { id: category.id, costBehavior: category.costBehavior, costBehaviorIsManual: false },
      data: { costBehavior: type },
    });
    counts.written += count;
  }
  return counts;
}

if (require.main === module) {
  const apply = process.argv.includes("--apply");
  convertCostTypes(apply)
    .then((counts) => {
      console.log(`${apply ? "Converted" : "Dry run"}: ${counts.found} categories to convert `
        + `(${counts.fixed} fixed, ${counts.variable} variable)${apply ? `, ${counts.written} written` : ""}.`);
    })
    .catch((error: unknown) => { console.error(error); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}
