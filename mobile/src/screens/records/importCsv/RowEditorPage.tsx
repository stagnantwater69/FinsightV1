import { useEffect, useRef } from "react";
import { Modal, useWindowDimensions, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Callout, Field, T } from "../../../components/ui";
import { ContentScrollView, CONTENT_WIDTH } from "../../../components/ContentScrollView";
import { ResultDetails } from "../../../components/ResultDetails";
import { SubpageHeader } from "../../../components/SubpageKit";
import { space } from "../../../theme/tokens";
import { useTheme } from "../../../context/ThemeContext";
import { useReducedMotion } from "../../../lib/useReducedMotion";
import type { AnalysedRow, CorrectableField, ImportRowCategory, RowCorrection, RowProblem } from "../../../lib/csvImport";
import { FIELD_LIMITS } from "../../../lib/fieldLimits";
import { CsvKeyboardFrame } from "./CsvKeyboardFrame";
import { FIELD_LABELS } from "./constants";

interface Props {
  /** The row being edited; null keeps the page closed. */
  row: AnalysedRow | null;
  categoryDecision?: ImportRowCategory;
  corrected: RowCorrection;
  draft: RowCorrection;
  draftError: RowProblem | null;
  signedAmounts: boolean;
  sourceRow?: Record<string, string>;
  onDraftChange: (field: CorrectableField, value: string) => void;
  onCancel: () => void;
  onSave: () => void;
}

/**
 * One CSV row's editor as its own page, opened from the row card the way a
 * record card opens Edit record. The import screen keeps the draft, so Back
 * and Cancel behave exactly as Cancel did when the editor sat in the list.
 */
export function RowEditorPage({
  row, categoryDecision, corrected, draft, draftError, signedAmounts, sourceRow,
  onDraftChange, onCancel, onSave,
}: Props) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const { width, fontScale } = useWindowDimensions();
  const stackedFields = width < 360 || fontScale > 1.2;
  const inputs = useRef<Partial<Record<CorrectableField, TextInputInstance | null>>>({});
  useEffect(() => {
    if (draftError) inputs.current[draftError.field as CorrectableField]?.focus();
  }, [draftError]);
  if (!row) return null;

  const fields: CorrectableField[] = row.rowType === "sales"
    ? ["date", "description", "amount"]
    : ["date", "description", "amount", "category", "vendor"];
  const category = corrected.category || categoryDecision?.name || row.values.category;
  const value = (field: CorrectableField) => draft[field] ?? (field === "category" ? category : row.values[field]);
  const renderField = (field: CorrectableField) => (
    <Field
      key={field}
      ref={(node) => { inputs.current[field] = node; }}
      label={FIELD_LABELS[field]}
      value={value(field)}
      onChangeText={(next: string) => onDraftChange(field, next)}
      keyboardType={field === "amount" && !signedAmounts ? "decimal-pad" : "default"}
      autoCapitalize={field === "date" ? "none" : "sentences"}
      accessibilityHint={field === "date" ? "You can use year-month-day, for example 2026-09-01." : undefined}
      error={draftError?.field === field ? draftError.reason : undefined}
      maxLength={field === "description" ? FIELD_LIMITS.recordDescription : field === "category" ? FIELD_LIMITS.categoryName : field === "vendor" ? FIELD_LIMITS.vendor : field === "amount" ? 50 : 100}
    />
  );

  return (
    <Modal visible animationType={reduceMotion ? "none" : "slide"} statusBarTranslucent onRequestClose={onCancel}>
      <View style={{ flex: 1, backgroundColor: t.surfaceSunken }}>
        <SubpageHeader title={`Edit row ${row.rowNumber}`} onBack={onCancel} />
        <CsvKeyboardFrame>
          <ContentScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space.lg, paddingBottom: space.xl }}>
            {signedAmounts ? <Callout tone="info">Minus sign = expense. No sign = sale.</Callout> : null}
            <View style={{ flexDirection: stackedFields ? "column" : "row", gap: stackedFields ? 0 : space.sm }}>
              <View style={{ flex: stackedFields ? undefined : 1, minWidth: 0 }}>{renderField("date")}</View>
              <View style={{ flex: stackedFields ? undefined : 1, minWidth: 0 }}>{renderField("amount")}</View>
            </View>
            <T variant="caption" style={{ marginBottom: space.md }}>Date format: 2026-09-01</T>
            {fields.filter((field) => field !== "date" && field !== "amount").map(renderField)}
            {row.problem?.field === "recordType" ? <Callout tone="warn">This row isn't marked as a sale or an expense. Fix it in your file, or exclude this row from the import.</Callout> : null}
            {sourceRow ? (
              <ResultDetails label={`source columns for row ${row.rowNumber}`}>
                {Object.entries(sourceRow).map(([key, cell]) => <T key={key} variant="caption" selectable>{key}: {cell || "(empty)"}</T>)}
                <T variant="caption">Unmapped columns are shown for reference and are not imported.</T>
              </ResultDetails>
            ) : null}
          </ContentScrollView>
          <View style={{ width: "100%", maxWidth: CONTENT_WIDTH, alignSelf: "center", flexDirection: "row", gap: space.sm, borderTopWidth: 1, borderTopColor: t.border, backgroundColor: t.surface, padding: space.md, paddingBottom: insets.bottom + space.md }}>
            <Button title="Cancel" variant="secondary" onPress={onCancel} style={{ flex: 1 }} />
            <Button title="Save changes" variant="brand" onPress={onSave} style={{ flex: 1 }} />
          </View>
        </CsvKeyboardFrame>
      </View>
    </Modal>
  );
}
