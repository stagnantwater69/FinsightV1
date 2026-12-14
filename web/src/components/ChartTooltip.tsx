import type { ReactNode } from "react";

/**
 * The one tooltip every chart uses: a dark card with a title and one row per
 * series, each row led by its series' colour so the reading matches the mark
 * without relying on colour alone (the row is also named).
 */
export function ChartTooltip({
  title,
  rows,
  footer,
}: {
  title: ReactNode;
  rows: { label: ReactNode; value: ReactNode; color?: string; strong?: boolean }[];
  footer?: ReactNode;
}) {
  return (
    <div className="min-w-[11rem] max-w-[min(19rem,80vw)] rounded-xl border border-paper-200 bg-paper px-3.5 py-3 text-ink-900 shadow-md">
      <p className="text-[13px] font-bold text-ink-900">{title}</p>
      <dl className="mt-2 space-y-1.5 text-[13px]">
        {rows.map((row, i) => (
          <div key={i} className="flex items-center justify-between gap-5">
            <dt className="flex items-center gap-1.5 text-ink-600">
              {row.color ? (
                <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: row.color }} />
              ) : null}
              {row.label}
            </dt>
            <dd className={`figure ${row.strong ? "font-bold" : "font-semibold"} text-ink-900`}>{row.value}</dd>
          </div>
        ))}
      </dl>
      {footer ? <div className="mt-1.5 border-t border-paper-200 pt-1.5 text-xs text-ink-600">{footer}</div> : null}
    </div>
  );
}
