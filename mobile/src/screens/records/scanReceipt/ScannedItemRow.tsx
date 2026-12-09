import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Field, Money, T } from "../../../components/ui";
import { TAP_FLOOR } from "../../../components/touchTarget";
import { RisingSheet } from "../../../components/RisingSheet";
import { useTheme } from "../../../context/ThemeContext";
import { BAND_COPY, confidenceBand, needsAttention } from "../../../lib/confidenceBands";
import { categoryReviewNote } from "../../../lib/categorySuggestion";
import { font, radius, space, typeScale } from "../../../theme/tokens";
import { CategoryChips } from "./CategoryChips";
import type { ExpenseCategory } from "../../../lib/types";
import type { ScannedItem } from "./types";

/** One extracted receipt line: its figures, its warnings, its category and its edit controls. */
export function ScannedItemRow({
  item,
  categories,
  categoryId,
  editing,
  editingErrors,
  locked,
  saving,
  removing,
  repeatKept,
  suspect,
  pickedCategoryId,
  onStartEdit,
  onEditName,
  onEditAmount,
  onSaveEdit,
  onCancelEdit,
  onRemove,
  onKeepRepeat,
  onCategory,
}: {
  item: ScannedItem;
  categories: ExpenseCategory[];
  categoryId: number | null;
  /** The open correction for this row, if any. */
  editing: { name: string; amount: string } | null;
  editingErrors: { name?: string; amount?: string };
  /** Some row is being edited, saved or removed. */
  locked: boolean;
  saving: boolean;
  removing: boolean;
  repeatKept: boolean;
  suspect: boolean;
  /** Where FinSight started this row: a negative id is a proposed category created on save. */
  pickedCategoryId: number | null;
  onStartEdit: () => void;
  onEditName: (name: string) => void;
  onEditAmount: (amount: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onRemove: () => void;
  onKeepRepeat: () => void;
  onCategory: (id: number | null) => void;
}) {
  const t = useTheme();
  const { ink, paper, statusText, statusSurface } = t;
  const iconButton = {
    width: TAP_FLOOR,
    height: TAP_FLOOR,
    borderRadius: radius.full,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    opacity: locked ? 0.4 : 1,
  };
  return (
    <View
      /*
        A rule ABOVE each row and generous padding, rather than
        a box per item. A receipt can carry a dozen lines and
        boxing each one turns the list into a stack of cards
        inside a card; a rule separates them at a fraction of
        the visual weight.
      */
      style={{
        borderTopWidth: 1,
        borderTopColor: paper[200],
        paddingTop: space.md,
        paddingBottom: space.md,
      }}
    >
      {/* Name and quantity on the left, the amount on the right. */}
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.md }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T style={{ fontSize: typeScale.bodySm, color: ink[900], fontFamily: font.sansSemibold, lineHeight: 20 }}>
            {item.name}
          </T>
          {item.quantity != null ? <T variant="caption">Qty {item.quantity}</T> : null}
        </View>
        {/* `decimals`: whole pesos would round 123.50 to a figure not on the receipt. */}
        <Money value={item.amount} size={14} weight="semibold" decimals />
      </View>

      <Modal visible={editing !== null} transparent animationType="fade" statusBarTranslucent onRequestClose={onCancelEdit}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, backgroundColor: t.scrim, paddingHorizontal: space.lg }}>
          <RisingSheet dialog>
            <Pressable onPress={saving ? undefined : onCancelEdit} accessibilityRole="button" accessibilityLabel="Close without saving" style={StyleSheet.absoluteFill} />
            {editing ? (
              <View style={{ backgroundColor: t.surfaceRaised, borderRadius: radius.xl, padding: space.lg, gap: space.xs }}>
                <T variant="heading" accessibilityRole="header" style={{ color: t.brandHeading, marginBottom: space.sm }}>Edit item</T>
                <Field
                  label="Item name"
                  accessibilityLabel={`Edit item name for ${item.name}`}
                  value={editing.name}
                  maxLength={255}
                  error={editingErrors.name}
                  onChangeText={onEditName}
                  returnKeyType="next"
                />
                <Field
                  label="Item amount (PHP)"
                  accessibilityLabel={`Edit item amount for ${item.name}`}
                  value={editing.amount}
                  error={editingErrors.amount}
                  onChangeText={onEditAmount}
                  keyboardType="decimal-pad"
                  returnKeyType="done"
                  onSubmitEditing={onSaveEdit}
                />
                <Button title="Save item changes" variant="primary" loading={saving} onPress={onSaveEdit} />
                <Button title="Cancel item edit" variant="ghost" disabled={saving} onPress={onCancelEdit} />
              </View>
            ) : null}
          </RisingSheet>
        </KeyboardAvoidingView>
      </Modal>

      {/*
        A line that may be the overlap between two photos read
        twice. FinSight only removes a repeat on its own when
        the receipt's total proves it; anything short of that
        is the owner's call, made here on the row.
      */}
      {item.possibleRepeatOf && !repeatKept ? (
        <View style={{ marginTop: space.sm, padding: space.sm, borderRadius: radius.md, backgroundColor: statusSurface.warning, gap: space.sm }}>
          <T variant="caption" style={{ color: statusText.warning }}>
            May be counted twice. Your photos overlap, and page {item.possibleRepeatOf.pageNumber} also shows {item.possibleRepeatOf.name} for PHP {item.possibleRepeatOf.amount.toFixed(2)}.
          </T>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
            <Button
              title="Remove repeat"
              accessibilityLabel={`Remove ${item.name}, it repeats page ${item.possibleRepeatOf.pageNumber}`}
              variant="secondary"
              loading={removing}
              disabled={locked}
              onPress={onRemove}
            />
            <Button
              title="Keep both"
              accessibilityLabel={`Keep ${item.name}, it is a separate purchase`}
              variant="ghost"
              disabled={removing}
              onPress={onKeepRepeat}
            />
          </View>
        </View>
      ) : null}

      {/*
        The server names the line it is least sure of when the
        items do not add up. Pointing at one row beats asking the
        owner to re-read all nine.
      */}
      {suspect ? (
        <T variant="caption" style={{ marginTop: 2, color: statusText.warning }}>
          ⚠ Check this one first — the items don't add up to the total
        </T>
      ) : needsAttention({
          confidence: item.amountConfidence,
          visionAssisted: item.extractedByVision,
        }) && typeof item.amountConfidence === "number" ? (
        /*
          The BAND, not "FinSight was 62% sure of this amount".
          A percentage against one line invited the owner to
          grade it, and it used its own 75 cutoff — a third
          opinion about the same number. Same mapping as the
          heading now (lib/confidenceBands.ts).
        */
        <T variant="caption" style={{ marginTop: 2, color: statusText.warning }}>
          {BAND_COPY[confidenceBand({
            confidence: item.amountConfidence,
            visionAssisted: item.extractedByVision,
          })].label} — check this amount against the receipt
        </T>
      ) : null}

      {/* The category and the row's two controls share one line. */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs, marginTop: space.sm }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <CategoryChips
            categories={categories}
            value={categoryId}
            // No haptic here: the chip fires its own, and firing a
            // second would buzz twice for one tap.
            onChange={onCategory}
            label={item.name}
          />
        </View>
        <Pressable onPress={onStartEdit} disabled={locked} accessibilityRole="button" accessibilityLabel={`Edit ${item.name}`} style={iconButton}>
          <Ionicons name="create-outline" size={20} color={t.textMuted} />
        </Pressable>
        <Pressable onPress={onRemove} disabled={locked} accessibilityRole="button" accessibilityLabel={`Remove ${item.name} — this was not a purchase`} style={iconButton}>
          <Ionicons name="trash-outline" size={20} color={t.textMuted} />
        </Pressable>
      </View>
      {/*
        Why FinSight is unsure about this line's category, until
        the owner answers it by choosing one themselves.
      */}
      {categoryReviewNote(item, categoryId, pickedCategoryId) ? (
        <T variant="caption" style={{ marginTop: space.xs, color: statusText.warning }}>
          {categoryReviewNote(item, categoryId, pickedCategoryId)}
        </T>
      ) : null}

    </View>
  );
}
