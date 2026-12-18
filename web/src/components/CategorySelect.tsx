import { useEffect, useRef, useState, type ReactNode } from "react";
import { useExpenseCategories } from "../context/ExpenseCategoryContext";
import type { ExpenseCategory } from "../lib/types";
import { SelectInput } from "./Field";
import { CategoryCatalogPicker } from "./CategoryCatalogPicker";
import { Button } from "./Button";
import { useToast } from "./Toast";
import { getErrorMessage } from "../lib/errors";

interface Props {
  value: number | "";
  children?: ReactNode;
  available?: ExpenseCategory[];
  suggestedIds?: number[];
  onCatalogChange?: (open: boolean) => void;
  onFocus?: () => void;
  onClear?: () => void;
  onChange: (categoryId: number) => void;
  /**
   * The id the <select> carries, so an enclosing <Field>'s label resolves to
   * it. Without this the Category field was the one unlabelled control in the
   * app: the label had no htmlFor and this component rendered no matching id.
   */
  id?: string;
  /** Lets an enclosing form show its own validation once the field is left. */
  onBlur?: () => void;
  /** Categories FinSight proposes but has not created, under negative stand-in ids. */
  proposed?: { id: number; name: string }[];
}

export function CategorySelect({
  value, onChange, id, onFocus, onBlur, onClear, onCatalogChange,
  available, suggestedIds = [], proposed = [], children,
}: Props) {
  const { categories: allCategories, createCategory, loading, loadingError, refresh, recentCategoryIds = [], rememberCategory } = useExpenseCategories();
  const categories = available ?? allCategories;
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const createPending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!creating || !onCatalogChange) return;
    onCatalogChange(true);
    return () => onCatalogChange(false);
  }, [creating, onCatalogChange]);
  const byId = new Map(categories.map((category) => [category.id, category]));
  const take = (ids: number[]) => ids.flatMap((categoryId) => {
    const category = byId.get(categoryId);
    byId.delete(categoryId);
    return category ? [category] : [];
  });
  const suggested = take(suggestedIds);
  const recent = take(recentCategoryIds);
  const rest = [...byId.values()];

  function choose(categoryId: number) {
    if (categoryId > 0) rememberCategory?.(categoryId);
    onChange(categoryId);
  }

  /**
   * Focus has to be put back deliberately on the way out of create mode.
   *
   * Entering swaps the <select> for an inline form and the name input takes
   * focus, which is right. Leaving used to swap the form back and drop focus on
   * <body>, so the next Tab restarted from the top of the document — the same
   * failure useDismiss exists to prevent for popovers. `returnFocus` runs after
   * the select is back in the DOM.
   */
  const selectRef = useRef<HTMLSelectElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (!creating && returnFocus.current) {
      returnFocus.current = false;
      selectRef.current?.focus();
    }
  }, [creating]);

  function leaveCreateMode() {
    returnFocus.current = true;
    if (onCatalogChange) onBlur?.();
    setCreating(false);
    setError(null);
  }

  async function handleCreate() {
    if (!newName.trim() || createPending.current) return;
    createPending.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const category = await createCategory({ name: newName.trim() });
      if (!mounted.current) return;
      choose(category.id);
      // Announce it: the select re-renders with the new value already chosen,
      // which is easy to miss and impossible to perceive without sight.
      toast(`Category "${category.name}" added`);
      leaveCreateMode();
      setNewName("");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      createPending.current = false;
      setSubmitting(false);
    }
  }

  if (creating) {
    // The input takes the whole width and the buttons sit under it: this
    // form also renders inside a narrow table cell (receipt items), where
    // input and two buttons on one line left the input a few characters wide.
    return (
      <div className="space-y-2">
        <CategoryCatalogPicker
          id={id}
          autoFocus
          value={newName}
          onChange={setNewName}
          taken={categories.map((category) => category.name)}
          aria-label="Category to add"
          disabled={submitting}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !submitting) { event.preventDefault(); leaveCreateMode(); }
          }}
        />
        <div className="flex gap-2">
          <Button type="button" size="sm" onClick={handleCreate} disabled={submitting || !newName.trim()}>
            Add
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={leaveCreateMode} disabled={submitting}>
            Cancel
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-tone-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="min-w-0">
    <SelectInput
      ref={selectRef}
      id={id}
      required
      value={value}
      onFocus={onFocus}
      onBlur={onBlur}
      onChange={(e) => {
        if (e.target.value === "") {
          onClear?.();
          return;
        }
        if (e.target.value === "__new__") {
          onFocus?.();
          setCreating(true);
          return;
        }
        choose(Number(e.target.value));
      }}
      disabled={loading || Boolean(loadingError && categories.length === 0)}
    >
      <option value="" disabled={!onClear}>
        {loading ? "Loading categories…" : "Select a category"}
      </option>
      {suggested.length > 0 ? (
        <optgroup label="Suggested by FinSight">
          {suggested.map((category) => <option key={category.id} value={category.id}>{category.name}{category.kind === "personal" ? " (Personal)" : ""}</option>)}
        </optgroup>
      ) : null}
      {recent.length > 0 ? (
        <optgroup label="Recently used">
          {recent.map((category) => <option key={category.id} value={category.id}>{category.name}{category.kind === "personal" ? " (Personal)" : ""}</option>)}
        </optgroup>
      ) : null}
      {/*
        Personal categories are grouped under their own heading once a
        business has any, so a household purchase is never filed as a business
        cost by a slip of the list. A business with none sees one flat list.
      */}
      {(() => {
        const personal = rest.filter((category) => category.kind === "personal");
        const option = (c: { id: number; name: string }) => <option key={c.id} value={c.id}>{c.name}</option>;
        const business = rest.filter((category) => category.kind !== "personal");
        if (!suggested.length && !personal.length) return rest.map(option);
        return (
          <>
            {business.length ? <optgroup label="Business">{business.map(option)}</optgroup> : null}
            {personal.length ? <optgroup label="Personal">{personal.map(option)}</optgroup> : null}
          </>
        );
      })()}
      {/*
        A placeholder for a value this list doesn't contain.

        Without it, a <select> whose value matches no option silently falls
        back to displaying the FIRST option — so a stale category list made
        every receipt item appear to be in the business's first category
        while the database held something else entirely. A select must never
        show a category its value does not refer to; if the name can't be
        resolved, it has to say so rather than name a different one.
      */}
      {proposed.length > 0 ? (
        <optgroup label="Suggested">
          {proposed.map((proposal) => <option key={proposal.id} value={proposal.id}>{proposal.name} (new)</option>)}
        </optgroup>
      ) : null}
      {value !== "" && !loading && !categories.some((c) => c.id === value) && !proposed.some((p) => p.id === value) ? (
        <option value={value}>Category unavailable. Please choose</option>
      ) : null}
      <option value="__new__">+ Add a category…</option>
    </SelectInput>
    {loadingError ? (
      <div role="alert" className="mt-2 space-y-2 text-sm text-tone-danger">
        <p>Couldn't load categories. {loadingError}</p>
        <Button type="button" size="sm" variant="secondary" disabled={loading} onClick={() => void refresh().catch(() => undefined)}>
          Retry loading categories
        </Button>
      </div>
    ) : null}
    {children}
    </div>
  );
}
