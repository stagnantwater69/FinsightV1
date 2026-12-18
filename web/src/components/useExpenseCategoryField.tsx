import { useCallback, useState } from "react";
import { useExpenseCategories } from "../context/ExpenseCategoryContext";
import { COST_BEHAVIOR_OPTIONS, isExpenseCostBehavior, needsCategory, type SavedExpenseCost } from "../lib/expenseCostBehavior";
import type { RecordDetail } from "../lib/types";
import { Field, SelectInput } from "./Field";

export function useExpenseCategoryField(record: (RecordDetail & SavedExpenseCost) | null) {
  const { categories } = useExpenseCategories();
  const [categoryId, selectCategory] = useState<number | "">("");
  const [correction, setCorrection] = useState<NonNullable<SavedExpenseCost["costBehaviorSnapshot"]> | null>(null);
  const setCategoryId = useCallback((next: number | "") => {
    selectCategory(next);
    setCorrection(null);
  }, []);

  const category = record && record.categoryId === categoryId
    ? categories.find((item) => item.id === categoryId)
    : undefined;
  const current = record?.costBehaviorSnapshot ?? category?.costBehavior ?? null;
  const canEdit = !!category && !needsCategory(category.name) && isExpenseCostBehavior(current);
  const changed = canEdit && correction !== null && correction !== current;
  const costField = canEdit ? (
    <Field label="Cost type" hint="This change applies only to this expense.">
      <SelectInput
        value={correction ?? current}
        onChange={(event) => {
          const value = event.target.value;
          setCorrection(isExpenseCostBehavior(value) && value !== current ? value : null);
        }}
      >
        {COST_BEHAVIOR_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </SelectInput>
    </Field>
  ) : null;
  const costPatch = changed ? { costBehaviorSnapshot: correction } : null;
  return { categoryId, setCategoryId, costField, costPatch };
}
