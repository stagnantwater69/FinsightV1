import { memo } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { RowIcon, T } from "../../../components/ui";
import { listCard } from "../../../theme/card";
import { font, radius, space, typeScale } from "../../../theme/tokens";
import { useTheme } from "../../../context/ThemeContext";
import { CORRECTABLE_FIELDS, type AnalysedRow, type ImportRowCategory, type RowCorrection } from "../../../lib/csvImport";
import { formatMoney } from "../../../lib/money";
import { parseSignedAmount } from "../../../lib/recordTypeDetection";
import { TAP_FLOOR } from "../../../components/touchTarget";

interface Props {
  row: AnalysedRow;
  categoryDecision?: ImportRowCategory;
  corrected: RowCorrection;
  selecting: boolean;
  selected: boolean;
  disabled: boolean;
  duplicate: boolean;
  duplicateStale: boolean;
  signedAmounts: boolean;
  /** Opens the row's editor page, the way a record card opens Edit record. */
  onEdit: (rowNumber: number) => void;
  onSelect: (rowNumber: number) => void;
  onRestore: (rowNumber: number) => void;
  onSetNotDuplicate: (rowNumber: number, notDuplicate: boolean) => void;
}

export const ReviewRowCard = memo(function ReviewRowCard({
  row, categoryDecision, corrected, selecting, selected, disabled, duplicate, duplicateStale, signedAmounts,
  onEdit, onSelect, onRestore, onSetNotDuplicate,
}: Props) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();
  const stackedSummary = fontScale > 1.2;
  const amount = parseSignedAmount(row.values.amount);
  // An unreadable amount is named, not printed where a figure goes; the warning line keeps the raw text.
  const money = amount === null ? row.values.amount ? "Invalid amount" : "No amount" : formatMoney(signedAmounts ? Math.abs(amount) : amount, { decimals: true });
  const excluded = row.excluded;
  const notDuplicate = corrected.notDuplicate === true;
  // The owner's answer wins over the last check's flag while the recheck runs.
  const flaggedDuplicate = duplicate && !notDuplicate;
  const rawInvalid = amount === null && row.values.amount ? row.values.amount : null;
  // Another problem may lead the row; the raw amount text must still be visible somewhere.
  const invalidUnshown = rawInvalid !== null && !excluded && !row.problem?.reason.includes(rawInvalid);
  const edited = CORRECTABLE_FIELDS.some((field) => corrected[field] !== undefined);
  const category = corrected.category || categoryDecision?.name || row.values.category;
  const categoryEdited = corrected.category !== undefined;
  const categoryStatus = categoryEdited ? "Edited category" : !categoryDecision ? "" : categoryDecision.source === "none" ? "No category" : categoryDecision.source === "rule" ? "Category from your rule" : categoryDecision.isNew ? "New category" : categoryDecision.source === "history" || categoryDecision.source === "suggested" ? categoryDecision.confidence === "low" ? "Suggested category, check" : "Suggested category" : "Category from file";
  const sourceLabel = row.values.description || "No description";
  const label = selecting
    ? `Select row ${row.rowNumber}, ${sourceLabel}`
    : excluded
      ? `Restore row ${row.rowNumber}`
      : `Row ${row.rowNumber}, ${sourceLabel}. Edit this row`;
  const rowDetails = `${row.values.date || "No date"}, ${rawInvalid !== null ? `Invalid amount "${rawInvalid}"` : money}, ${row.rowType === "sales" ? "Sale" : row.rowType === "expense" ? "Expense" : "Unknown type"}${row.rowType !== "sales" && category ? `, Category: ${category}` : ""}${row.rowType !== "sales" && categoryStatus ? `, ${categoryStatus}${duplicateStale ? ", awaiting check" : ""}` : ""}${row.excluded ? ", excluded from this import" : row.problem ? `, ${row.problem.reason}` : ""}${flaggedDuplicate && !excluded ? duplicateStale ? ", previously flagged, check again" : ", possible duplicate" : ""}`;
  return (
    // The same card as a record, a review flag or a repeating payment; a brand edge marks a picked one.
    <View testID={`csv-row-${row.rowNumber}`} style={{
      ...listCard(t),
      ...(selected ? { backgroundColor: t.brand[50], borderColor: t.brandFill } : null),
    }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
      <Pressable
        disabled={disabled || selecting && excluded}
        onPress={() => selecting ? onSelect(row.rowNumber) : excluded ? onRestore(row.rowNumber) : onEdit(row.rowNumber)}
        accessibilityRole={selecting ? "checkbox" : "button"}
        accessibilityLabel={`${label}. ${rowDetails}`}
        accessibilityState={selecting ? { checked: selected, disabled: disabled || excluded } : { disabled }}
        style={({ pressed }) => ({ flex: 1, minHeight: TAP_FLOOR, flexDirection: "row", alignItems: "center", gap: space.md, transform: [{ scale: pressed ? 0.98 : 1 }] })}
      >
        {selecting ? (
          <Ionicons name={selected ? "checkbox" : "square-outline"} size={22} color={selected ? t.brandText : t.textMuted} accessible={false} />
        ) : row.rowType === "sales" || row.rowType === "expense" ? (
          // Money in up-right, money out down-left, as on a record card.
          <RowIcon name={row.rowType === "expense" ? "arrow-down" : "arrow-up"} rotate="45deg" />
        ) : null}
        <View style={{ flex: 1, minWidth: 0, gap: space.xs, opacity: excluded && !selecting ? 0.6 : 1 }}>
          <View style={{ flexDirection: stackedSummary ? "column" : "row", flexWrap: "wrap", alignItems: stackedSummary ? "flex-start" : "baseline", gap: space.sm }}>
            <T style={{ flex: stackedSummary ? undefined : 1, minWidth: 0, color: t.textPrimary, fontFamily: font.sansSemibold, fontSize: typeScale.bodySm }} numberOfLines={2}>
              {sourceLabel}
            </T>
            <T style={{ color: amount === null ? t.statusText.warning : row.rowType === "sales" ? t.brandText : t.textPrimary, fontFamily: amount === null ? font.sansSemibold : font.monoSemibold, fontSize: typeScale.bodySm }}>{money}</T>
          </View>
          <T variant="caption">
            {row.values.date || "No date"} · {row.rowType === "sales" ? "Sale" : row.rowType === "expense" ? "Expense" : "Unknown type"} · Row {row.rowNumber}
            {row.rowType !== "sales" && category ? ` · ${category}` : ""}
          </T>
          {row.rowType !== "sales" && categoryDecision && !categoryEdited && (rowCategoryNote(categoryDecision) || duplicateStale) ? <T variant="caption">
            {[rowCategoryNote(categoryDecision), duplicateStale ? "Awaiting check" : ""].filter(Boolean).join(" · ")}
          </T> : null}
          {excluded || row.problem || edited || flaggedDuplicate || notDuplicate || invalidUnshown ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs, marginTop: 2 }}>
            {excluded ? <StatusTag icon="arrow-undo-outline" tone="muted" text="Excluded from this import · Tap to restore" />
              : row.problem ? <StatusTag icon="alert-circle" tone="warning" text={row.problem.reason} />
              : edited ? <StatusTag icon="create-outline" tone="brand" text={`Edited · ${duplicateStale ? "Awaiting check" : "Checked"}`} /> : null}
            {invalidUnshown ? <StatusTag icon="alert-circle" tone="warning" text={`Invalid amount: "${rawInvalid}"`} /> : null}
            {flaggedDuplicate && !excluded ? <StatusTag icon="copy-outline" tone="warning" text={duplicateStale ? "Previously flagged · Check again" : "Possible duplicate · Flagged if imported"} /> : null}
            {notDuplicate && !excluded ? <StatusTag icon="checkmark-circle-outline" tone="brand" text="Not a duplicate" /> : null}
          </View> : null}
        </View>
        {/* Same arrow as a record card: tapping opens the row's own page. */}
        {!selecting ? <Ionicons name={excluded ? "arrow-undo-outline" : "chevron-forward"} size={16} color={t.textMuted} accessible={false} /> : null}
      </Pressable>
      {!selecting && !excluded && (flaggedDuplicate && !duplicateStale || notDuplicate) ? (
        <Pressable
          disabled={disabled}
          onPress={() => onSetNotDuplicate(row.rowNumber, !notDuplicate)}
          accessibilityRole="button"
          accessibilityLabel={`Not a duplicate, row ${row.rowNumber}`}
          accessibilityState={{ selected: notDuplicate, disabled }}
          hitSlop={4}
          style={{ minWidth: TAP_FLOOR, minHeight: TAP_FLOOR, alignItems: "center", justifyContent: "center" }}
        >
          <Ionicons name={notDuplicate ? "checkmark-circle" : "checkmark-circle-outline"} size={22} color={notDuplicate ? t.brandText : t.textMuted} accessible={false} />
        </Pressable>
      ) : null}
      </View>
    </View>
  );
});

/** The category note worth a line on the card; "New category" and "from file" are summarised once above the list. */
function rowCategoryNote(decision: ImportRowCategory): string {
  if (decision.source === "none") return "No category";
  if (decision.source === "rule") return "Category from your rule";
  if (decision.isNew) return "";
  if (decision.source === "history" || decision.source === "suggested") return decision.confidence === "low" ? "Suggested category · Check" : "Suggested category";
  return "";
}

/** A compact status line: icon + words, so the tone is never the only signal. Warnings sit unboxed, as a line of text. */
function StatusTag({ icon, tone, text }: { icon: keyof typeof Ionicons.glyphMap; tone: "warning" | "brand" | "muted"; text: string }) {
  const t = useTheme();
  const color = tone === "warning" ? t.statusText.warning : tone === "brand" ? t.brandText : t.textSecondary;
  const surface = tone === "warning" ? "transparent" : tone === "brand" ? t.brandSurface : t.surfaceMuted;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 4, maxWidth: "100%", borderRadius: radius.sm, backgroundColor: surface, paddingHorizontal: tone === "warning" ? 0 : space.sm, paddingVertical: 2 }}>
      <Ionicons name={icon} size={13} color={color} style={{ marginTop: 2 }} accessible={false} />
      <T variant="caption" style={{ flexShrink: 1, color }}>{text}</T>
    </View>
  );
}
