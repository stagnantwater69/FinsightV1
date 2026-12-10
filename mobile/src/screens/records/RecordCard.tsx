import { useEffect, useRef } from "react";
import { Animated, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
// Gesture handler 3 removed the legacy `Swipeable`; this is its maintained
// replacement (it runs on Reanimated). Same props for what this row uses.
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, Money, RowIcon, T } from "../../components/ui";
import { TAP_FLOOR } from "../../components/touchTarget";
import { formatMoney } from "../../lib/money";
import * as haptics from "../../lib/haptics";
import { font, radius, space, typeScale } from "../../theme/tokens";
import { useTheme } from "../../context/ThemeContext";
import { RECORD_SOURCE_LABELS, type RecordItem, type RecordSource } from "../../lib/types";
import { badges } from "./shared";
import { DURATION, nativeDriver, SETTLE } from "../../lib/motion";
import { useReducedMotion } from "../../lib/useReducedMotion";

/**
 * One glyph per way a record can have arrived.
 *
 * Keyed by the SOURCE enum, not by its label. `RECORD_SOURCE_LABELS` maps
 * `MANUAL_ENTRY` to the words "Manual Entry", and keying on the words would
 * have missed on every row and quietly fallen through to the default glyph —
 * a lookup that never throws and is never right.
 */
const SOURCE_ICONS: Record<RecordSource, keyof typeof Ionicons.glyphMap> = {
  MANUAL_ENTRY: "create-outline",
  RECEIPT_SCAN: "camera-outline",
  CSV_UPLOAD: "cloud-upload-outline",
};

/**
 * The action revealed behind a swiped row.
 *
 * Full-height and colour-filled so the gesture reads as uncovering something
 * rather than dragging the card off its own background.
 */
function SwipeAction({
  label,
  icon,
  colour,
  onColour,
  onPress,
  marginBottom,
}: {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  colour: string;
  /** The ink for the glyph and the word sitting on `colour`. */
  onColour: string;
  onPress: () => void;
  /** Matches the row it sits behind, so the revealed block is the row's height. */
  marginBottom: number;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        width: 84,
        minHeight: TAP_FLOOR,
        marginBottom,
        backgroundColor: colour,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: radius.lg,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Ionicons name={icon} size={20} color={onColour} />
      <T style={{ color: onColour, fontSize: typeScale.micro, marginTop: 2 }}>{label}</T>
    </Pressable>
  );
}

/**
 * Where a row sits in its day's group on the Records list.
 *
 * The list reads like a bank statement: one card per day, a hairline between
 * its records, only the group's outer corners rounded. `solo` is a day with a
 * single record. A row that is not in a list at all (`only`, the default) is
 * a card of its own and shows its date, as it always did.
 */
export type RecordCardPosition = "only" | "solo" | "first" | "middle" | "last";

export function RecordCard({
  r,
  categoryName,
  onPress,
  onDelete,
  onResolve,
  onViewSource,
  position = "only",
  highlight = false,
}: {
  r: RecordItem;
  categoryName: string;
  onPress?: () => void;
  onDelete?: () => void;
  onResolve?: () => void;
  onViewSource?: () => void;
  position?: RecordCardPosition;
  /** The record just saved: its card starts in the brand wash and fades to normal, so the owner sees where it went. */
  highlight?: boolean;
}) {
  const t = useTheme();
  const { ink, statusSolid, textOnFill } = t;
  const { width, fontScale } = useWindowDimensions();
  // Narrow phone or large text: the amount drops under the title so the title keeps its width.
  const stacked = width < 390 || fontScale > 1.2;
  /*
   * Swipe reveals; it never acts on its own.
   *
   * A swipe that deleted on release would be a destructive action triggered by
   * a gesture people make accidentally while scrolling a list. Revealing a
   * button that must then be tapped keeps the shortcut without the hazard —
   * and `onDelete` still asks for confirmation on top of that.
   */
  /*
   * What this card says when it is read rather than seen.
   *
   * Left to itself it is announced as its children fall out of the layout:
   * description, then the date line with its middle dots, then the amount,
   * then each badge with its glyph, then the source. Nothing is missing from
   * that — it is just in layout order rather than reading order, and it
   * speaks separators that only exist to hold a row together. So the same
   * content is composed here in the order it matters: what the record is,
   * what it cost, when and under what, then anything flagged on it, then
   * where it came from. Same facts, no glyphs, figure second instead of third.
   *
   * This is the app's second composed label, after CategoryChips, and for the
   * same reason: the useful spoken form is not the visible arrangement.
   */
  const spoken = [
    r.description,
    formatMoney(r.amount),
    `${r.date.slice(0, 10)}, ${r.type === "expense" ? `expense, ${categoryName}` : "sales"}`,
    r.duplicateStatus === "Flagged" ? "possible repeat" : null,
    r.reviewStatus === "Needs Review" ? "needs your check" : null,
    r.largeExpenseFlag ? "large expense" : null,
    RECORD_SOURCE_LABELS[r.source as RecordSource] ?? r.source,
  ]
    .filter(Boolean)
    .join(", ");

  const amount = (
    <Money
      value={r.amount}
      size={typeScale.bodyLg}
      weight="semibold"
      color={r.type === "expense" ? t.textPrimary : t.brandText}
    />
  );

  const grouped = position !== "only";
  const rowGap = space.sm;
  // Each record is its own card under the day header; `grouped` only drops the repeated date.
  const groupStyle = { marginBottom: rowGap, padding: 0, borderRadius: radius.lg };

  const card = (
    <Card style={groupStyle}>
      {highlight ? <SavedWash /> : null}
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        // A card with nothing wired to it is not a button, and saying it is
        // would promise a tap that does nothing. Both props hang off the same
        // condition as `disabled` so the three cannot disagree.
        accessibilityRole={onPress ? "button" : undefined}
        accessibilityLabel={onPress ? spoken : undefined}
        style={({ pressed }) => ({
          paddingHorizontal: space.lg,
          paddingTop: space.lg,
          paddingBottom: onViewSource ? space.xs : space.lg,
          transform: [{ scale: pressed ? 0.98 : 1 }],
        })}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
          {/* Money in points up-right, money out down-left; the arrow carries it, so the badge stays neutral. */}
          <RowIcon name={r.type === "expense" ? "arrow-down" : "arrow-up"} rotate="45deg" />

          <View style={{ flex: 1, minWidth: 0 }}>
            <T style={{ fontFamily: font.sansSemibold, color: t.textPrimary }} numberOfLines={1}>
              {r.description}
            </T>
            {stacked ? amount : null}
            {/*
              What it is, then how it got here, on one line. The source glyph
              still carries "was this scanned or typed?" at a glance — three
              sources look alike as words and quite different as icons — but it
              no longer costs the card a row of its own. Inside a day group the
              date is the group's header, so it is not repeated per row (it is
              still in the spoken label above).
            */}
            {/* One line each, so every card is the same height; the full text is in the spoken label and on the edit screen. */}
            {/* One Text, so the line truncates once at its end instead of squeezing the category out of the middle. */}
            <T variant="caption" numberOfLines={1} style={{ marginTop: 2 }}>
              {grouped ? "" : `${r.date.slice(0, 10)} · `}
              {r.type === "expense" ? `Expense · ${categoryName}` : "Sales"}
              {/* Manual entry is the usual case, so only a scanned or imported record names its source; the spoken label always does. */}
              {r.source !== "MANUAL_ENTRY" ? (
                <>
                  {" · "}
                  <Ionicons name={SOURCE_ICONS[r.source as RecordSource] ?? "ellipse-outline"} size={12} color={ink[400]} />
                  {` ${RECORD_SOURCE_LABELS[r.source as RecordSource] ?? r.source}`}
                </>
              ) : null}
            </T>
            {badges(r)}
          </View>

          {/* The figure sits centred on the right, level with the badge, so the eye runs straight down a column of amounts. */}
          {stacked ? null : amount}
          {onPress ? <Ionicons name="chevron-forward" size={16} color={t.textMuted} /> : null}
        </View>
      </Pressable>
      {onViewSource ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="View source"
          accessibilityHint={r.description}
          onPress={onViewSource}
          style={({ pressed }) => ({
            alignSelf: "flex-start",
            minHeight: TAP_FLOOR,
            justifyContent: "center",
            marginBottom: space.sm,
            paddingHorizontal: space.lg,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <T style={{ color: t.brandText, fontFamily: font.sansSemibold }}>View source</T>
        </Pressable>
      ) : null}
    </Card>
  );

  // No actions wired means no gesture layer at all — a swipe that reveals
  // nothing is worse than a row that does not swipe.
  if (!onDelete && !onResolve) return card;

  const needsResolving = r.reviewStatus === "Needs Review" || r.duplicateStatus === "Flagged";

  return (
    <ReanimatedSwipeable
      overshootRight={false}
      overshootLeft={false}
      onSwipeableWillOpen={() => haptics.tapped()}
      renderRightActions={
        onDelete
          ? () => (
              /*
                `statusSolid`, not `statusText`: this is a block of colour with
                white ink on it, which is the solid family's whole job. The
                text family lightens in Dark — the red step becomes #f89191 —
                and white on that is unreadable, so the fill has to come from
                the fixed steps that are guaranteed to carry `textOnFill`.
              */
              <SwipeAction
                label="Delete"
                icon="trash-outline"
                colour={statusSolid.critical}
                onColour={textOnFill}
                onPress={onDelete}
                marginBottom={rowGap}
              />
            )
          : undefined
      }
      renderLeftActions={
        onResolve && needsResolving
          ? () => (
              <SwipeAction
                label="Resolve"
                icon="checkmark-circle-outline"
                colour={statusSolid.good}
                onColour={textOnFill}
                onPress={onResolve}
                marginBottom={rowGap}
              />
            )
          : undefined
      }
    >
      {card}
    </ReanimatedSwipeable>
  );
}

/** Behind the card's content, over its surface; fades out once. Reduced motion skips it. */
function SavedWash() {
  const t = useTheme();
  const reduceMotion = useReducedMotion();
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduceMotion) return;
    const fade = Animated.timing(opacity, { toValue: 0, duration: DURATION.sheet, delay: DURATION.sheet, easing: SETTLE, useNativeDriver: nativeDriver() });
    fade.start();
    return () => fade.stop();
  }, [opacity, reduceMotion]);
  if (reduceMotion) return null;
  return (
    <Animated.View
      testID="saved-record-wash"
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { borderRadius: radius.lg - 1, backgroundColor: t.brandSurface, opacity }]}
    />
  );
}
