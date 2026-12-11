import type { SourceKind } from "../lib/recordSource";
import { SkeletonLine } from "./Skeleton";

export function RecordSourceSkeleton({ kind, label }: { kind?: SourceKind; label?: string }) {
  const receipt = kind === "receipt_scan";
  const message = receipt ? "Loading receipt details…" : kind === "csv_import" ? "Loading CSV details…" : "Loading source details…";

  return (
    <div role="status" className="motion-safe:animate-fade-up">
      <span className="sr-only">{label ?? message}</span>
      {receipt ? (
        <div aria-hidden className="min-w-0 space-y-6">
          <div className="grid overflow-hidden rounded-2xl border border-paper-200 bg-paper sm:grid-cols-[minmax(0,1fr)_minmax(10rem,0.34fr)]">
            <div className="space-y-4 p-4 sm:p-5">
              <div className="space-y-2">
                <SkeletonLine className="w-12" />
                <SkeletonLine className="h-5 w-52 max-w-full" />
              </div>
              <div className="flex justify-between gap-4">
                <div className="w-2/3 space-y-2"><SkeletonLine className="w-20" /><SkeletonLine className="w-4/5" /></div>
                <div className="w-20 space-y-2"><SkeletonLine className="w-8" /><SkeletonLine /></div>
              </div>
            </div>
            <div className="flex flex-col justify-center gap-2 border-t border-paper-200 bg-tint-brand p-4 sm:border-l sm:border-t-0 sm:p-5">
              <SkeletonLine className="w-20" />
              <SkeletonLine className="h-7 w-28" />
            </div>
          </div>
          <div className="grid min-w-0 gap-5 xl:auto-rows-[clamp(30rem,calc(100dvh-19rem),48rem)] xl:grid-cols-2">
            <div className="min-w-0 overflow-hidden rounded-2xl border border-paper-200 bg-paper p-4 sm:p-5">
              <div className="flex min-h-tap items-center"><SkeletonLine className="h-4 w-36" /></div>
              <ReceiptItemsSkeleton />
            </div>
            <div className="flex min-w-0 flex-col gap-3 rounded-2xl border border-paper-200 bg-paper p-4 sm:p-5">
              <div className="flex min-h-tap items-center justify-between gap-4"><SkeletonLine className="h-4 w-36" /><SkeletonLine className="w-20" /></div>
              <div className="flex flex-wrap gap-2">
                <div className="skeleton h-11 w-16 rounded-lg" />
                <div className="skeleton h-11 w-32 rounded-lg" />
              </div>
              <div className="flex min-h-52 flex-1 justify-center rounded-xl border border-paper-200 bg-paper-100 p-2">
                <div className="skeleton w-2/5 rounded-lg" />
              </div>
              <SkeletonLine className="w-16" />
            </div>
          </div>
        </div>
      ) : (
        <div aria-hidden className="min-w-0 space-y-5 rounded-2xl border border-paper-200 bg-paper p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-paper-200 pb-4">
            <div className="space-y-2">
              <SkeletonLine className="w-20" />
              <SkeletonLine className="h-5 w-48 max-w-full" />
              <SkeletonLine className="w-40" />
            </div>
            <SkeletonLine className="hidden w-32 sm:block" />
          </div>
          <div className="space-y-3">
            <div className="flex min-h-tap items-center"><SkeletonLine className="h-4 w-32" /></div>
            <div className="grid grid-cols-2 gap-3 lg:flex">
              {["lg:w-40", "lg:w-32", "lg:w-36", "lg:w-36"].map((width, index) => (
                <div key={index} className={`min-w-0 space-y-1 ${width}`}>
                  <SkeletonLine className="w-16" />
                  <div className="skeleton h-11 rounded-xl" />
                </div>
              ))}
            </div>
            <SkeletonTable kind="csv_import" />
          </div>
        </div>
      )}
    </div>
  );
}

export function ReceiptItemsSkeleton() {
  return (
    <div aria-hidden className="min-h-0 overflow-hidden">
      <div className="flex min-h-tap items-center gap-2">
        <SkeletonLine className="h-6 w-14 rounded-full" />
        <SkeletonLine className="h-6 w-24 rounded-full" />
        <SkeletonLine className="h-6 w-20 rounded-full" />
      </div>
      <SkeletonTable kind="receipt_scan" />
    </div>
  );
}

function SkeletonTable({ kind }: { kind: SourceKind }) {
  return (
    <div className="overflow-hidden rounded-xl border border-paper-200">
      <table className="w-full table-fixed">
        <thead className="bg-paper-100"><SourceRowsSkeleton kind={kind} count={1} /></thead>
        <tbody className="divide-y divide-paper-200"><SourceRowsSkeleton kind={kind} /></tbody>
      </table>
    </div>
  );
}

export function SourceRowsSkeleton({ kind, count = 6 }: { kind: SourceKind; count?: number }) {
  const csv = kind === "csv_import";
  return Array.from({ length: count }, (_, index) => (
    <tr key={index} aria-hidden>
      {csv ? (
        <>
          <td className="hidden w-[12%] px-3 py-3 sm:table-cell"><SkeletonLine className="w-12 max-w-full" /></td>
          <td className="hidden w-[14%] px-3 py-3 sm:table-cell"><SkeletonLine className="w-20 max-w-full" /></td>
        </>
      ) : null}
      <td className="px-3 py-3"><SkeletonLine className={index % 3 === 1 ? "w-1/2" : "w-4/5"} /></td>
      {!csv ? <td className="w-[12%] px-3 py-3"><SkeletonLine className="ml-auto w-5 max-w-full" /></td> : null}
      {csv ? <td className="w-1/5 px-3 py-3"><SkeletonLine className="w-24 max-w-full" /></td> : null}
      <td className="w-[22%] px-3 py-3 sm:w-[14%]"><SkeletonLine className="ml-auto w-16 max-w-full" /></td>
      {!csv ? <td className="w-1/4 px-3 py-3"><SkeletonLine className="w-24 max-w-full" /></td> : null}
    </tr>
  ));
}
