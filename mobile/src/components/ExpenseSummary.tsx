import { useState, type ReactNode } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { T } from "./ui";
import { cardSurface } from "../theme/card";
import { useTheme } from "../context/ThemeContext";
import { formatMoney } from "../lib/money";
import type {
  ExpenseSummaryFigures,
  SummaryPoint,
  SummaryQuestion,
  SummarySegment,
} from "../lib/expenseSummary";
import { font, radius, space, typeScale } from "../theme/tokens";
import { GrowFill } from "./GrowFill";
import { TAP_FLOOR } from "./touchTarget";
import { ChartPlotPressArea, ChartValueReadout, useChartSelection, type ChartDatum } from "./ChartInteraction";

/** Above this share of recorded funds, spending is drawn as a warning. */
export const FUNDS_SHARE_WARNING = 75;

/** The headline over the funds bar: a share up to 100%, a multiple beyond it. */
function fundsShareHeadline(share: number): string {
  if (share <= 100) return `Spent ${share.toFixed(0)}% of your available funds`;
  const times = (share / 100).toFixed(1);
  return times === "1.0" ? "Spent more than your available funds" : `Spent ${times}× your available funds`;
}

/**
 * Spending against recorded funds, as one bar with the funds as 100%. The bar
 * stops at full; past it, the headline gives the multiple and the chip says
 * "Over". How the figure is worked out is one tap away. The largest category's
 * share lives in the category donut's centre, so it is not repeated here.
 */
export function ExpenseGlance({
  summary,
  availableFunds,
  fundsLoading,
}: {
  summary: ExpenseSummaryFigures;
  availableFunds: number | null;
  fundsLoading: boolean;
}) {
  const t = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const stacked = width < 390 || fontScale > 1.2;
  const [showHow, setShowHow] = useState(false);
  const share = summary.fundsShare;
  const fundsKnown = share !== null && availableFunds !== null;
  const status = !fundsKnown ? null : share > 100 ? { label: "Over", tone: "critical" as const } : share > FUNDS_SHARE_WARNING ? { label: "High", tone: "warning" as const } : null;
  const fundsCaption = fundsKnown
    ? fundsShareHeadline(share)
    : fundsLoading
      ? "Loading funds…"
      : availableFunds === null
        ? "Funds unavailable"
        : "No balance";
  const glanceData: ChartDatum[] = [
    { key: "funds", label: "Spending as a share of recorded funds", values: [{ label: "Spending", value: summary.total }, { label: "Recorded available funds", value: availableFunds, unavailableLabel: fundsLoading ? "Loading funds" : "Funds unavailable" }, { label: "Share of funds", value: share, display: share === null ? undefined : `${share.toFixed(1)}%`, unavailableLabel: fundsCaption }], note: status ? `Spending is above ${status.tone === "critical" ? "100" : FUNDS_SHARE_WARNING}% of recorded funds` : undefined },
  ];
  const glanceSelection = useChartSelection(glanceData);
  return (
    <View style={{ ...cardSurface(t), padding: space.lg, gap: space.sm }}>
      <View style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "flex-start" : "center", gap: space.sm }}>
        <T style={{ flex: stacked ? undefined : 1, fontSize: typeScale.bodySm, fontFamily: font.sansSemibold, color: t.textPrimary }}>{fundsCaption}</T>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
          {status ? (
            <View style={{ paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: radius.full, backgroundColor: t.statusSurface[status.tone] }}>
              <T style={{ fontSize: typeScale.micro, fontFamily: font.sansSemibold, color: t.statusText[status.tone] }}>{status.label}</T>
            </View>
          ) : null}
          {fundsKnown ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={showHow ? "Hide how this is worked out" : "How this is worked out"}
              accessibilityState={{ expanded: showHow }}
              onPress={() => setShowHow((v) => !v)}
              hitSlop={8}
              style={({ pressed }) => ({ minWidth: TAP_FLOOR, minHeight: TAP_FLOOR, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
            >
              <Ionicons name={showHow ? "close-circle-outline" : "information-circle-outline"} size={18} color={t.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>
      {fundsKnown ? (
        <ChartPlotPressArea selection={glanceSelection} count={glanceData.length} chartLabel="Share of recorded funds" indexAtPoint={() => 0}>
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={`${formatMoney(summary.total, { decimals: true })} spent, ${share.toFixed(0)}% of ${formatMoney(availableFunds, { decimals: true })} recorded available funds${status ? `, ${status.label}` : ""}`}
            accessibilityValue={{ min: 0, max: 100, now: Math.min(100, Math.round(share)), text: `${share.toFixed(0)}%` }}
            style={{ height: 10, borderRadius: radius.full, backgroundColor: t.surfaceStrong, overflow: "hidden" }}
          >
            <GrowFill percent={Math.max(0, Math.min(100, share))} style={{ borderRadius: radius.full, backgroundColor: status ? t.status[status.tone] : t.brandFill }} />
          </View>
        </ChartPlotPressArea>
      ) : (
        <View style={{ height: 10, borderRadius: radius.full, backgroundColor: t.surfaceStrong }} />
      )}
      {showHow && fundsKnown ? (
        <T variant="caption" style={{ lineHeight: 18 }}>
          {`${formatMoney(summary.total)} of recorded expenses against ${formatMoney(availableFunds)} in recorded available funds. Above ${FUNDS_SHARE_WARNING}% is marked High, above 100% Over.`}
        </T>
      ) : null}
      <ChartValueReadout data={glanceData} selection={glanceSelection} chartLabel="Spending at a glance" explore={false} />
    </View>
  );
}

/** The sentence a point stands for. Tiles show the figure; screen readers hear the whole line. */
function spoken(segments: SummarySegment[]): string {
  return segments.map((segment) => segment.text).join("");
}

/**
 * Every Summary tile has the same three layers, top to bottom: what it is (a
 * small label with a quiet icon), the one figure, then a line of context.
 * The tiles used to each pick their own lead (a ring, a big tinted disc, a bare
 * arrow, a red stripe), which read as four widgets rather than one summary.
 * Colour now lives only in the figure and the icon, where it carries meaning.
 */
function SummaryTile({
  point,
  label,
  icon,
  onPress,
  children,
}: {
  point: SummaryPoint;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  onPress?: () => void;
  children: ReactNode;
}) {
  const t = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const style = {
    flexGrow: 1,
    flexBasis: width < 390 || fontScale > 1.2 ? ("100%" as const) : ("46%" as const),
    minWidth: 140,
    minHeight: 124,
    gap: space.sm,
    padding: space.lg,
    ...cardSurface(t),
  };
  const header = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
      <Ionicons name={icon} size={15} color={t.textMuted} />
      <T numberOfLines={1} style={{ flex: 1, fontSize: typeScale.caption, fontFamily: font.sansMedium, color: t.textMuted }}>{label}</T>
      {onPress ? <Ionicons name="chevron-forward" size={16} color={t.textMuted} /> : null}
    </View>
  );
  if (!onPress) {
    return (
      <View accessible accessibilityLabel={spoken(point.segments)} style={style}>
        {header}
        {children}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spoken(point.segments)}
      accessibilityHint="Opens the flagged records"
      onPress={onPress}
      style={({ pressed }) => ({ ...style, backgroundColor: pressed ? t.surfaceMuted : t.surface })}
    >
      {header}
      {children}
    </Pressable>
  );
}

/** The big figure on a tile: mono, because it is a number the eye lands on first. */
function Figure({ children, color }: { children: string; color?: string }) {
  const t = useTheme();
  return (
    <T numberOfLines={1} adjustsFontSizeToFit style={{ fontFamily: font.monoSemibold, fontSize: typeScale.subpageTitle, lineHeight: typeScale.subpageTitle + 6, color: color ?? t.textPrimary, fontVariant: ["tabular-nums"] }}>
      {children}
    </T>
  );
}

function Caption({ strong, rest }: { strong?: string; rest: string }) {
  const t = useTheme();
  return (
    <T style={{ fontSize: typeScale.caption, lineHeight: 16, color: t.textSecondary }}>
      {strong ? <T style={{ fontSize: typeScale.caption, fontFamily: font.sansSemibold, color: t.textPrimary }}>{strong} </T> : null}
      {rest}
    </T>
  );
}

/**
 * "Summary": the screen's reading, composed from the figures on it and never
 * generated, which the subtitle says outright. Each point is a tile led by a
 * shape or a figure; the full sentence it stands for is its spoken label, so
 * nothing is lost to a screen reader. Each chip only opens Ask FinSight with
 * the question typed in; nothing is sent for the owner.
 */
export function ExpenseSummaryCard({
  points,
  summary,
  flaggedCount,
  unusualCount,
  questions,
  onAsk,
  onReviewFlags,
}: {
  points: SummaryPoint[];
  summary: ExpenseSummaryFigures;
  flaggedCount: number;
  unusualCount: number;
  questions: SummaryQuestion[];
  onAsk: (question?: string) => void;
  /** Present when there is something to review; opens the flagged records list. */
  onReviewFlags?: () => void;
}) {
  const t = useTheme();
  // The top share is the donut's centre and the total change is the hero chip; only new points get a tile.
  const shown = points.filter((point) => point.kind === "increase" || point.kind === "flags");
  // Nothing beyond what the charts already show, and nothing to ask: no card.
  if (shown.length === 0 && questions.length === 0) return null;
  return (
    <View style={{ paddingVertical: space.md, borderTopWidth: 1, borderTopColor: t.border }}>
      <T variant="heading" accessibilityRole="header" style={{ color: t.textPrimary }}>Summary</T>
      <T variant="caption">From your records, not AI-written</T>

      {shown.length === 0 ? null : (
        <View style={{ marginTop: space.md, flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
          {shown.map((point) => {
            if (point.kind === "increase" && summary.biggestIncrease) {
              return (
                <SummaryTile key={point.kind} point={point} label="Biggest rise" icon="trending-up">
                  <Figure color={t.statusText.serious}>{`+${formatMoney(summary.biggestIncrease.change)}`}</Figure>
                  <Caption strong={summary.biggestIncrease.categoryName} rest="went up the most" />
                </SummaryTile>
              );
            }
            if (point.kind === "flags") {
              const reviewable = flaggedCount > 0 && Boolean(onReviewFlags);
              return (
                <SummaryTile key={point.kind} point={point} label={flaggedCount > 0 ? "Needs a check" : "Unusual"} icon="flag-outline" onPress={reviewable ? onReviewFlags : undefined}>
                  <Figure>{String(flaggedCount > 0 ? flaggedCount : unusualCount)}</Figure>
                  <Caption rest={flaggedCount > 0 ? (unusualCount > 0 ? `to review · ${unusualCount} unusual` : "to review") : "unusual for their category"} />
                </SummaryTile>
              );
            }
            return null;
          })}
        </View>
      )}

      {/*
        Follow-up questions as a short list at the foot of the card. They were a
        row of filled pills scrolling sideways, cut off at the screen edge and
        louder than the figures they ask about.
      */}
      {questions.length > 0 ? (
        <View style={{ marginTop: space.md }}>
          <T variant="caption" style={{ marginBottom: space.xs }}>Ask FinSight about this</T>
          {questions.map((q, index) => (
            <Pressable
              key={q.label}
              accessibilityRole="button"
              accessibilityLabel={`Ask FinSight: ${q.label}`}
              onPress={() => onAsk(q.question)}
              style={({ pressed }) => ({
                minHeight: TAP_FLOOR,
                flexDirection: "row",
                alignItems: "center",
                gap: space.sm,
                paddingVertical: space.sm,
                borderTopWidth: index ? 1 : 0,
                borderTopColor: t.border,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Ionicons name="chatbubble-outline" size={16} color={t.brandText} />
              <T style={{ flex: 1, fontSize: typeScale.bodySm, fontFamily: font.sansMedium, color: t.brandText }}>{q.label}</T>
              <Ionicons name="chevron-forward" size={16} color={t.textMuted} />
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}
