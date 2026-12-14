import { useState } from "react";
import { Money } from "../../components/Money";
import { formatCalendarDate } from "../../lib/dates";
import { formatMoney } from "../../lib/money";
import { dayNumber, stepPath } from "../../lib/spendingImpactPlans";

type Point = { date: string; funds: number };

const WIDTH = 640;
const HEIGHT = 200;


/** "Mar", or "Jan 2027" where a year starts. */
const shortMonth = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
  month: "short", ...(date.slice(5, 7) === "01" ? { year: "numeric" } : {}), timeZone: "UTC",
});

/** The first day of each month after `from`, up to `through`. */
function monthStarts(from: string, through: string) {
  const starts: string[] = [];
  for (let [year, month] = from.split("-").map(Number) as [number, number]; ;) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
    const date = `${year}-${String(month).padStart(2, "0")}-01`;
    if (date > through) return starts;
    starts.push(date);
  }
}

/**
 * Cash with the chosen plan against cash if nothing is bought, from the
 * server's timeline. Every figure is the server's; this only places them.
 */
export function CashChart({ timeline, baseline, minimumReserve, from, through, label, payments = [] }: {
  timeline: Point[];
  /** Purchase payments, marked on the line so the owner sees when money leaves. */
  payments?: { date: string; amount: number }[];
  baseline: Point[];
  minimumReserve: number;
  from: string;
  through: string;
  label: string;
}) {
  const [day, setDay] = useState<number | null>(null);
  if (!timeline?.length) return <p className="py-4 text-sm text-ink-600">Daily balances are unavailable.</p>;
  baseline = baseline ?? [];
  const start = dayNumber(from);
  const span = Math.max(1, dayNumber(through) - start);
  const values = [...timeline, ...baseline].map((point) => point.funds).concat(0, minimumReserve);
  const padding = (Math.max(...values) - Math.min(...values)) * 0.08 || 1;
  const top = Math.max(...values) + padding;
  const bottom = Math.min(...values) - padding;
  const x = (date: string) => ((dayNumber(date) - start) / span) * WIDTH;
  const y = (funds: number) => HEIGHT - 4 - ((funds - bottom) / (top - bottom)) * (HEIGHT - 8);
  const lowest = timeline.reduce((low, point) => (point.funds < low.funds ? point : low));
  const zero = y(0);

  const offset = day ?? dayNumber(lowest.date) - start;
  const date = new Date((start + offset) * 86_400_000).toISOString().slice(0, 10);
  const selected = day === null ? lowest : timeline.findLast((point) => point.date <= date);
  const without = baseline.findLast((point) => point.date <= date);
  const valueText = [formatCalendarDate(date), selected && `${label} ${formatMoney(selected.funds)}`,
    without && `Without buying ${formatMoney(without.funds)}`].filter(Boolean).join(". ");
  const cursor = `${offset / span * 100}%`;
  const negative = lowest.funds < 0;
  const firstNegative = timeline.find((point) => point.funds < 0);
  const months = monthStarts(from, through);
  // Label at most about six months, so the axis never crowds.
  const every = Math.max(1, Math.ceil(months.length / 6));
  const fundsOn = (when: string) => timeline.findLast((point) => point.date <= when)?.funds ?? timeline[0]!.funds;

  return (
    <figure className="m-0 mt-2">
      <figcaption className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-ink-700">
        <span className="font-semibold">{day === null ? "Lowest" : "End of day"} · {formatCalendarDate(date)}</span>
        {payments.length > 0 && <span><span aria-hidden className="mr-1.5 inline-block size-2.5 rounded-full border-2 border-tone-brand bg-paper align-middle" />Purchase payment</span>}
        <span><span aria-hidden className="mr-1.5 inline-block h-0.5 w-4 bg-ink-900 align-middle" />
          {label} {selected && <Money className={selected.funds < 0 ? "font-bold text-tone-danger" : "font-bold"} value={selected.funds} />}
        </span>
        {without && <span><span aria-hidden className="mr-1.5 inline-block w-4 border-t-2 border-dashed border-ink-500 align-middle" />
          Without buying <Money className="font-semibold" value={without.funds} /></span>}
      </figcaption>
      <div className="relative mx-1 mt-2 h-40 motion-safe:animate-fade-up sm:h-44">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="block h-full w-full overflow-visible" role="img"
          aria-label={`${label}: lowest ${formatMoney(lowest.funds)} on ${formatCalendarDate(lowest.date)}.`}>
          {months.map((date) => (
            <line key={date} x1={x(date)} x2={x(date)} y1={0} y2={HEIGHT} className="stroke-paper-200" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {negative && <rect x={0} y={zero} width={WIDTH} height={HEIGHT - zero} className="fill-tint-danger" />}
          <line x1={0} x2={WIDTH} y1={zero} y2={zero} className={negative ? "stroke-tone-danger" : "stroke-ink-500"} strokeWidth={1} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
          {minimumReserve > 0 && (
            <line x1={0} x2={WIDTH} y1={y(minimumReserve)} y2={y(minimumReserve)} className="stroke-tone-accent" strokeWidth={1.5} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
          )}
          {baseline.length > 0 && <path d={stepPath(baseline, x, y, WIDTH)} fill="none" className="stroke-ink-500" strokeWidth={2} strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />}
          <path d={stepPath(timeline, x, y, WIDTH)} fill="none" className="stroke-ink-900" strokeWidth={2.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <span aria-hidden className="absolute left-0 -translate-y-1/2 bg-paper px-1 text-xs text-ink-700" style={{ top: `${zero / HEIGHT * 100}%` }}>₱0</span>
        {minimumReserve > 0 && (
          <span aria-hidden className="absolute right-0 -translate-y-1/2 bg-paper px-1 text-xs font-semibold text-tone-accent"
            style={{ top: `${y(minimumReserve) / HEIGHT * 100}%` }}>Reserve <Money value={minimumReserve} /></span>
        )}
        {payments.map(({ date }, index) => (
          <span key={`${date}:${index}`} aria-hidden className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-tone-brand bg-paper"
            style={{ left: `${x(date) / WIDTH * 100}%`, top: `${y(fundsOn(date)) / HEIGHT * 100}%` }} />
        ))}
        {firstNegative && (
          <span aria-hidden className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-tone-danger ring-2 ring-paper"
            style={{ left: `${x(firstNegative.date) / WIDTH * 100}%`, top: `${y(firstNegative.funds) / HEIGHT * 100}%` }} />
        )}
        <span aria-hidden className="absolute inset-y-0 border-l border-ink-500/60" style={{ left: cursor }} />
        {selected && <span aria-hidden className={`absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] bg-paper ${selected.funds < 0 ? "border-tone-danger" : "border-ink-900"}`}
          style={{ left: cursor, top: `${y(selected.funds) / HEIGHT * 100}%` }} />}
        <input type="range" min={0} max={span} step={1} value={offset} aria-label="Explore projected cash" aria-valuetext={valueText}
          className="absolute inset-0 m-0 h-full w-full cursor-crosshair appearance-none bg-transparent opacity-0 focus-visible:opacity-100 focus-visible:outline-offset-2 [&::-webkit-slider-thumb]:opacity-0 [&::-moz-range-thumb]:opacity-0"
          onChange={(event) => setDay(event.currentTarget.valueAsNumber)}
          onPointerMove={(event) => {
            if (event.pointerType !== "mouse" || event.buttons) return;
            const box = event.currentTarget.getBoundingClientRect();
            setDay(Math.round(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * span));
          }}
          onPointerLeave={() => setDay(null)} onBlur={() => setDay(null)} />
      </div>
      <div aria-hidden className="relative mx-1 h-4 text-xs text-ink-500">
        {months.map((date, index) => index % every === 0 && x(date) / WIDTH < 0.94 && (
          <span key={date} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${x(date) / WIDTH * 100}%` }}>
            {shortMonth(date)}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-1 text-xs text-ink-600">
        <span>Today</span>
        {firstNegative && <span className="font-semibold text-tone-danger">First shortage · {formatCalendarDate(firstNegative.date)}</span>}
        <span>{formatCalendarDate(through)}</span>
      </div>
      {minimumReserve > 0 && <span className="sr-only">Minimum reserve {formatMoney(minimumReserve)}</span>}
    </figure>
  );
}
