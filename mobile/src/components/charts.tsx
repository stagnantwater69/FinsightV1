import { ReactNode } from "react";
import { View } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import { Money, T } from "./ui";
import { ChartPlotPressArea, ChartValueReadout, useChartSelection } from "./ChartInteraction";
import { chartIndexAtX, donutIndexAtPoint } from "../lib/chartInteraction";
import { formatFinancialDate } from "../lib/financialPosition";
import { formatMoney } from "../lib/money";
import { font, radius, space, typeScale } from "../theme/tokens";
import { useTheme } from "../context/ThemeContext";
import { GrowFill } from "./GrowFill";

/**
 * The chart kit.
 *
 * Built on react-native-svg rather than a charting library on purpose: every
 * chart here is a handful of rects and one path, and a library would bring a
 * bundle and an API surface far larger than the four shapes this app needs.
 *
 * THE RULES THESE FOLLOW, and they are not stylistic preferences:
 *
 *   - Categorical hues come from tokens.categorical in FIXED ORDER and are
 *     never cycled or reassigned. Colour follows the entity, not its rank, so
 *     filtering a category out must not repaint the survivors.
 *   - Data-ends are rounded 4px and anchored to the baseline; the zero end
 *     stays square so a bar cannot read as floating.
 *   - Adjacent fills are separated by a 2px surface-coloured gap rather than a
 *     border, so touching segments stay countable.
 *   - Grid and axes are recessive; the data is the only thing with weight.
 *   - Every series carries a visible text label. Three of the categorical hues
 *     sit below 3:1 against white, which is fine for a mark but means colour
 *     may never be the only thing telling two series apart.
 *   - Text wears ink tokens, never the series colour.
 *
 * Everything is also given an accessibilityLabel that states the numbers in
 * words, because a chart nobody can see is a chart that says nothing.
 */

/** Rounded only at the data end — the baseline end stays square. */
function barPath(x: number, y: number, w: number, h: number, r = 4, horizontal = false): string {
  const radius = Math.max(0, Math.min(r, horizontal ? w : h));
  if (horizontal) {
    return `M${x},${y} H${x + w - radius} A${radius},${radius} 0 0 1 ${x + w},${y + radius} V${y + h - radius} A${radius},${radius} 0 0 1 ${x + w - radius},${y + h} H${x} Z`;
  }
  return `M${x},${y + h} V${y + radius} A${radius},${radius} 0 0 1 ${x + radius},${y} H${x + w - radius} A${radius},${radius} 0 0 1 ${x + w},${y + radius} V${y + h} Z`;
}

/*
 * The shared shell every chart sits in: a title, an optional line of context,
 * then the marks.
 *
 * The title is declared a header so a screen reader can jump from chart to
 * chart. That matters more here than anywhere else in the app, because the
 * body of each chart is a single element carrying every number in it as one
 * long accessibilityLabel — without a header to jump to, reaching the next
 * chart means listening to the whole of the previous one.
 */
function ChartFrame({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <View>
      <T accessibilityRole="header" variant="heading" style={{ marginBottom: subtitle ? 2 : space.md }}>
        {title}
      </T>
      {subtitle ? (
        <T variant="caption" style={{ marginBottom: space.md }}>
          {subtitle}
        </T>
      ) : null}
      {children}
    </View>
  );
}

// ============================================================
// Composition by category — ranked horizontal bars
// ============================================================
// A ranked bar, not a pie. The job is "which categories take the most, and by
// how much", and length on a common baseline is the one encoding people read
// accurately. A donut would make the top two hard to order and the small ones
// unreadable.

/** Tall enough to hold an 11px semibold percentage label without it overflowing the fill. */
const BAR_HEIGHT = 20;

export function CategoryBreakdown({
  data,
  title = "Where your money went",
  subtitle,
}: {
  data: { categoryId: number; categoryName: string; total: number }[];
  title?: string;
  subtitle?: string;
}) {
  const t = useTheme();
  const { ink, paper, categoricalOnColor, categorical } = t;
  const rows = [...data].sort((a, b) => b.total - a.total).slice(0, 8);
  const max = Math.max(...rows.map((r) => r.total), 1);
  const grandTotal = data.reduce((sum, r) => sum + r.total, 0);
  const values = rows.map((row) => ({ key: String(row.categoryId), label: row.categoryName, values: [
    { label: "Spending", value: row.total },
    { label: "Share of spending", value: grandTotal > 0 ? row.total / grandTotal * 100 : 0, display: `${(grandTotal > 0 ? row.total / grandTotal * 100 : 0).toFixed(2)}%` },
  ] }));
  const selection = useChartSelection(values, `${title}:${subtitle ?? ""}`);

  if (rows.length === 0) {
    return (
      <ChartFrame title={title}>
        <T variant="caption">Once you record an expense, this shows which categories use the most.</T>
      </ChartFrame>
    );
  }

  return (
    <ChartFrame title={title} subtitle={subtitle}>
      {/*
        SUMMARY, AND WHY IT CARRIES `accessible`. A View is only surfaced to
        VoiceOver/TalkBack when it sets `accessible` — React Native maps that
        prop straight onto isAccessibilityElement, which is false otherwise.
        Six charts in this file carried their whole spoken summary on a plain
        View, so the sentence below was written, kept up to date, and read to
        nobody. Nothing inside a chart body is interactive, so collapsing it
        into one element costs no control; the summary has to say everything
        the bars do, which is why the figures are in it rather than only on
        screen.
      */}
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`Spending by category. ${rows
          .map(
            (r) =>
              `${r.categoryName}, ${formatMoney(r.total)}, ${
                grandTotal > 0 ? ((r.total / grandTotal) * 100).toFixed(0) : "0"
              } percent`,
          )
          .join(". ")}`}
      >
        {rows.map((row, i) => {
          const share = grandTotal > 0 ? (row.total / grandTotal) * 100 : 0;
          const fillPct = Math.max((row.total / max) * 100, 1.5);
          const swatch = categorical[i % categorical.length];
          const onSwatch = categoricalOnColor[i % categoricalOnColor.length];
          /*
           * Below this, the coloured fill itself is narrower than a "NN%"
           * label needs to sit inside it without spilling onto the empty
           * track behind it — three characters plus a percent sign, at the
           * label's own font size, against a bar that can be as little as a
           * sliver of the row's width. Short bars get their label just past
           * the fill's end instead, on the plain track rather than crammed
           * into colour that cannot hold it.
           */
          const fitsInsideFill = fillPct >= 16;
          return (
            <ChartPlotPressArea key={row.categoryId} chartLabel={`${title}: ${row.categoryName}`} count={rows.length} selection={selection} indexAtPoint={() => i} style={{ marginBottom: i === rows.length - 1 ? 0 : space.md, borderRadius: radius.sm, backgroundColor: selection.selectedIndex === i ? t.brandSurface : "transparent" }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
                {/*
                  The name is the label AND the relief for the contrast warning
                  on three of these hues — identity is never colour alone.
                */}
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                  <View
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      backgroundColor: swatch,
                    }}
                  />
                  <T style={{ fontSize: typeScale.label, color: ink[800], flex: 1 }} numberOfLines={1}>
                    {row.categoryName}
                  </T>
                </View>
                <Money value={row.total} size={typeScale.label} color={ink[900]} weight="regular" />
              </View>

              {/*
                Thicker than a plain track bar needs to be on its own — 8px
                cannot hold even a small numeral without it overflowing top
                and bottom. BAR_HEIGHT exists to hold the percentage this
                board used to print in a separate column, now sitting inside
                the fill itself (or just past it, on short bars).
              */}
              <View style={{ height: BAR_HEIGHT, marginTop: 4 }}>
                {/*
                  A 0-100 viewBox stretched to the available width, so bar
                  lengths are a straight percentage and the track and the fill
                  share one coordinate system.
                */}
                <Svg
                  width="100%"
                  height={BAR_HEIGHT}
                  viewBox={`0 0 100 ${BAR_HEIGHT}`}
                  preserveAspectRatio="none"
                  style={{ position: "absolute", width: "100%", height: "100%" }}
                >
                  <Rect x={0} y={0} width={100} height={BAR_HEIGHT} rx={BAR_HEIGHT / 2} fill={paper[200]} />
                  <Path d={barPath(0, 0, fillPct, BAR_HEIGHT, BAR_HEIGHT / 2, true)} fill={swatch} />
                </Svg>
                {/*
                  An RN Text overlay, not SVG <Text> inside the chart above:
                  the viewBox's x and y units scale by different factors
                  (100 units of width vs BAR_HEIGHT units of height stretched
                  to the same physical box), so any font size specified in
                  those units would render visibly warped. A plain View
                  positioned by CSS percentage sits outside that distortion.
                */}
                <View
                  style={
                    fitsInsideFill
                      ? {
                          pointerEvents: "none",
                          position: "absolute",
                          left: 0,
                          top: 0,
                          bottom: 0,
                          width: `${fillPct}%`,
                          alignItems: "center",
                          justifyContent: "center",
                        }
                      : {
                          pointerEvents: "none",
                          position: "absolute",
                          left: `${fillPct}%`,
                          top: 0,
                          bottom: 0,
                          justifyContent: "center",
                          paddingLeft: space.xs,
                        }
                  }
                >
                  <T
                    style={{
                      fontSize: typeScale.micro,
                      fontFamily: font.sansSemibold,
                      // On the fill, this MUST be the paired on-colour, not an
                      // ink token — see tokens.ts on why a single fixed choice
                      // fails half the palette. Past the fill, it is back on
                      // the plain track, so an ordinary ink tone is fine.
                      color: fitsInsideFill ? onSwatch : ink[700],
                    }}
                  >
                    {share.toFixed(0)}%
                  </T>
                </View>
              </View>
            </ChartPlotPressArea>
          );
        })}
      </View>
      <ChartValueReadout data={values} selection={selection} chartLabel={title} />
    </ChartFrame>
  );
}

// ============================================================
// Change over time — an area chart
// ============================================================
// Time is continuous, so the mark is continuous. A 2px line with a soft fill
// beneath it: the fill carries the shape at a glance, the line carries the
// precise value. Only the extremes are labelled — a number on every point is
// noise, not information.

/**
 * An axis tick: "48250" -> "48K".
 *
 * NO "PHP" PREFIX. It used to carry one on every tick, which cost four
 * characters on each of four labels in a gutter narrow enough that a
 * seven-figure business overflowed it — "PHP 1.2M" simply ran past its column
 * and collided with the plot. The currency is stated once, in the axis
 * caption, where it is read once rather than four times.
 *
 * The compaction is what keeps the width bounded regardless of the figures:
 * thousands and millions are folded, and a decimal appears only when dropping
 * it would round two different ticks to the same label.
 */
function axisTick(value: number): string {
  if (value >= 1_000_000_000_000) return `${(value / 1_000_000_000_000).toFixed(value % 1_000_000_000_000 === 0 ? 0 : 1)}T`;
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(value % 1_000_000_000 === 0 ? 0 : 1)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value % 1_000 === 0 ? 0 : 1)}K`;
  return `${Math.round(value)}`;
}

/** The gutter the ticks are drawn in. Bounded because `axisTick` is. */
const AXIS_GUTTER = 34;

/**
 * Spending across the period, as a running total.
 *
 * CUMULATIVE, NOT PER-DAY, and that is a deliberate change of meaning rather
 * than a restyle. A per-day series answers "was Tuesday busy", which on a
 * sari-sari restock pattern is mostly noise — most days are near zero and the
 * two delivery days are spikes. A running total answers the question the
 * screen is actually headed by: how fast the month is being spent, and
 * whether the pace is steepening. It also ends exactly on the figure printed
 * above it, so the chart and the headline are visibly the same fact.
 *
 * The daily figures are not lost — they are what the curve is built from, and
 * the accessibility label still reports the busiest day.
 */
export function SpendTrend({
  data,
  title = "Spending so far",
  subtitle,
  height = 150,
}: {
  data: { date: string; total: number }[];
  title?: string;
  subtitle?: string;
  height?: number;
}) {
  const t = useTheme();
  const { brand, ink, paper } = t;

  /*
   * The plot area is inset on the left for the value ticks. The SVG scales to
   * the card's width, so everything inside is expressed in this fixed
   * viewBox and the labels are drawn as real text OUTSIDE it — SVG text
   * inside a `preserveAspectRatio="none"` box would be stretched with it.
   */
  const W = 320;
  const H = height;
  const padY = 12;

  let running = 0;
  const series = data.map((d) => {
    running += d.total;
    return { date: d.date, daily: d.total, total: running };
  });
  const values = series.map((row) => ({ key: row.date, label: formatFinancialDate(row.date.slice(0, 10)), values: [
    { label: "Spending that day", value: row.daily },
    { label: "Running total", value: row.total },
  ] }));
  const selection = useChartSelection(values, `${title}:${subtitle ?? ""}`);
  if (series.length === 0) {
    return <ChartFrame title={title}><T variant="caption">A few more days of records and the trend will show here.</T></ChartFrame>;
  }

  const max = Math.max(...series.map((d) => d.total), 1);
  /*
   * Four gridlines at a rounded step, so the labels read as figures a person
   * would say ("20K", "40K") rather than as exact fractions of the maximum.
   */
  const step = niceStep(max / 3);
  const axisMax = Math.max(step * 3, max);
  const ticks = [3, 2, 1, 0].map((i) => step * i);

  const stepX = W / Math.max(series.length - 1, 1);
  const y = (v: number) => padY + (1 - v / axisMax) * (H - padY * 2);

  const points = series.map((d, i) => ({ x: series.length === 1 ? W / 2 : i * stepX, y: y(d.total), ...d }));
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const area = `${line} L${W},${H} L0,${H} Z`;

  const peak = series.reduce((a, b) => (b.daily > a.daily ? b : a));
  const last = points[points.length - 1]!;

  return (
    <ChartFrame title={title} subtitle={subtitle}>
      {/*
        SUMMARY, AND WHY IT CARRIES `accessible`. A View is only surfaced to
        VoiceOver/TalkBack when it sets `accessible` — React Native maps that
        prop straight onto isAccessibilityElement, which is false otherwise.
        Six charts in this file carried their whole spoken summary on a plain
        View, so the sentence below was written, kept up to date, and read to
        nobody. Nothing inside a chart body is interactive, so collapsing it
        into one element costs no control; the summary has to say everything
        the bars do, which is why the figures are in it rather than only on
        screen.
      */}
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`Running total over ${series.length} days, reaching ${formatMoney(
          running,
        )}. The busiest single day was ${formatMoney(peak.daily)} on ${peak.date.slice(0, 10)}.`}
      >
        <View style={{ flexDirection: "row" }}>
          {/*
            Real text, laid out beside the chart rather than inside it. The
            SVG stretches to the card width with `preserveAspectRatio="none"`,
            which would squash any text drawn in the same coordinate space.
          */}
          <View
            style={{
              width: AXIS_GUTTER,
              height: H,
              justifyContent: "space-between",
              paddingVertical: padY - 6,
              paddingRight: 6,
            }}
          >
            {ticks.map((tick) => (
              <T key={tick} variant="caption" style={{ fontSize: typeScale.axis, textAlign: "right" }} numberOfLines={1}>
                {axisTick(tick)}
              </T>
            ))}
          </View>

          <ChartPlotPressArea chartLabel={title} selection={selection} count={series.length} style={{ flex: 1 }}>
            <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
              <Defs>
                <LinearGradient id="spendFill" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor={brand[500]} stopOpacity={0.20} />
                  <Stop offset="1" stopColor={brand[500]} stopOpacity={0.02} />
                </LinearGradient>
              </Defs>

              {/*
                Dashed gridlines at the same values the ticks name. Hairline
                and recessive: they exist so a point on the curve can be read
                against a figure, not to be looked at.
              */}
              {ticks.map((tick) => (
                <Path
                  key={tick}
                  d={`M0,${y(tick).toFixed(1)} H${W}`}
                  stroke={tick === 0 ? ink[200] : ink[100]}
                  strokeWidth={1}
                  strokeDasharray={tick === 0 ? undefined : "3 4"}
                  vectorEffect="non-scaling-stroke"
                />
              ))}

              {selection.selectedIndex !== null ? <Path d={`M${points[selection.selectedIndex]!.x},0 V${H}`} stroke={t.brandText} strokeWidth={1.5} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" /> : null}
              {series.length > 1 ? <Path d={area} fill="url(#spendFill)" /> : null}
              <Path
                d={line}
                stroke={brand[600]}
                strokeWidth={2}
                fill="none"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </Svg>

            {/*
              The endpoint, drawn as a view rather than an SVG circle — the
              non-uniform scale above would render a circle as an ellipse.
              Positioned by percentage so it tracks the stretched geometry.
            */}
            <View
              style={{
                pointerEvents: "none",
                position: "absolute",
                left: `${(last.x / W) * 100}%`,
                top: last.y,
                marginLeft: -9,
                marginTop: -5,
                width: 10,
                height: 10,
                borderRadius: 5,
                backgroundColor: brand[600],
                borderWidth: 2,
                borderColor: paper.DEFAULT,
              }}
            />

            <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 6 }}>
              <T variant="caption" style={{ fontSize: typeScale.axis }}>{series[0]!.date.slice(5, 10)}</T>
              <T variant="caption" style={{ fontSize: typeScale.axis }}>
                {series[Math.floor(series.length / 2)]!.date.slice(5, 10)}
              </T>
              <T variant="caption" style={{ fontSize: typeScale.axis }}>
                {series[series.length - 1]!.date.slice(5, 10)}
              </T>
            </View>
          </ChartPlotPressArea>
        </View>
      </View>
      <ChartValueReadout data={values} selection={selection} chartLabel={title} />
    </ChartFrame>
  );
}

/**
 * Rounds a raw step up to something a person would say out loud — 1, 2 or 5
 * times a power of ten. Axis labels of "16.7K" are arithmetically correct and
 * read as noise.
 */
function niceStep(raw: number): number {
  if (raw <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalised = raw / magnitude;
  const rounded = normalised <= 1 ? 1 : normalised <= 2 ? 2 : normalised <= 5 ? 5 : 10;
  return rounded * magnitude;
}

// ============================================================
// Money in vs money out — two lines, one baseline
// ============================================================
// Same construction as SpendTrend, but two series sharing one scale rather
// than one. Sales and expenses answer the single question owners open Home
// to ask — "am I bringing in more than I'm spending" — which a single-series
// chart can't show on its own.

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-08-15" -> "Aug 15" for a daily axis tick; "2026-08" -> "Aug" for a monthly one. No Intl — Hermes' coverage of it is not guaranteed. */
function cashflowTick(date: string, granularity: "daily" | "monthly"): string {
  const month = MONTH_ABBR[Number(date.slice(5, 7)) - 1] ?? date;
  if (granularity === "monthly") return month;
  return `${month} ${Number(date.slice(8, 10))}`;
}

/** Rounds up to a "nice" ceiling — 1/2/5 times a power of ten — so the axis reads 0/5K/10K/15K/20K instead of the raw data max. */
function niceAxisMax(value: number): number {
  if (value <= 0) return 4;
  const magnitude = Math.pow(10, Math.floor(Math.log10(value)));
  const residual = value / magnitude;
  const niceResidual = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10;
  return niceResidual * magnitude;
}

/** "5000" -> "5K". Below 1000, the raw number — matches the reference axis, which carries no currency sign (that's on the legend totals instead). */
function compactAxisLabel(value: number): string {
  if (value === 0) return "0";
  if (value < 1000) return String(Math.round(value));
  const thousands = value / 1000;
  return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1)}K`;
}

/**
 * Cashflow deliberately breaks the "grid and axes are recessive" house rule
 * above: gridlines, a labelled Y axis and a tick under every point, at the
 * owner's request, rather than the single trailing-edge label the other line
 * chart (SpendTrend) uses. Kept local to this one chart rather than promoted
 * into `ChartFrame` — nothing else here asked for it.
 */
export function CashflowChart({
  data,
  granularity = "daily",
  title = "Cashflow",
  subtitle,
  action,
  height = 200,
}: {
  data: { date: string; sales: number; expenses: number }[];
  granularity?: "daily" | "monthly";
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  height?: number;
}) {
  const t = useTheme();
  const { brand, ink, status } = t;
  const values = data.map((row) => ({ key: row.date, label: `${cashflowTick(row.date, granularity)} ${row.date.slice(0, 4)}`, values: [
    { label: "Money in", value: row.sales, color: brand[600] },
    { label: "Money out", value: row.expenses, color: status.serious },
    { label: "Net", value: row.sales - row.expenses },
  ] }));
  const selection = useChartSelection(values, `${title}:${subtitle ?? ""}:${granularity}`);
  const header = (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", flex: 1, gap: 6 }}>
        <T accessibilityRole="header" style={{ fontFamily: font.displayBold, fontSize: typeScale.title, color: ink[900] }}>
          {title}
        </T>
        {subtitle ? <T style={{ fontSize: typeScale.label, color: ink[500] }}>({subtitle})</T> : null}
      </View>
      {action}
    </View>
  );

  if (data.length === 0) {
    return (
      <View>
        {header}
        <T variant="caption" style={{ marginTop: space.sm }}>
          {granularity === "monthly"
            ? "A few more months of records and your cashflow trend will show here."
            : "A few more days of records and your cashflow trend will show here."}
        </T>
      </View>
    );
  }

  const W = 320;
  const H = height;
  const padY = 10;
  const AXIS_WIDTH = 34;
  const rawMax = Math.max(...data.flatMap((d) => [d.sales, d.expenses]));
  const axisMax = niceAxisMax(rawMax);
  const gridValues = [0, axisMax / 4, axisMax / 2, (axisMax * 3) / 4, axisMax];
  const stepX = W / Math.max(data.length - 1, 1);
  const x = (index: number) => data.length === 1 ? W / 2 : index * stepX;
  const y = (v: number) => padY + (1 - v / axisMax) * (H - padY * 2);
  const path = (pick: (d: (typeof data)[number]) => number) =>
    data.map((d, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(pick(d)).toFixed(1)}`).join(" ");

  const totalSales = data.reduce((s, d) => s + d.sales, 0);
  const totalExpenses = data.reduce((s, d) => s + d.expenses, 0);

  return (
    <View>
      {header}
      {/*
        SUMMARY, AND WHY IT CARRIES `accessible`. A View is only surfaced to
        VoiceOver/TalkBack when it sets `accessible` — React Native maps that
        prop straight onto isAccessibilityElement, which is false otherwise.
        Six charts in this file carried their whole spoken summary on a plain
        View, so the sentence below was written, kept up to date, and read to
        nobody. Nothing inside a chart body is interactive, so collapsing it
        into one element costs no control; the summary has to say everything
        the bars do, which is why the figures are in it rather than only on
        screen.
      */}
      <View
        style={{ marginTop: space.md }}
        accessible
        accessibilityRole="image"
        accessibilityLabel={`Cashflow over ${data.length} ${
          granularity === "monthly" ? "months" : "days"
        }. Total money in ${formatMoney(totalSales)}, total money out ${formatMoney(totalExpenses)}.`}
      >
        <View style={{ flexDirection: "row" }}>
          <View style={{ width: AXIS_WIDTH, height: H }}>
            {gridValues.map((v) => (
              <T key={v} style={{ position: "absolute", top: y(v) - 6, right: 6, fontSize: typeScale.axis, color: ink[400] }}>
                {compactAxisLabel(v)}
              </T>
            ))}
          </View>

          <ChartPlotPressArea chartLabel={title} selection={selection} count={data.length} style={{ flex: 1 }}>
            <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
              {gridValues.map((v) => (
                <Path
                  key={v}
                  d={`M0,${y(v).toFixed(1)} H${W}`}
                  stroke={ink[100]}
                  strokeWidth={1}
                  strokeDasharray="3 4"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {selection.selectedIndex !== null ? <Path d={`M${x(selection.selectedIndex)},0 V${H}`} stroke={t.brandText} strokeWidth={1.5} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" /> : null}
              {/* Expenses drawn first so the sales line, the one an owner wants to see win, sits on top. */}
              <Path
                d={path((d) => d.expenses)}
                stroke={status.serious}
                strokeWidth={2}
                fill="none"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
              <Path
                d={path((d) => d.sales)}
                stroke={brand[600]}
                strokeWidth={2}
                fill="none"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </Svg>
            {data.length === 1 ? [
              { value: data[0]!.expenses, color: status.serious },
              { value: data[0]!.sales, color: brand[600] },
            ].map((point, index) => <View key={index} style={{ pointerEvents: "none", position: "absolute", left: "50%", top: y(point.value), marginLeft: -3, marginTop: -3, width: 6, height: 6, borderRadius: 3, backgroundColor: point.color }} />) : null}

            {/* One tick per point, angled — the reference's diagonal date row. */}
            <View style={{ height: 30, marginTop: 4 }}>
              {data.map((d, i) => (
                <View key={d.date} style={{ position: "absolute", top: 0, width: 48, ...(data.length === 1 ? { left: "50%", marginLeft: -24 } : i === 0 ? { left: space.xs } : i === data.length - 1 ? { right: space.xs } : { left: `${(x(i) / W) * 100}%`, marginLeft: -24 }) }}>
                  <T
                    numberOfLines={1}
                    style={{
                      width: 48,
                      fontSize: typeScale.axis,
                      color: ink[400],
                      textAlign: i === data.length - 1 ? "right" : "left",
                      transform: [{ rotate: "-40deg" }],
                    }}
                  >
                    {cashflowTick(d.date, granularity)}
                  </T>
                </View>
              ))}
            </View>
          </ChartPlotPressArea>
        </View>

        {/* Two series, so a legend carrying the totals is mandatory, not optional. */}
        <View style={{ flexDirection: "row", justifyContent: "center", gap: space.xl, marginTop: space.sm }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: brand[600] }} />
            <View>
              <T variant="caption">Total Money In</T>
              <Money value={totalSales} size={17} weight="semibold" color={brand[600]} />
            </View>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: status.serious }} />
            <View>
              <T variant="caption">Total Money Out</T>
              <Money value={totalExpenses} size={17} weight="semibold" color={status.serious} />
            </View>
          </View>
        </View>
      </View>
      <ChartValueReadout data={values} selection={selection} chartLabel={title} />
    </View>
  );
}

// ============================================================
// Polarity — how each category moved
// ============================================================
// Up and down are opposite meanings, so this is the one place a two-hue
// diverging encoding is right. Neutral grey sits at no-change. Direction is
// also stated in words and by an arrow, never by colour alone.

export function CategoryChange({
  data,
  title = "How each category moved",
  subtitle,
}: {
  data: { categoryName: string; percentChange: number; direction: string }[];
  title?: string;
  subtitle?: string;
}) {
  const t = useTheme();
  const { ink, statusText, status } = t;
  const rows = data.slice(0, 6);
  const values = rows.map((row) => ({ key: row.categoryName, label: row.categoryName, values: [
    { label: "Change", value: row.percentChange, display: `${row.percentChange > 0 ? "+" : ""}${row.percentChange.toFixed(2)}%` },
  ], note: row.direction }));
  const selection = useChartSelection(values, `${title}:${subtitle ?? ""}`);
  if (data.length === 0) {
    return (
      <ChartFrame title={title}>
        <T variant="caption">Once there are two periods to compare, the change shows here.</T>
      </ChartFrame>
    );
  }

  const widest = Math.max(...rows.map((r) => Math.abs(r.percentChange)), 1);

  return (
    <ChartFrame title={title} subtitle={subtitle}>
      {/*
        SUMMARY, AND WHY IT CARRIES `accessible`. A View is only surfaced to
        VoiceOver/TalkBack when it sets `accessible` — React Native maps that
        prop straight onto isAccessibilityElement, which is false otherwise.
        Six charts in this file carried their whole spoken summary on a plain
        View, so the sentence below was written, kept up to date, and read to
        nobody. Nothing inside a chart body is interactive, so collapsing it
        into one element costs no control; the summary has to say everything
        the bars do, which is why the figures are in it rather than only on
        screen.
      */}
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={rows
          .map((r) => `${r.categoryName} ${r.direction} ${Math.abs(r.percentChange).toFixed(0)} percent`)
          .join(". ")}
      >
        {rows.map((row, i) => {
          const up = row.percentChange > 0;
          const flat = Math.abs(row.percentChange) < 0.5;
          // Spending MORE is the unwelcome direction for an expense monitor,
          // so up is the warning pole and down the good one.
          const fill = flat ? ink[300] : up ? status.serious : status.good;
          const share = Math.abs(row.percentChange) / widest;

          return (
            <ChartPlotPressArea key={row.categoryName} chartLabel={`${title}: ${row.categoryName}`} selection={selection} count={rows.length} indexAtPoint={() => i} style={{ marginBottom: i === rows.length - 1 ? 0 : space.sm, borderRadius: radius.sm, backgroundColor: selection.selectedIndex === i ? t.brandSurface : "transparent" }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
                <T style={{ fontSize: typeScale.label, color: ink[800], flex: 1 }} numberOfLines={1}>
                  {row.categoryName}
                </T>
                <T
                  style={{
                    fontSize: typeScale.label,
                    color: flat ? ink[500] : up ? statusText.serious : statusText.good,
                  }}
                >
                  {flat ? "no change" : `${up ? "↑" : "↓"} ${Math.abs(row.percentChange).toFixed(0)}%`}
                </T>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", marginTop: 4 }}>
                {/* Centre line is zero; bars grow left for down, right for up. */}
                <View style={{ flex: 1, alignItems: "flex-end" }}>
                  {!up && !flat ? (
                    <GrowFill anchor="end" percent={share * 100} style={{ height: 6, borderRadius: 3, backgroundColor: fill }} />
                  ) : null}
                </View>
                <View style={{ width: 1, height: 10, backgroundColor: ink[200] }} />
                <View style={{ flex: 1 }}>
                  {up && !flat ? (
                    <GrowFill percent={share * 100} style={{ height: 6, borderRadius: 3, backgroundColor: fill }} />
                  ) : null}
                </View>
              </View>
            </ChartPlotPressArea>
          );
        })}
      </View>
      <ChartValueReadout data={values} selection={selection} chartLabel={title} />
    </ChartFrame>
  );
}

// ============================================================
// Magnitude against a target — columns with a reference line
// ============================================================

export function CoverageColumns({
  data,
  target,
  title = "Each day's sales",
  subtitle = "In PHP",
  height = 110,
}: {
  data: { date: string; amount: number }[];
  /** The line each day is trying to clear. */
  target: number;
  title?: string;
  subtitle?: string;
  height?: number;
}) {
  const t = useTheme();
  const { ink, statusText, status } = t;
  const rows = data.slice(-14);
  const values = rows.map((row) => ({ key: row.date, label: formatFinancialDate(row.date.slice(0, 10)), values: [
    { label: "Sales", value: row.amount },
    { label: "Target", value: target },
  ], note: row.amount >= target ? "Met target" : "Below target" }));
  const selection = useChartSelection(values, `${title}:${subtitle}`);
  if (data.length === 0) {
    return (
      <ChartFrame title={title}>
        <T variant="caption">Record a sale and each day's progress shows here.</T>
      </ChartFrame>
    );
  }

  const W = 320;
  const H = height;
  const max = Math.max(...rows.map((r) => r.amount), target, 1);
  const gap = 2; // the 2px surface gap that keeps adjacent columns countable
  const slot = W / rows.length;
  const barW = Math.max(slot - gap, 2);
  const met = rows.filter((r) => r.amount >= target).length;

  /*
   * Four ticks at a rounded step, so the axis reads in figures a person would
   * say. The target rarely lands on one of them, which is the point — the
   * dashed line is what locates it, and the ticks are what make the columns
   * either side of it readable as amounts rather than as relative heights.
   */
  const step = niceStep(max / 3);
  /*
    ONE SCALE for the columns, the target line and the gridlines. Rounding the
    ticks up can push the top tick above the tallest column, and scaling the
    bars to `max` while labelling to `step * 3` would put every gridline
    slightly off the value it names — a chart that is wrong in the one way a
    chart must not be.
  */
  const axisMax = Math.max(step * 3, max);
  const axisTicks = [3, 2, 1, 0].map((i) => step * i);
  const targetY = (1 - target / axisMax) * H;

  return (
    <ChartFrame title={title} subtitle={subtitle}>
      {/*
        The target named once, at the top, in the same dash the line is drawn
        in. Without it the line is a mystery until the sentence under the
        chart is reached — and that sentence is a summary, not a legend.
      */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: space.sm }}>
        <View style={{ flex: 1 }} />
        <View style={{ width: 14, height: 0, borderTopWidth: 1.5, borderStyle: "dashed", borderTopColor: statusText.warning }} />
        <T variant="caption" style={{ fontSize: typeScale.axis }}>Target: {formatMoney(target)}</T>
      </View>

      {/*
        SUMMARY, AND WHY IT CARRIES `accessible`. A View is only surfaced to
        VoiceOver/TalkBack when it sets `accessible` — React Native maps that
        prop straight onto isAccessibilityElement, which is false otherwise.
        Six charts in this file carried their whole spoken summary on a plain
        View, so the sentence below was written, kept up to date, and read to
        nobody. Nothing inside a chart body is interactive, so collapsing it
        into one element costs no control; the summary has to say everything
        the bars do, which is why the figures are in it rather than only on
        screen.
      */}
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`Daily sales against a target of ${formatMoney(target)}. ${met} of ${
          rows.length
        } days met it.`}
        style={{ flexDirection: "row" }}
      >
        <View
          style={{ width: AXIS_GUTTER, height: H, justifyContent: "space-between", paddingRight: 6 }}
        >
          {axisTicks.map((tick) => (
            <T
              key={tick}
              variant="caption"
              style={{ fontSize: typeScale.axis, textAlign: "right", marginTop: -5 }}
              numberOfLines={1}
            >
              {axisTick(tick)}
            </T>
          ))}
        </View>
        <ChartPlotPressArea chartLabel={title} selection={selection} count={rows.length} mode="bands" style={{ flex: 1 }}>
        <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
          {selection.selectedIndex !== null ? <Rect x={selection.selectedIndex * slot} y={0} width={slot} height={H} fill={t.brandSurface} /> : null}
          {/* Gridlines under the columns, hairline and recessive. */}
          {axisTicks.map((tick) => (
            <Path
              key={tick}
              d={`M0,${((1 - tick / axisMax) * H).toFixed(1)} H${W}`}
              stroke={tick === 0 ? ink[200] : ink[100]}
              strokeWidth={1}
              strokeDasharray={tick === 0 ? undefined : "3 4"}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {rows.map((row, i) => {
            const h = Math.max((row.amount / axisMax) * H, row.amount > 0 ? 2 : 0);
            return (
              <Path
                key={row.date}
                d={barPath(i * slot, H - h, barW, h, 4)}
                // Met or missed is a state, so it wears status colours — and
                // the count is written out above, so it is never colour alone.
                fill={row.amount >= target ? status.good : ink[200]}
              />
            );
          })}
          {/* The reference line sits ON TOP so it is never hidden by a column. */}
          <Path
            d={`M0,${targetY} H${W}`}
            stroke={statusText.warning}
            strokeWidth={1.5}
            strokeDasharray="4 3"
            vectorEffect="non-scaling-stroke"
          />
        </Svg>
        <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 6 }}>
          <T variant="caption" style={{ fontSize: typeScale.axis }}>{rows[0]!.date.slice(5, 10)}</T>
          <T variant="caption" style={{ fontSize: typeScale.axis, color: ink[600] }}>
            {met} of {rows.length} days met it
          </T>
          <T variant="caption" style={{ fontSize: typeScale.axis }}>{rows[rows.length - 1]!.date.slice(5, 10)}</T>
        </View>
        </ChartPlotPressArea>
      </View>
      <ChartValueReadout data={values} selection={selection} chartLabel={title} />
    </ChartFrame>
  );
}

// ============================================================
// Composition as a share of the whole — a donut
// ============================================================
// A donut answers a different question from the ranked bars above: not "which
// is biggest" but "how much of everything is this one". Both are on the
// dashboard because owners ask both.
//
// Capped at the top six with the remainder folded into a neutral "Other",
// which is the rule the categorical palette requires — a seventh slice is
// never a generated hue. Web caps at the same six with the same grey.

const DONUT_TOP_N = 6;
/** The remainder slice. Deliberately outside the categorical ramp. */
// Moved to the palette as `chartOther` — a mid-grey that holds up on both
// surfaces, kept outside the categorical set so it never reads as just
// another category.

const DONUT_RADIUS = 62;
const DONUT_STROKE = 22;

/**
 * The largest font size at which a total still fits inside the ring.
 *
 * Kept in step with the web donut, which had the same defect: a fixed size
 * chosen against short test amounts, which a real business's six- and
 * seven-figure totals then ran straight over. The figure face is monospaced,
 * so the width is predictable from the character count — roughly 0.6em each —
 * and the clear space is derived from the ring rather than hard-coded, so it
 * survives a change to either dimension. 12px comes off so the figure has
 * breathing room instead of touching the segments.
 */
function fitDonutLabel(label: string): number {
  const holeWidth = 2 * (DONUT_RADIUS - DONUT_STROKE / 2) - 12;
  return Math.max(10, Math.min(15, Math.floor(holeWidth / (label.length * 0.6))));
}

export function DonutChart({
  data,
  title = "Share of spending",
  subtitle,
}: {
  data: { categoryName: string; total: number }[];
  title?: string;
  subtitle?: string;
}) {
  const t = useTheme();
  const { ink, categorical } = t;
  const sorted = [...data].filter((d) => d.total > 0).sort((a, b) => b.total - a.total);


  const head = sorted.slice(0, DONUT_TOP_N);
  const tail = sorted.slice(DONUT_TOP_N);
  const slices = [
    ...head.map((d, i) => ({ name: d.categoryName, total: d.total, color: categorical[i] })),
    ...(tail.length > 0
      ? [{ name: `Other (${tail.length})`, total: tail.reduce((s, d) => s + d.total, 0), color: t.chartOther }]
      : []),
  ];

  const total = slices.reduce((s, d) => s + d.total, 0);
  const values = slices.map((slice) => ({ key: slice.name, label: slice.name, values: [
    { label: "Spending", value: slice.total, color: slice.color },
    { label: "Share of spending", value: total > 0 ? slice.total / total * 100 : 0, display: `${(total > 0 ? slice.total / total * 100 : 0).toFixed(2)}%` },
  ] }));
  const selection = useChartSelection(values, `${title}:${subtitle ?? ""}`);
  if (sorted.length === 0) {
    return <ChartFrame title={title}><T variant="caption">Record an expense and its share of the total shows here.</T></ChartFrame>;
  }
  const SIZE = 168;
  // From the module constants, so the ring and the label that has to fit
  // inside it can never disagree about how big the hole is.
  const RADIUS = DONUT_RADIUS;
  const STROKE = DONUT_STROKE;
  const circumference = 2 * Math.PI * RADIUS;
  const centre = SIZE / 2;
  /* The 2px surface gap that keeps touching segments countable. */
  const GAP = 2;

  let offset = 0;

  return (
    <ChartFrame title={title} subtitle={subtitle}>
      {/*
        SUMMARY, AND WHY IT CARRIES `accessible`. A View is only surfaced to
        VoiceOver/TalkBack when it sets `accessible` — React Native maps that
        prop straight onto isAccessibilityElement, which is false otherwise.
        Six charts in this file carried their whole spoken summary on a plain
        View, so the sentence below was written, kept up to date, and read to
        nobody. Nothing inside a chart body is interactive, so collapsing it
        into one element costs no control; the summary has to say everything
        the bars do, which is why the figures are in it rather than only on
        screen.
      */}
      <View
        style={{ flexDirection: "row", alignItems: "center", gap: space.lg }}
        accessible
        accessibilityRole="image"
        accessibilityLabel={`Share of spending, ${formatMoney(total)} in total. ${slices
          .map((s) => `${s.name}, ${formatMoney(s.total)}, ${((s.total / total) * 100).toFixed(0)} percent`)
          .join(". ")}`}
      >
        <ChartPlotPressArea chartLabel={title} selection={selection} count={slices.length} indexAtPoint={(point) => donutIndexAtPoint(point, slices.map((slice) => slice.total), (RADIUS - STROKE / 2) / centre, (RADIUS + STROKE / 2 + 2) / centre)} style={{ width: SIZE, height: SIZE }}>
          <Svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`}>
            {slices.map((slice, index) => {
              const length = (slice.total / total) * circumference;
              const dash = Math.max(length - GAP, 0.5);
              const circle = (
                <Circle
                  key={slice.name}
                  cx={centre}
                  cy={centre}
                  r={RADIUS}
                  stroke={slice.color}
                  strokeWidth={selection.selectedIndex === index ? STROKE + 4 : STROKE}
                  opacity={selection.selectedIndex === null || selection.selectedIndex === index ? 1 : 0.45}
                  fill="none"
                  strokeDasharray={`${dash} ${circumference - dash}`}
                  strokeDashoffset={-offset}
                  // Start at 12 o'clock rather than 3, which is where people
                  // expect a share to begin.
                  transform={`rotate(-90 ${centre} ${centre})`}
                />
              );
              offset += length;
              return circle;
            })}
          </Svg>
          {/*
            The hole is not decoration — it carries the total.

            The figure is sized to FIT that hole rather than set to a fixed
            15px, which only looked right because the amounts it was tried
            with were short. The face is monospaced, so the width a total
            needs is predictable: past about seven figures a fixed size runs
            straight over the ring.
          */}
          <View style={{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center" }}>
            <T variant="caption">Total</T>
            <Money value={total} size={fitDonutLabel(formatMoney(total))} weight="semibold" />
          </View>
        </ChartPlotPressArea>

        {/* A legend is mandatory for more than one series. */}
        <View style={{ flex: 1, gap: 6 }}>
          {slices.map((slice, index) => (
            <ChartPlotPressArea key={slice.name} chartLabel={`${title}: ${slice.name}`} selection={selection} count={slices.length} indexAtPoint={() => index} style={{ flexDirection: "row", alignItems: "center", gap: 6, borderRadius: radius.sm, backgroundColor: selection.selectedIndex === index ? t.brandSurface : "transparent" }}>
              <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: slice.color }} />
              <T style={{ flex: 1, fontSize: typeScale.caption, color: ink[700] }} numberOfLines={1}>
                {slice.name}
              </T>
              <T variant="caption" style={{ color: ink[600] }}>
                {((slice.total / total) * 100).toFixed(0)}%
              </T>
            </ChartPlotPressArea>
          ))}
        </View>
      </View>
      <ChartValueReadout data={values} selection={selection} chartLabel={title} />
    </ChartFrame>
  );
}

// ============================================================
// This period against the last — paired bars
// ============================================================
// Two bars per category on ONE scale. Never two axes: the whole point is that
// the lengths are comparable, and a second scale would make them lie.

export function CategoryComparison({
  data,
  title = "This period vs last",
  subtitle,
  previousLabel = "Last period",
  currentLabel = "This period",
}: {
  data: { categoryName: string; current: number; previous: number; percentChange: number | null }[];
  title?: string;
  subtitle?: string;
  previousLabel?: string;
  currentLabel?: string;
}) {
  const t = useTheme();
  const { brand, ink } = t;
  const rows = data.filter((r) => r.current > 0 || r.previous > 0).slice(0, 6);
  const values = rows.map((row) => ({ key: row.categoryName, label: row.categoryName, values: [
    { label: previousLabel, value: row.previous, color: ink[300] },
    { label: currentLabel, value: row.current, color: brand[600] },
    { label: "Change", value: row.percentChange, display: row.percentChange === null ? undefined : `${row.percentChange > 0 ? "+" : ""}${row.percentChange.toFixed(2)}%`, unavailableLabel: "No previous amount to compare" },
  ] }));
  const selection = useChartSelection(values, `${title}:${subtitle ?? ""}:${previousLabel}:${currentLabel}`);

  if (rows.length === 0) {
    return (
      <ChartFrame title={title}>
        <T variant="caption">Once there are two periods to compare, this fills in.</T>
      </ChartFrame>
    );
  }

  const max = Math.max(...rows.flatMap((r) => [r.current, r.previous]), 1);
  const plotHeight = 148;
  const plotTop = 8;
  const plotBottom = plotHeight - 8;
  // Keep the end points away from the plot edges so their markers and angled
  // labels remain inside the card on narrow phones.
  const x = (index: number) => (rows.length === 1 ? 50 : 4 + (index / (rows.length - 1)) * 92);
  const y = (value: number) => plotTop + (1 - value / max) * (plotBottom - plotTop);
  const seriesPath = (key: "current" | "previous") =>
    rows.map((row, index) => `${index === 0 ? "M" : "L"}${x(index)},${y(row[key])}`).join(" ");

  return (
    <ChartFrame title={title} subtitle={subtitle}>
      {/* Two series, so a legend is present rather than optional. */}
      <View style={{ flexDirection: "row", gap: space.md, marginBottom: space.md }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: ink[300] }} />
          <T variant="caption">{previousLabel}</T>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: brand[600] }} />
          <T variant="caption">{currentLabel}</T>
        </View>
      </View>

      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={rows
          .map((r) => `${r.categoryName}: ${formatMoney(r.previous)} last period, ${formatMoney(r.current)} this period`)
          .join(". ")}
      >
        <View style={{ flexDirection: "row", gap: space.sm }}>
          <View
            style={{
              width: AXIS_GUTTER,
              height: plotHeight,
              justifyContent: "space-between",
              alignItems: "flex-end",
            }}
          >
            <T variant="caption" style={{ fontFamily: font.mono }}>{axisTick(max)}</T>
            <T variant="caption" style={{ fontFamily: font.mono }}>{axisTick(max / 2)}</T>
            <T variant="caption" style={{ fontFamily: font.mono }}>0</T>
          </View>

          <ChartPlotPressArea chartLabel={title} selection={selection} count={rows.length} indexAtPoint={(point) => chartIndexAtX(point.x - point.width * 0.04, point.width * 0.92, rows.length)} style={{ flex: 1, minWidth: 0 }}>
            <Svg width="100%" height={plotHeight} viewBox={`0 0 100 ${plotHeight}`} preserveAspectRatio="none">
              {[plotTop, y(max / 2), plotBottom].map((lineY) => (
                <Path key={lineY} d={`M0,${lineY} H100`} stroke={ink[200]} strokeWidth={0.5} />
              ))}
              {selection.selectedIndex !== null ? <Path d={`M${x(selection.selectedIndex)},0 V${plotHeight}`} stroke={t.brandText} strokeWidth={1.5} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" /> : null}
              <Path
                d={seriesPath("previous")}
                fill="none"
                stroke={ink[300]}
                strokeWidth={2.5}
                strokeDasharray="5 4"
                vectorEffect="non-scaling-stroke"
              />
              <Path
                d={seriesPath("current")}
                fill="none"
                stroke={brand[600]}
                strokeWidth={2.5}
                vectorEffect="non-scaling-stroke"
              />
              {rows.map((row, index) => (
                <Rect
                  key={`previous-${row.categoryName}`}
                  x={x(index) - 0.75}
                  y={y(row.previous) - 2.5}
                  width={1.5}
                  height={5}
                  rx={0.75}
                  fill={ink[300]}
                />
              ))}
              {rows.map((row, index) => (
                <Rect
                  key={`current-${row.categoryName}`}
                  x={x(index) - 0.75}
                  y={y(row.current) - 2.5}
                  width={1.5}
                  height={5}
                  rx={0.75}
                  fill={brand[600]}
                />
              ))}
            </Svg>
          </ChartPlotPressArea>
        </View>

        <View
          style={{
            flexDirection: "row",
            marginLeft: AXIS_GUTTER + space.sm,
            marginTop: 2,
            height: 78,
          }}
        >
          {rows.map((row, index) => (
            <View key={row.categoryName} style={{ position: "absolute", top: 0, width: 82, ...(rows.length === 1 ? { left: "50%", marginLeft: -41 } : index === 0 ? { left: 0 } : index === rows.length - 1 ? { right: 0 } : { left: `${x(index)}%`, marginLeft: -41 }) }}>
              <T
                variant="caption"
                numberOfLines={1}
                style={{
                  width: 82,
                  marginTop: 27,
                  textAlign: "left",
                  color: ink[600],
                  fontSize: typeScale.caption,
                  transform: [{ rotate: "55deg" }],
                }}
              >
                {row.categoryName}
              </T>
            </View>
          ))}
        </View>
        <T variant="caption" style={{ marginTop: space.sm, color: ink[500] }}>
          PHP · categories ordered by this period's spending
        </T>
      </View>
      <ChartValueReadout data={values} selection={selection} chartLabel={title} />
    </ChartFrame>
  );
}

// ============================================================
// Sales vs target — running totals across a recovery period
// ============================================================

/**
 * Two running totals on one scale: recorded sales (solid, stops at today) and
 * the target (dashed past today, where it is drawn between known anchors
 * rather than summed from recorded days). Same construction as SpendTrend.
 */
export function CumulativeSalesChart({
  points,
  title = "Sales vs. target",
  subtitle,
  height = 160,
}: {
  points: { date: string; sales: number | null; target: number; estimated: boolean }[];
  title?: string;
  subtitle?: string;
  height?: number;
}) {
  const t = useTheme();
  const { brand, ink } = t;
  const values = points.map((point) => ({ key: point.date, label: formatFinancialDate(point.date.slice(0, 10)), values: [
    { label: "Recorded sales", value: point.sales, unavailableLabel: "Not yet recorded", color: brand[600] },
    { label: point.estimated ? "Target by then (estimated)" : "Target by then", value: point.target, color: ink[400] },
  ], note: point.estimated ? "Estimated target for days ahead." : point.sales === null ? "Sales have not been recorded for this day." : undefined }));
  const selection = useChartSelection(values, `${title}:${subtitle ?? ""}`);
  if (points.length === 0) {
    return (
      <ChartFrame title={title} subtitle={subtitle}>
        <T variant="caption">The running totals show here once this period has two days.</T>
      </ChartFrame>
    );
  }

  const W = 320;
  const H = height;
  const padY = 12;
  const max = Math.max(...points.map((p) => Math.max(p.target, p.sales ?? 0)), 1);
  const step = niceStep(max / 3);
  const axisMax = Math.max(step * 3, max);
  const ticks = [3, 2, 1, 0].map((i) => step * i);
  const stepX = W / Math.max(points.length - 1, 1);
  const x = (index: number) => points.length === 1 ? W / 2 : index * stepX;
  const y = (v: number) => padY + (1 - v / axisMax) * (H - padY * 2);
  const path = (list: { x: number; v: number }[]) =>
    list.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");

  const known = points.map((p, i) => ({ ...p, x: x(i) })).filter((p) => !p.estimated);
  const firstEstimate = points.findIndex((p) => p.estimated);
  // The estimate starts from the last known point so the two target segments join.
  const estimated = firstEstimate === -1
    ? []
    : points.map((p, i) => ({ ...p, x: x(i) })).slice(Math.max(0, firstEstimate - 1));
  const sales = points.map((p, i) => ({ x: x(i), v: p.sales })).filter((p): p is { x: number; v: number } => p.v !== null);

  const lastSales = [...points].reverse().find((p) => p.sales !== null);
  const final = points[points.length - 1]!;
  const spoken = lastSales
    ? `Recorded sales reach ${formatMoney(lastSales.sales!)} by ${lastSales.date}, against ${formatMoney(lastSales.target)} of target by then. The period target is ${formatMoney(final.target)}.`
    : `No sales recorded yet. The period target is ${formatMoney(final.target)}.`;

  return (
    <ChartFrame title={title} subtitle={subtitle}>
      <View accessible accessibilityRole="image" accessibilityLabel={spoken}>
        <View style={{ flexDirection: "row" }}>
          <View style={{ width: AXIS_GUTTER, height: H, justifyContent: "space-between", paddingVertical: padY - 6, paddingRight: 6 }}>
            {ticks.map((tick) => (
              <T key={tick} variant="caption" style={{ fontSize: typeScale.axis, textAlign: "right" }} numberOfLines={1}>
                {axisTick(tick)}
              </T>
            ))}
          </View>
          <ChartPlotPressArea chartLabel={title} selection={selection} count={points.length} style={{ flex: 1 }}>
            <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
              {ticks.map((tick) => (
                <Path
                  key={tick}
                  d={`M0,${y(tick).toFixed(1)} H${W}`}
                  stroke={tick === 0 ? ink[200] : ink[100]}
                  strokeWidth={1}
                  strokeDasharray={tick === 0 ? undefined : "3 4"}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {selection.selectedIndex !== null ? <Path d={`M${x(selection.selectedIndex)},0 V${H}`} stroke={t.brandText} strokeWidth={1.5} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" /> : null}
              {known.length > 1 ? (
                <Path d={path(known.map((p) => ({ x: p.x, v: p.target })))} stroke={ink[400]} strokeWidth={2} fill="none" vectorEffect="non-scaling-stroke" />
              ) : null}
              {estimated.length > 1 ? (
                <Path
                  d={path(estimated.map((p) => ({ x: p.x, v: p.target })))}
                  stroke={ink[400]}
                  strokeWidth={2}
                  strokeDasharray="5 5"
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
              {sales.length > 1 ? (
                <Path
                  d={path(sales)}
                  stroke={brand[600]}
                  strokeWidth={2.5}
                  fill="none"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
            </Svg>
            {points.length === 1 ? [
              { value: points[0]!.target, color: ink[400] },
              ...(points[0]!.sales !== null ? [{ value: points[0]!.sales, color: brand[600] }] : []),
            ].map((point, index) => <View key={index} style={{ pointerEvents: "none", position: "absolute", left: "50%", top: y(point.value), marginLeft: -3, marginTop: -3, width: 6, height: 6, borderRadius: 3, backgroundColor: point.color }} />) : null}
            <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 6 }}>
              <T variant="caption" style={{ fontSize: typeScale.axis }}>{points[0]!.date.slice(5, 10)}</T>
              <T variant="caption" style={{ fontSize: typeScale.axis }}>{final.date.slice(5, 10)}</T>
            </View>
          </ChartPlotPressArea>
        </View>
        {/* Every series carries a text label; colour is never the only cue. */}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.md, marginTop: space.sm }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ width: 14, height: 3, borderRadius: 2, backgroundColor: brand[600] }} />
            <T variant="caption">Recorded sales</T>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ width: 14, height: 2, backgroundColor: ink[400] }} />
            <T variant="caption">Target{firstEstimate === -1 ? "" : " (dashed: still ahead)"}</T>
          </View>
        </View>
      </View>
      <ChartValueReadout data={values} selection={selection} chartLabel={title} explore={false} />
    </ChartFrame>
  );
}
