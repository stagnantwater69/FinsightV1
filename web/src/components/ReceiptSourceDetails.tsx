import { useEffect, useState } from "react";
import { ReceiptPagePreview } from "../pages/scanReceipt/ReceiptPagePreview";
import { api } from "../lib/api";
import { formatCalendarDate } from "../lib/dates";
import { getErrorMessage } from "../lib/errors";
import { receiptOriginLines } from "../lib/receiptOriginLines";
import type { SourceSelection } from "../lib/recordSource";
import type { RecordDetail, RecordOrigin, RecordSourceDetails } from "../lib/types";
import { Button } from "./Button";
import { Money } from "./Money";
import { ReceiptItemsSkeleton } from "./RecordSourceSkeleton";
import { SkeletonLine } from "./Skeleton";
import { Callout } from "./ui";

type ReceiptOrigin = Extract<RecordOrigin, { kind: "receipt_scan" }>;
type ReceiptRecord = RecordDetail & { origin: ReceiptOrigin };

function itemCategory(item: { categoryName?: string | null }) {
  return item.categoryName || "Uncategorized";
}

export function ReceiptSourceDetails({ record, source }: { record: SourceSelection; source: RecordSourceDetails }) {
  const { businessProfileId, id, type } = record;
  const { sourceId, selectedRecord } = source;
  const [savedRecord, setSavedRecord] = useState<ReceiptRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [categoryFilter, setCategoryFilter] = useState<string | null>();

  useEffect(() => {
    if (type !== "expense") return;
    const controller = new AbortController();
    api.get<RecordDetail>(`/records/expenses/${id}`, { signal: controller.signal }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (data.businessProfileId === businessProfileId && data.origin?.kind === "receipt_scan" && data.origin.scanId === sourceId) {
        setSavedRecord({ ...data, origin: data.origin });
      }
    }, (err: unknown) => {
      if (!controller.signal.aborted) setError(getErrorMessage(err));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [attempt, businessProfileId, id, sourceId, type]);

  const origin = savedRecord?.origin;
  const items = origin ? receiptOriginLines(origin) : [];
  const categoryTotals = new Map<string, { count: number; cents: number }>();
  for (const item of items) {
    const name = itemCategory(item);
    const totals = categoryTotals.get(name) ?? { count: 0, cents: 0 };
    totals.count += 1;
    totals.cents += Math.round(item.amount * 100);
    categoryTotals.set(name, totals);
  }
  const recordCategories = new Set(items.filter((item) => item.mine).map(itemCategory));
  const recordCategory = recordCategories.size === 1 ? recordCategories.values().next().value : undefined;
  const activeCategory = categoryFilter === undefined
    ? categoryTotals.size > 1 ? recordCategory ?? null : null
    : categoryFilter;
  const categoryOptions = Array.from(categoryTotals.keys());
  if (recordCategory) {
    categoryOptions.splice(categoryOptions.indexOf(recordCategory), 1);
    categoryOptions.unshift(recordCategory);
  }
  const visibleItems = activeCategory === null ? items : items.filter((item) => itemCategory(item) === activeCategory);
  const expense = savedRecord ?? selectedRecord;
  const siblingTotal = origin?.siblings.reduce((sum, sibling) => sum + Math.round(sibling.amount * 100), 0) ?? 0;
  const total = (Math.round(expense.amount * 100) + siblingTotal) / 100;
  const vendor = savedRecord?.vendor?.trim() || origin?.extractedVendor || (source.title !== "Receipt scan" ? source.title : null);
  const splittingCount = (origin?.siblings.length ?? 0) + 1;
  const loadingItems = type === "expense" && loading;

  return (
    <div className="min-w-0 space-y-6 motion-safe:animate-fade-up">
      <section aria-label="Receipt summary" className="overflow-hidden rounded-2xl border border-paper-200 bg-paper">
        <dl className="grid sm:grid-cols-[minmax(0,1fr)_minmax(10rem,0.34fr)]">
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-4 p-4 sm:p-5">
            <div className="col-span-2 min-w-0">
              <dt className="text-xs font-semibold text-ink-600">Vendor</dt>
              <dd className="mt-0.5">
                <h2 className="text-xl font-bold text-ink-900 [overflow-wrap:anywhere]">{vendor ?? "Not provided"}</h2>
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-semibold text-ink-600">Description</dt>
              <dd className="mt-0.5 text-sm font-medium text-ink-900 [overflow-wrap:anywhere]">{expense.description || "Not provided"}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-ink-600">Date</dt>
              <dd className="mt-0.5 text-sm font-medium text-ink-900">{formatCalendarDate(expense.date)}</dd>
            </div>
          </div>
          <div className="flex flex-col justify-center border-t border-paper-200 bg-tint-brand p-4 sm:border-l sm:border-t-0 sm:p-5">
            <dt className="text-xs font-semibold text-tone-brand">{origin || loadingItems ? "Total amount" : "Selected record total"}</dt>
            <dd className="mt-1 text-2xl font-bold text-ink-900 [overflow-wrap:anywhere]">
              {loadingItems ? <SkeletonLine className="h-8 w-28" /> : <Money value={total} />}
            </dd>
            {splittingCount > 1 ? (
              <dd className="mt-1 text-xs text-ink-600">Across {splittingCount} expense records</dd>
            ) : null}
          </div>
        </dl>
      </section>

      <div className="grid min-w-0 gap-5 xl:auto-rows-[clamp(30rem,calc(100dvh-19rem),48rem)] xl:grid-cols-2">
        <section aria-label="Receipt items" className="min-w-0 space-y-2 rounded-2xl border border-paper-200 bg-paper p-4 sm:p-5 xl:flex xl:min-h-0 xl:flex-col">
          <h2 className="flex min-h-tap shrink-0 items-center text-lg font-semibold text-ink-900">Receipt items{items.length ? ` (${items.length})` : ""}</h2>
          {error ? (
            <Callout tone="warn">
              <p role="alert">{error}</p>
              <Button type="button" size="sm" variant="secondary" className="mt-2" onClick={() => {
                setError(null);
                setLoading(true);
                setAttempt((value) => value + 1);
              }}>Try again</Button>
            </Callout>
          ) : loadingItems ? (
            <div role="status" className="min-h-0 overflow-hidden">
              <span className="sr-only">Loading receipt items…</span>
              <ReceiptItemsSkeleton />
            </div>
          ) : items.length ? (
            <>
              <div role="group" aria-label="Filter receipt items by category" className="flex shrink-0 flex-wrap gap-x-2 xl:max-h-36 xl:overflow-y-auto">
                {[null, ...categoryOptions].map((category) => {
                  const selected = category === activeCategory;
                  const totals = category === null ? undefined : categoryTotals.get(category);
                  return (
                    <button
                      key={category === null ? "all" : `category:${category}`}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setCategoryFilter(category)}
                      className="inline-flex min-h-tap max-w-full items-center rounded-full"
                    >
                      <span className={`inline-flex max-w-full flex-wrap items-center gap-x-1 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors [overflow-wrap:anywhere] ${
                        selected ? "bg-control text-on-control" : "bg-paper-200 text-ink-700 hover:bg-paper-100"
                      }`}>
                        <span>{category ?? "All"} ({totals?.count ?? items.length})</span>
                        {selected && totals ? <span>· <Money value={totals.cents / 100} className="text-on-control" /></span> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div key={activeCategory === null ? "all" : `category:${activeCategory}`} className="scroll-none relative max-h-[65vh] overflow-auto rounded-xl border border-paper-200 xl:min-h-0 xl:max-h-none" role="region" aria-label="Receipt items table" tabIndex={0}>
                <table className="w-full min-w-[17rem] text-left text-sm">
                  <caption className="sr-only">Receipt items in line order</caption>
                  <thead className="sticky top-0 bg-paper-100 text-xs font-semibold tracking-wide text-ink-600 uppercase">
                    <tr>
                      <th scope="col" className="px-2.5 py-2.5">Item</th>
                      <th scope="col" className="px-2.5 py-2.5 text-right">Qty</th>
                      <th scope="col" className="px-2.5 py-2.5 text-right">Price</th>
                      <th scope="col" className="w-1/4 px-2.5 py-2.5">Category</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-paper-200">
                    {visibleItems.map((item) => (
                      <tr key={item.key} aria-current={item.mine ? "true" : undefined} className={item.mine ? "bg-tint-brand" : undefined}>
                        <th scope="row" className="px-2.5 py-2.5 text-left font-semibold text-ink-900">
                          <span className="block [overflow-wrap:anywhere]">{item.name}</span>
                          {item.addedByOwner ? <span className="block text-xs font-normal text-ink-600">Added manually</span> : null}
                        </th>
                        <td className="figure whitespace-nowrap px-2.5 py-2.5 text-right text-ink-600">{item.quantity ?? "–"}</td>
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-right font-semibold text-ink-900"><Money value={item.amount} /></td>
                        <td className="px-2.5 py-2.5 text-xs text-ink-600 [overflow-wrap:anywhere]">{itemCategory(item)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {visibleItems.some((item) => item.mine) && origin?.otherLines?.length ? (
                <p className="shrink-0 text-xs text-ink-600">Highlighted items belong to the selected record.</p>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-ink-600">No individual items are available for this receipt.</p>
          )}
        </section>
        <section aria-label="Original receipt" className="min-w-0 space-y-3 rounded-2xl border border-paper-200 bg-paper p-4 sm:p-5 xl:flex xl:min-h-0 xl:flex-col">
          {source.files.length ? (
            <ReceiptPagePreview scanId={sourceId} savedPages={source.files} />
          ) : (
            <>
              <h2 className="text-lg font-semibold text-ink-900">Original receipt</h2>
              <p className="text-sm text-ink-600">The original file is unavailable.</p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
