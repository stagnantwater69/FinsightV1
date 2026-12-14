import { useEffect, useRef, useState, type ReactNode } from "react";
import { useExpenseCategories } from "../context/ExpenseCategoryContext";
import { SelectInput, TextInput } from "./Field";
import { Button } from "./Button";
import { useToast } from "./Toast";
import { FIELD_LIMITS } from "../lib/fieldLimits";
import { getErrorMessage } from "../lib/errors";

interface Props {
  value: number | "";
  children?: ReactNode;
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

export function CategorySelect({ value, onChange, id, onBlur, proposed = [], children }: Props) {
  const { categories, createCategory, loading, loadingError, refresh, recentCategoryIds = [], rememberCategory } = useExpenseCategories();
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const createPending = useRef(false);
  const recent = recentCategoryIds.map((recentId) => categories.find((category) => category.id === recentId)).filter((category) => category !== undefined);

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
      choose(category.id);
      // Announce it: the select re-renders with the new value already chosen,
      // which is easy to miss and impossible to perceive without sight.
      toast(`Category "${category.name}" created`);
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
        <TextInput
          id={id}
          autoFocus
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="New category name"
          aria-label="New category name"
          maxLength={FIELD_LIMITS.categoryName}
          disabled={submitting}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); void handleCreate(); }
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
      onBlur={onBlur}
      onChange={(e) => {
        if (e.target.value === "__new__") {
          setCreating(true);
          return;
        }
        choose(Number(e.target.value));
      }}
      disabled={loading || Boolean(loadingError && categories.length === 0)}
    >
      <option value="" disabled>
        {loading ? "Loading categories…" : "Select a category"}
      </option>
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
        const rest = categories.filter((category) => !recentCategoryIds.includes(category.id));
        const personal = rest.filter((category) => category.kind === "personal");
        const option = (c: { id: number; name: string }) => <option key={c.id} value={c.id}>{c.name}</option>;
        if (personal.length === 0) return rest.map(option);
        return (
          <>
            <optgroup label="Business">{rest.filter((category) => category.kind !== "personal").map(option)}</optgroup>
            <optgroup label="Personal">{personal.map(option)}</optgroup>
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
      <option value="__new__">+ New category…</option>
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
