import { useEffect, useState, type FormEvent } from "react";
import { Button } from "../../components/Button";
import { Field, FormError, SelectInput, TextInput } from "../../components/Field";
import { Panel } from "../../components/ui";
import { deleteCategoryRule, listCategoryRules, saveCategoryRules } from "../../lib/categoryRules";
import { getErrorMessage } from "../../lib/errors";
import type { CategoryRule, ExpenseCategory } from "../../lib/types";

const KIND_LABEL: Record<CategoryRule["kind"], string> = { item: "Item", vendor: "Shop" };

/**
 * The owner's filing rules: "always file this item, or everything from this
 * shop, under that category". Receipts, imports and the Suggest button apply
 * them before any guess, so this is where an owner checks or undoes one.
 */
export function CategoryRules({ businessProfileId, categories }: { businessProfileId: number; categories: ExpenseCategory[] }) {
  const [rules, setRules] = useState<CategoryRule[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [kind, setKind] = useState<CategoryRule["kind"]>("item");
  const [text, setText] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setRules(null);
    setLoadError(null);
    listCategoryRules(businessProfileId)
      .then((loaded) => { if (current) setRules(loaded); })
      .catch((err) => { if (current) setLoadError(getErrorMessage(err)); });
    return () => { current = false; };
  }, [businessProfileId, reload]);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || !categoryId) return;
    setSaving(true);
    setError(null);
    try {
      const [saved] = await saveCategoryRules(businessProfileId, [{ kind, text: text.trim(), categoryId: Number(categoryId) }]);
      if (saved) setRules((prev) => [saved, ...(prev ?? []).filter((rule) => rule.id !== saved.id)]);
      setText("");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove(rule: CategoryRule) {
    setRemovingId(rule.id);
    setError(null);
    try {
      await deleteCategoryRule(businessProfileId, rule.id);
      setRules((prev) => (prev ?? []).filter((r) => r.id !== rule.id));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <Panel title="Filing rules" className="mt-6">
      <p className="mb-4 text-sm text-ink-600">
        FinSight files these items and shops here every time, before it suggests anything.
      </p>

      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-tint-danger p-3 text-sm text-tone-danger ring-1 ring-edge-danger">
          <p>Couldn't load your rules. {loadError}</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => setReload((n) => n + 1)}>
            Retry loading rules
          </Button>
        </div>
      ) : rules === null ? (
        <p role="status" className="text-sm text-ink-500">Loading rules…</p>
      ) : rules.length === 0 ? (
        <p className="text-sm text-ink-500">
          No rules yet. When you change an item's category on a receipt, tick "Always file here" to make one, or add one below.
        </p>
      ) : (
        <ul className="divide-y divide-paper-200">
          {rules.map((rule) => (
            <li key={rule.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5 first:pt-0">
              <p className="min-w-0 text-sm text-ink-700 [overflow-wrap:anywhere]">
                <span className="text-xs text-ink-500">{KIND_LABEL[rule.kind]}</span>{" "}
                <span className="font-medium text-ink-900">{rule.label}</span> goes to{" "}
                <span className="font-medium text-ink-900">{rule.categoryName}</span>
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={removingId !== null}
                onClick={() => void handleRemove(rule)}
                aria-label={`Remove the rule for ${rule.label}`}
              >
                {removingId === rule.id ? "Removing…" : "Remove"}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={handleAdd} className="mt-4 grid gap-3 border-t border-paper-200 pt-4 sm:grid-cols-[auto_1fr_1fr_auto] sm:items-end">
        <Field label="Rule for" htmlFor="rule-kind">
          <SelectInput id="rule-kind" value={kind} onChange={(e) => setKind(e.target.value as CategoryRule["kind"])}>
            <option value="item">An item</option>
            <option value="vendor">A shop</option>
          </SelectInput>
        </Field>
        <Field label={kind === "item" ? "Item name" : "Shop name"} htmlFor="rule-text">
          <TextInput
            id="rule-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={255}
            placeholder={kind === "item" ? "e.g. COKE 1.5L" : "e.g. Meralco"}
          />
        </Field>
        <Field label="Category" htmlFor="rule-category">
          <SelectInput id="rule-category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Choose a category</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>{category.name}</option>
            ))}
          </SelectInput>
        </Field>
        <Button type="submit" variant="primary" size="sm" disabled={saving || rules === null || !text.trim() || !categoryId}>
          {saving ? "Saving…" : "Add rule"}
        </Button>
      </form>
      {error ? <div className="mt-3"><FormError>{error}</FormError></div> : null}
    </Panel>
  );
}
