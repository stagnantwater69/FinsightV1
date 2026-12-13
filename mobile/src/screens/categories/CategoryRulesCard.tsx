import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Button, Card, CategorySelect, ErrorNote, Field, SelectChip, T } from "../../components/ui";
import { deleteCategoryRule, listCategoryRules, saveCategoryRules } from "../../lib/categoryRules";
import { errorMessage } from "../../lib/api";
import { FIELD_LIMITS } from "../../lib/fieldLimits";
import { useTheme } from "../../context/ThemeContext";
import { font, space, typeScale } from "../../theme/tokens";
import type { CategoryRule, ExpenseCategory } from "../../lib/types";

const KIND_LABEL: Record<CategoryRule["kind"], string> = { item: "Item", vendor: "Shop", itemVendor: "Item and shop" };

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
  const [vendor, setVendor] = useState("");
  const [alternateText, setAlternateText] = useState("");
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
    const description = text.trim();
    const shop = vendor.trim();
    if (saving || !description || categoryId === null || (kind === "itemVendor" && !shop)) return;
    setSaving(true);
    setError(null);
    try {
      const alternate = alternateText.trim();
      const descriptions = alternate && alternate.toLowerCase() !== description.toLowerCase()
        ? [description, alternate]
        : [description];
      const entries: Parameters<typeof saveCategoryRules>[1] = kind === "itemVendor"
        ? descriptions.map((text) => ({ kind, text, vendor: shop, categoryId }))
        : [{ kind, text: description, categoryId }];
      const saved = await saveCategoryRules(businessProfileId, entries);
      const savedById = new Map(saved.map((rule) => [rule.id, rule]));
      setRules((prev) => [...savedById.values(), ...(prev ?? []).filter((rule) => !savedById.has(rule.id))]);
      setText("");
      setVendor("");
      setAlternateText("");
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
          No rules yet. Add one to reuse a category for an item, a shop, or an item from a specific shop.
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
          <SelectChip label="An item from a shop" selected={kind === "itemVendor"} onPress={() => setKind("itemVendor")} />
        </View>
        <Field
          label={kind === "vendor" ? "Shop name" : "Item name"}
          value={text}
          onChangeText={setText}
          maxLength={FIELD_LIMITS.recordDescription}
          placeholder={kind === "vendor" ? "e.g. Meralco" : "e.g. COKE 1.5L"}
        />
        {kind === "itemVendor" ? (
          <>
            <Field label="Shop name" value={vendor} onChangeText={setVendor} maxLength={FIELD_LIMITS.vendor} />
            <Field
              label="Alternate item description (optional)"
              hint="Use the wording from another receipt or entry to file it in the same category for this shop."
              value={alternateText}
              onChangeText={setAlternateText}
              maxLength={FIELD_LIMITS.recordDescription}
            />
          </>
        ) : null}
        <T variant="label" style={{ marginBottom: 6, color: t.textSecondary }}>Category</T>
        <View style={{ marginBottom: space.md }}>
          <CategorySelect options={categories} value={categoryId} onChange={setCategoryId} sheetTitle="File it under" />
        </View>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        <Button
          title={saving ? "Saving…" : "Add rule"}
          variant="primary"
          disabled={saving || rules === null || !text.trim() || categoryId === null || (kind === "itemVendor" && !vendor.trim())}
          onPress={() => void add()}
        />
      </View>
    </Card>
  );
}
