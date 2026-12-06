import { useEffect, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { AlertBadge, Button, CategorySelect, ErrorNote, FieldError, T } from "../../components/ui";
import { saveFailureMessage } from "../../lib/connectionState";
import { FIELD_LIMITS } from "../../lib/fieldLimits";
import { useBusinessProfiles } from "../../context/BusinessProfileContext";
import { useImportOperation } from "../../lib/useImportOperation";
import { font, radius, space, typeScale } from "../../theme/tokens";
import { TAP_FLOOR } from "../../components/touchTarget";
import { SkeletonBox } from "../../components/Skeleton";
import { useTheme } from "../../context/ThemeContext";
import type { ExpenseCategory, RecordItem } from "../../lib/types";

/**
 * Pieces shared across more than one records screen — the list, Edit and
 * Flagged all render the same status badges, and Add/Edit/Scan all offer the
 * same category picker. Kept in one place so the three do not drift into
 * three slightly different versions of the same control.
 */

/*
 * Re-exported, not reimplemented. This used to be
 * `new Date().toISOString().slice(0, 10)`, which is the UTC day: an owner in
 * Manila adding an expense at 02:30 got yesterday's date, permanently, on
 * every record they filed before 08:00. `lib/localDate` is the local-calendar
 * version DateField has always used. The re-export keeps Add/Scan importing
 * `todayISO` from here exactly as before.
 */
export { todayISO } from "../../lib/localDate";

/** A past CSV import, used only to name a group of duplicates. */
export interface ImportBatchSummary {
  id: number;
  title: string;
  uploadDate: string;
  status: string;
}

/** Status badges, shared by the list, Edit and the review queue. Same words as web Records: "Check" and "Repeat?". */
export function badges(r: RecordItem) {
  // Nothing flagged, nothing rendered: an empty row still carried its top
  // margin and padded every unflagged card.
  if (r.duplicateStatus !== "Flagged" && r.reviewStatus !== "Needs Review" && !r.largeExpenseFlag) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: space.sm }}>
      {r.duplicateStatus === "Flagged" ? <AlertBadge kind="duplicate" label="Repeat?" /> : null}
      {r.reviewStatus === "Needs Review" ? <AlertBadge kind="needs-review" label="Check" /> : null}
      {r.largeExpenseFlag ? <AlertBadge kind="large-expense" /> : null}
    </View>
  );
}

export function CategoryPicker({
  categories,
  value,
  onChange,
  onCreated,
  disabled = false,
  error: fieldError = null,
}: {
  categories: ExpenseCategory[];
  value: number | null;
  onChange: (id: number) => void;
  onCreated: () => void;
  disabled?: boolean;
  /** The form's validation message for this field, shown under the dropdown. */
  error?: string | null;
}) {
  const t = useTheme();
  const { brand, ink } = t;
  // The business is read from context rather than passed in: the write itself
  // moved to createCategory, which is already scoped to the selected business,
  // so a prop naming it here would be a second source for the same fact.
  const { createCategory, selected, categoriesLoading, categoriesError, refreshCategories } = useBusinessProfiles();
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const operation = useImportOperation(selected?.id);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const [error, setError] = useState<string | null>(null);
  /** Raw TextInput, so the focus border `Field` gives every other input is
   *  wired here by hand rather than inherited. */
  const [nameFocused, setNameFocused] = useState(false);
  useEffect(() => { setNewName(""); setBusy(false); setError(null); }, [selected?.id]);

  async function create() {
    if (disabledRef.current || !newName.trim()) return;
    const task = operation.begin();
    if (!task) return;
    setBusy(true);
    setError(null);
    try {
      const c = await createCategory({ name: newName.trim() });
      if (!operation.current(task)) return;
      setNewName("");
      onCreated();
      if (!disabledRef.current) onChange(c.id);
    } catch (err) {
      if (operation.current(task)) setError(saveFailureMessage(err, "Create category"));
    } finally {
      if (operation.current(task)) setBusy(false);
      operation.finish(task);
    }
  }

  return (
    <View style={{ marginBottom: space.md }}>
      <T variant="label" style={{ marginBottom: 4, color: ink[700] }}>Category</T>
      {categories.length > 0 ? (
        /*
          A dropdown rather than a row of chips, matching the per-item control
          on an itemised receipt. Two ways of choosing the same thing on one
          screen is the kind of difference that reads as a bug.
        */
        <View style={{ marginBottom: space.sm }}>
          <CategorySelect options={categories} value={value} onChange={(id) => { if (!disabledRef.current) onChange(id); }} disabled={disabled} />
        </View>
      ) : categoriesLoading ? (
        <View accessible accessibilityLabel="Loading categories" accessibilityState={{ busy: true }} style={{ marginBottom: space.sm }}>
          <SkeletonBox height={TAP_FLOOR} />
        </View>
      ) : categoriesError ? (
        <View style={{ marginBottom: space.sm }}>
          <ErrorNote>{categoriesError}</ErrorNote>
          <Button title="Retry categories" variant="secondary" onPress={() => { refreshCategories().catch(() => undefined); }} disabled={disabled} />
        </View>
      ) : (
        // Create-on-the-fly when the list is empty, same as web — a brand-new
        // business would otherwise hit a dead end on its very first expense.
        <T variant="caption" style={{ marginBottom: space.sm }}>
          No categories yet. Add your first one below (e.g. Inventory, Utilities, Rent).
        </T>
      )}
      {fieldError ? <View style={{ marginBottom: space.sm }}><FieldError>{fieldError}</FieldError></View> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
        <TextInput
          editable={!disabled}
          accessibilityState={{ disabled }}
          value={newName}
          accessibilityLabel="New category name"
          maxLength={FIELD_LIMITS.categoryName}
          onChangeText={(value) => { if (!disabledRef.current) setNewName(value); }}
          placeholder="New category name"
          placeholderTextColor={ink[400]}
          // Deliberately NOT part of the surrounding form's next-field chain.
          // This box belongs to a side errand — naming a category — and its
          // return key does what the "Add" button beside it does. Handing the
          // keyboard on to Description instead would abandon a half-typed
          // category name. The guard mirrors the button's own
          // `loading` / `disabled` so return cannot post a second time.
          returnKeyType="done"
          onSubmitEditing={() => {
            if (!busy && newName.trim()) create();
          }}
          onFocus={() => setNameFocused(true)}
          onBlur={() => setNameFocused(false)}
          style={{
            flexGrow: 1,
            flexShrink: 1,
            flexBasis: 160,
            minWidth: 0,
            minHeight: TAP_FLOOR,
            borderWidth: 1,
            borderColor: nameFocused ? brand[600] : ink[200],
            borderRadius: radius.md,
            paddingHorizontal: space.md,
            fontFamily: font.sans,
            fontSize: typeScale.body,
            color: ink[900],
          }}
        />
        <Button title="Add" variant="secondary" onPress={create} loading={busy} disabled={disabled || !newName.trim()} style={{ maxWidth: "100%" }} />
      </View>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
    </View>
  );
}
