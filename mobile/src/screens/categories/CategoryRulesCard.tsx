import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Button, Card, CategorySelect, ErrorNote, Field, SelectChip, T } from "../../components/ui";
import { deleteCategoryRule, listCategoryRules, saveCategoryRules } from "../../lib/categoryRules";
import { errorMessage } from "../../lib/api";
import { useTheme } from "../../context/ThemeContext";
import { font, space, typeScale } from "../../theme/tokens";
import type { CategoryRule, ExpenseCategory } from "../../lib/types";

const KIND_LABEL: Record<CategoryRule["kind"], string> = { item: "Item", vendor: "Shop" };

/**
 * The owner's filing rules, as on web's Categories page: "always file this
 * item, or everything from this shop, under that category". Receipts, imports
 * and the Suggest button apply them before any guess.
 */
export function CategoryRulesCard({ businessProfileId, categories }: { businessProfileId: number; categories: ExpenseCategory[] }) {
  const t = useTheme();
  const [rules, setRules] = useState<CategoryRule[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [kind, setKind] = useState<CategoryRule["kind"]>("item");
  const [text, setText] = useState("");
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setRules(null);
    setLoadError(null);
    listCategoryRules(businessProfileId, controller.signal)
      .then(setRules)
      .catch((err) => { if (!controller.signal.aborted) setLoadError(errorMessage(err)); });
    return () => controller.abort();
  }, [businessProfileId, reload]);

  async function add() {
    if (!text.trim() || categoryId === null) return;
    setSaving(true);
    setError(null);
    try {
      const [saved] = await saveCategoryRules(businessProfileId, [{ kind, text: text.trim(), categoryId }]);
      if (saved) setRules((prev) => [saved, ...(prev ?? []).filter((rule) => rule.id !== saved.id)]);
      setText("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove(rule: CategoryRule) {
    setRemovingId(rule.id);
    setError(null);
    try {
      await deleteCategoryRule(businessProfileId, rule.id);
      setRules((prev) => (prev ?? []).filter((r) => r.id !== rule.id));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <Card style={{ marginTop: space.lg }}>
      <T variant="heading" accessibilityRole="header">Filing rules</T>
      <T variant="caption" style={{ marginTop: 4, marginBottom: space.md }}>
        FinSight files these items and shops here every time, before it suggests anything.
      </T>

      {loadError ? (
        <>
          <ErrorNote>{`Couldn't load your rules. ${loadError}`}</ErrorNote>
          <Button title="Try loading again" variant="secondary" onPress={() => setReload((n) => n + 1)} style={{ marginTop: space.sm }} />
        </>
      ) : rules === null ? (
        <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading rules" style={{ flexDirection: "row", gap: space.sm, alignItems: "center" }}>
          <ActivityIndicator color={t.brand[600]} />
          <T variant="caption">Loading rules…</T>
        </View>
      ) : rules.length === 0 ? (
        <T variant="caption">
          No rules yet. When you change an item's category on a receipt, turn on "Always file here" to make one, or add one below.
        </T>
      ) : (
        rules.map((rule) => (
          <View key={rule.id} style={{ flexDirection: "row", alignItems: "center", gap: space.sm, paddingVertical: space.xs, borderBottomWidth: 1, borderBottomColor: t.ink[100] }}>
            <View style={{ flex: 1 }}>
              <T variant="caption">{KIND_LABEL[rule.kind]}</T>
              <T style={{ fontSize: typeScale.bodySm, color: t.ink[900] }}>
                <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansMedium, color: t.ink[900] }}>{rule.label}</T>
                {" goes to "}
                <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansMedium, color: t.ink[900] }}>{rule.categoryName}</T>
              </T>
            </View>
            <Button
              title={removingId === rule.id ? "Removing…" : "Remove"}
              variant="ghost"
              disabled={removingId !== null}
              onPress={() => void remove(rule)}
              accessibilityLabel={`Remove the rule for ${rule.label}`}
            />
          </View>
        ))
      )}

      <View style={{ marginTop: space.lg }}>
        <T variant="label" style={{ marginBottom: 6, color: t.textSecondary }}>Rule for</T>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs, marginBottom: space.md }}>
          <SelectChip label="An item" selected={kind === "item"} onPress={() => setKind("item")} />
          <SelectChip label="A shop" selected={kind === "vendor"} onPress={() => setKind("vendor")} />
        </View>
        <Field
          label={kind === "item" ? "Item name" : "Shop name"}
          value={text}
          onChangeText={setText}
          maxLength={255}
          placeholder={kind === "item" ? "e.g. COKE 1.5L" : "e.g. Meralco"}
        />
        <T variant="label" style={{ marginBottom: 6, color: t.textSecondary }}>Category</T>
        <View style={{ marginBottom: space.md }}>
          <CategorySelect options={categories} value={categoryId} onChange={setCategoryId} sheetTitle="File it under" />
        </View>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        <Button title={saving ? "Saving…" : "Add rule"} variant="primary" disabled={saving || rules === null || !text.trim() || categoryId === null} onPress={() => void add()} />
      </View>
    </Card>
  );
}
