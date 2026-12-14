import { useEffect, useState, type FormEvent } from "react";
import { Button } from "../../components/Button";
import { Field, FormError, SelectInput, TextInput } from "../../components/Field";
import { Panel } from "../../components/ui";
import { LoadingRows } from "../../components/Skeleton";
import { deleteCategoryRule, listCategoryRules, saveCategoryRules } from "../../lib/categoryRules";
import { getErrorMessage } from "../../lib/errors";
import { FIELD_LIMITS } from "../../lib/fieldLimits";
import type { CategoryRule, ExpenseCategory } from "../../lib/types";

const KIND_LABEL: Record<CategoryRule["kind"], string> = { item: "Item", vendor: "Shop", itemVendor: "Item and shop" };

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
  const [vendor, setVendor] = useState("");
  const [alternate, setAlternate] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canSave = !saving && rules !== null && Boolean(text.trim() && categoryId && (kind !== "itemVendor" || vendor.trim()));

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
    if (!canSave) return;
    const mainText = text.trim();
    const alternateText = alternate.trim();
    const descriptions = [mainText];
    const compare = (value: string) => value.replace(/\s+/g, " ").toLowerCase();
    if (alternateText && compare(alternateText) !== compare(mainText)) descriptions.push(alternateText);
    const ruleCategoryId = Number(categoryId);
    setSaving(true);
    setError(null);
    try {
      const saved = await saveCategoryRules(businessProfileId, kind === "itemVendor"
        ? descriptions.map((description) => ({ kind, text: description, vendor: vendor.trim(), categoryId: ruleCategoryId }))
        : [{ kind, text: mainText, categoryId: ruleCategoryId }]);
      const savedById = new Map(saved.map((rule) => [rule.id, rule]));
      setRules((prev) => [...savedById.values(), ...(prev ?? []).filter((rule) => !savedById.has(rule.id))]);
      setText("");
      setVendor("");
      setAlternate("");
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
        FinSight follows your filing rules first when it suggests a category.
      </p>

      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-tint-danger p-3 text-sm text-tone-danger ring-1 ring-edge-danger">
          <p>Couldn't load your rules. {loadError}</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => setReload((n) => n + 1)}>
            Retry loading rules
          </Button>
        </div>
      ) : rules === null ? (
        <LoadingRows label="Loading rules…" rows={2} />
      ) : rules.length === 0 ? (
        <p className="text-sm text-ink-500">
          No rules yet.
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

      <form onSubmit={handleAdd} className={`mt-4 grid gap-3 border-t border-paper-200 pt-4 sm:items-end ${kind === "itemVendor" ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-[auto_1fr_1fr_auto]"}`}>
        <Field label="Rule for" htmlFor="rule-kind">
          <SelectInput id="rule-kind" value={kind} onChange={(e) => {
            const next = e.target.value as CategoryRule["kind"];
            setKind(next);
            if (next !== "itemVendor") {
              setVendor("");
              setAlternate("");
            }
          }}>
            <option value="item">An item</option>
            <option value="vendor">A shop</option>
            <option value="itemVendor">An item from a shop</option>
          </SelectInput>
        </Field>
        <Field label={kind === "vendor" ? "Shop name" : "Item description"} htmlFor="rule-text">
          <TextInput
            id="rule-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={kind === "vendor" ? 255 : FIELD_LIMITS.recordDescription}
            placeholder={kind === "vendor" ? "e.g. Meralco" : "e.g. Rice 5 kg"}
          />
        </Field>
        {kind === "itemVendor" ? (
          <Field label="Shop name" htmlFor="rule-vendor">
            <TextInput id="rule-vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} maxLength={FIELD_LIMITS.vendor} />
          </Field>
        ) : null}
        <Field label="Category" htmlFor="rule-category">
          <SelectInput id="rule-category" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Choose a category</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>{category.name}</option>
            ))}
          </SelectInput>
        </Field>
        {kind === "itemVendor" ? (
          <Field label="Alternate item description" optional hint="Add a second wording for the same item from this shop." htmlFor="rule-alternate" className="lg:col-span-3">
            <TextInput id="rule-alternate" value={alternate} onChange={(e) => setAlternate(e.target.value)} maxLength={FIELD_LIMITS.recordDescription} />
          </Field>
        ) : null}
        <Button type="submit" variant="primary" size="sm" disabled={!canSave}>
          {saving ? "Saving…" : "Add rule"}
        </Button>
      </form>
      {error ? <div className="mt-3"><FormError>{error}</FormError></div> : null}
    </Panel>
  );
}
