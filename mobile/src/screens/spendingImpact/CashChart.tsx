import { View } from "react-native";
import Svg, { Circle, Line, Path, Rect } from "react-native-svg";
import { Money, T } from "../../components/ui";
import { useTheme } from "../../context/ThemeContext";
import { formatFinancialDate } from "../../lib/financialPosition";
import { formatMoney } from "../../lib/money";
import { space } from "../../theme/tokens";

type Point = { date: string; funds: number };

const W = 320;
const H = 140;
const DAY_MS = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/** A step line: cash holds level between changes, then moves on the day. */
function stepPath(points: Point[], x: (date: string) => number, y: (funds: number) => number) {
  return points.reduce((path, point, index) => index === 0
    ? `M${x(point.date).toFixed(1)},${y(point.funds).toFixed(1)}`
    : `${path} H${x(point.date).toFixed(1)} V${y(point.funds).toFixed(1)}`, "") + ` H${W}`;
}

/** Cash with the chosen plan against cash if nothing is bought, from the server's timeline. */
export function CashChart({ timeline, baseline, minimumReserve, from, through, label }: {
  timeline: Point[];
  baseline: Point[];
  minimumReserve: number;
  from: string;
  through: string;
  label: string;
}) {
  const t = useTheme();
  // A server older than this chart sends no timeline: show nothing rather than break the page.
  if (!timeline?.length) return null;
  baseline = baseline ?? [];
  const start = dayNumber(from);
  const span = Math.max(1, dayNumber(through) - start);
  const values = [...timeline, ...baseline].map((point) => point.funds).concat(0, minimumReserve);
  const padding = (Math.max(...values) - Math.min(...values)) * 0.08 || 1;
  const top = Math.max(...values) + padding;
  const bottom = Math.min(...values) - padding;
  const x = (date: string) => ((dayNumber(date) - start) / span) * W;
  const y = (funds: number) => H - 4 - ((funds - bottom) / (top - bottom)) * (H - 8);
  const lowest = timeline.reduce((low, point) => (point.funds < low.funds ? point : low));
  const zero = y(0);

  return (
    <View style={{ gap: space.xs }}>
      <View accessible accessibilityRole="image" accessibilityLabel={`${label}: lowest ${formatMoney(lowest.funds)} on ${formatFinancialDate(lowest.date)}.`}>
        <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
          {zero < H ? <Rect x={0} y={zero} width={W} height={H - zero} fill={t.statusSurface.critical} /> : null}
          <Line x1={0} x2={W} y1={zero} y2={zero} stroke={t.statusText.critical} strokeWidth={1} strokeDasharray="2 4" />
          {minimumReserve > 0 ? (
            <Line x1={0} x2={W} y1={y(minimumReserve)} y2={y(minimumReserve)} stroke={t.statusText.warning} strokeWidth={1} strokeDasharray="6 4" />
          ) : null}
          <Path d={stepPath(baseline, x, y)} fill="none" stroke={t.ink[400]} strokeWidth={2} strokeDasharray="5 5" />
          <Path d={stepPath(timeline, x, y)} fill="none" stroke={t.brand[600]} strokeWidth={3} />
          <Circle cx={x(lowest.date)} cy={y(lowest.funds)} r={5} fill={t.surface} stroke={lowest.funds < 0 ? t.statusText.critical : t.brand[600]} strokeWidth={3} />
        </Svg>
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }} importantForAccessibility="no-hide-descendants">
        <T variant="caption">Today</T>
        <T variant="caption">{formatFinancialDate(through)}</T>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: space.xs }}>
        <T variant="caption">Lowest point:</T>
        <Money value={lowest.funds} weight="semibold" />
        <T variant="caption">on {formatFinancialDate(lowest.date)}. Dashed line: without buying.</T>
      </View>
    </View>
  );
}
