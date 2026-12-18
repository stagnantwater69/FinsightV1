import { useId, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { useExpenseCategories } from "../context/ExpenseCategoryContext";
import { getErrorMessage } from "../lib/errors";
import { Button, ButtonLink } from "../components/Button";
import { DataTable, type Column } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { Card, PageHead } from "../components/ui";
import { Field, FormError, SelectInput, TextInput } from "../components/Field";
import { CategoryCatalogPicker } from "../components/CategoryCatalogPicker";
import { IconArrowRight, IconSearch } from "../components/icons";
import type { ExpenseCategory, ExpenseCostBehavior } from "../lib/types";
import { COST_BEHAVIOR_LABEL, COST_BEHAVIOR_OPTIONS, needsCategory } from "../lib/expenseCostBehavior";
import { InfoTip } from "../components/InfoTip";
import { CategoryRules } from "./categories/CategoryRules";

/**
 * One row's inline cost-behavior selector — used in both the table column
 * and the mobile row. Its own component so the "saving…" state (a few
 * hundred ms of a disabled select) is scoped to the row that changed rather
 * than the whole table re-rendering.
 */
function CostBehaviorSelect({ category }: { category: ExpenseCategory }) {
  const { updateCategory } = useExpenseCategories();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const errorId = useId();

  if (needsCategory(category.name)) {
    return <Link to="/records?type=expense&categoryStatus=undetermined" className="tap-inline font-semibold link-action">Needs category</Link>;
  }

  return (
    <div className="w-40 max-w-full space-y-1">
      <SelectInput
        aria-label={`Cost type for ${category.name}`}
        value={category.costBehavior ?? "UNCLASSIFIED"}
        disabled={saving}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={async (e) => {
          const value = e.target.value as ExpenseCostBehavior;
          setSaving(true);
          setError(null);
          setSaved(false);
          try {
            await updateCategory(category.id, { costBehavior: value });
            setSaved(true);
          } catch (err) {
            setError(getErrorMessage(err));
          } finally {
            setSaving(false);
          }
        }}
        className="py-1.5 text-sm"
      >
        {COST_BEHAVIOR_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </SelectInput>
      {category.costBehaviorSetBy && !saved ? <p className="text-xs text-ink-500">{category.costBehaviorSetBy === "owner" ? "Set by you" : "Set by FinSight"}</p> : null}
      {error ? <p id={errorId} role="alert" className="text-xs text-tone-danger">{error}</p> : null}
      {category.costBehavior === "UNCLASSIFIED" && (
        <p className="text-xs text-ink-600">Choose a type to include unresolved expenses in break-even.</p>
      )}
      {saved ? <p role="status" className="text-xs text-tone-brand">Cost type saved.</p> : null}
    </div>
  );
}

/**
 * Expense categories.
 *
 * Categories existed before this page did, but only as a dropdown inside the
 * add-expense form — there was nowhere to see the full set, and no way to
 * create one except while recording a spend. That made "what are my
 * categories, actually?" an unanswerable question, which matters because
 * every insight in the app is grouped by them.
 *
 * Renders through the shared <DataTable>, same as Records: same header, same
 * row height, same sort affordance, same pagination. That is the point of
 * having one table.
 *
 * Owners add categories from FinSight's list rather than typing names, so
 * reports stay comparable and free of near-duplicates.
 */
export function Categories() {
  const { selected } = useBusinessProfiles();
  const { categories, loading, loadingError, refresh, createCategory } = useExpenseCategories();

  const [keyword, setKeyword] = useState("");
  const [name, setName] = useState("");
  // "" lets FinSight choose, which is what most owners should do.
  const [costBehavior, setCostBehavior] = useState<"" | ExpenseCostBehavior>("");
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (c) => c.name.toLowerCase().includes(q) || (c.description ?? "").toLowerCase().includes(q),
    );
  }, [categories, keyword]);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;

    setSaving(true);
    setError(null);
    try {
      await createCategory({
        name: trimmed,
        costBehavior: costBehavior || undefined,
      });
      setName("");
      setCostBehavior("");
      setAdding(false);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  /*
   * No `if (!selected) return <NoBusinessProfile />` here any more: the list
   * itself only READS, so with no business this renders the same table in its
   * own "no categories yet" state. What does stand down is CREATING one —
   * a category belongs to a business, so both the header button and the empty
   * state's action point at setup instead (see below).
   */

  const columns: Column<ExpenseCategory>[] = [
    {
      key: "name",
      header: "Category",
      width: "grow",
      sortValue: (c) => c.name,
      cell: (c) => <span className="font-medium text-ink-900">{c.name}</span>,
    },
    {
      key: "group",
      header: "Group",
      width: "content",
      sortValue: (c) => c.group ?? "Other",
      cell: (c) => <span className="text-ink-600">{c.group ?? "Other"}</span>,
    },
    {
      key: "description",
      header: "Description",
      width: "grow",
      sortValue: (c) => c.description,
      cell: (c) =>
        c.description ? (
          <span className="text-ink-600">{c.description}</span>
        ) : (
          <span className="text-ink-500">—</span>
        ),
    },
    {
      key: "costBehavior",
      header: "Cost type",
      width: "content",
      sortValue: (c) => needsCategory(c.name) ? "Needs category" : COST_BEHAVIOR_LABEL[c.costBehavior ?? "UNCLASSIFIED"],
      cell: (c) => <CostBehaviorSelect category={c} />,
    },
    {
      key: "created",
      header: "Created",
      width: "content",
      sortValue: (c) => c.createdAt,
      cell: (c) => <span className="text-ink-500">{c.createdAt.slice(0, 10)}</span>,
    },
    {
      key: "actions",
      header: "Actions",
      headerSrOnly: true,
      width: "content",
      align: "right",
      cell: (c) => (
        <Link
          to={`/records?type=expense&categoryId=${c.id}`}
          className="tap-inline inline-flex items-center gap-1 link-action"
        >
          View records
          <IconArrowRight aria-hidden className="h-3.5 w-3.5" />
        </Link>
      ),
    },
  ];

  const toolbar = (
    <div className="flex flex-wrap items-center gap-3">
      <div className="relative min-w-0 flex-1 sm:max-w-xs">
        <label htmlFor="cat-search" className="sr-only">
          Search categories
        </label>
        <IconSearch
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
        />
        <TextInput
          id="cat-search"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="Search categories…"
          className="pl-9 pr-3"
        />
      </div>
      <p className="text-sm text-ink-500">
        {categories.length} categor{categories.length === 1 ? "y" : "ies"}
      </p>
    </div>
  );

  return (
    <div>
      <PageHead
        eyebrow="Management"
        title="Expense categories"
        info={
          <InfoTip title="Cost types" label="How do cost types work?">
            <p>Fixed costs change little as sales rise or fall. Variable costs depend on how much you sell.</p>
            <p>Choose Undetermined if you’re unsure. Choosing Fixed or Variable later also classifies unresolved expenses in that category.</p>
            <p>FinSight uses your business type to suggest a default. Saved Fixed and Variable expenses keep their type.</p>
          </InfoTip>
        }
        subtitle="How your expenses are grouped."
        actions={
          /* createCategory throws without a business profile, so the button
             that calls it is not offered without one. */
          !selected ? (
            <ButtonLink to="/onboarding" variant="brand" size="sm">
              Finish setup
            </ButtonLink>
          ) : !adding ? (
            <Button variant="brand" size="sm" disabled={loading || Boolean(loadingError && categories.length === 0)} onClick={() => setAdding(true)}>
              + Add category
            </Button>
          ) : null
        }
      />

      {selected ? (
        <div className="mb-4 grid gap-x-6 gap-y-1 text-sm text-ink-600 sm:grid-cols-2">
          <p><strong className="text-ink-900">Fixed costs</strong> usually stay about the same as sales change, like rent.</p>
          <p><strong className="text-ink-900">Variable costs</strong> usually rise as you sell more, like ingredients or packaging.</p>
          <p><strong className="text-ink-900">Undetermined</strong> keeps the expense in your spending totals and leaves it out of break-even until you classify it.</p>
        </div>
      ) : null}

      {adding ? (
        <Card as="form" onSubmit={handleCreate} className="mb-4 animate-slide-up p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Category"
              htmlFor="cat-name"
              required
              hint="Nothing fits? Use Other Operating Expenses, or leave the expense Uncategorized."
              className="sm:col-span-2"
            >
              <CategoryCatalogPicker
                id="cat-name"
                value={name}
                onChange={setName}
                taken={categories.map((c) => c.name)}
                required
                autoFocus
              />
            </Field>
            <Field
              label="Cost type"
              htmlFor="cat-cost-behavior"
              optional
              hint="Not sure? Leave it to FinSight. You can change it later."
              className="sm:col-span-2"
            >
              <SelectInput
                id="cat-cost-behavior"
                value={costBehavior}
                onChange={(e) => setCostBehavior(e.target.value as "" | ExpenseCostBehavior)}
              >
                <option value="">Let FinSight decide</option>
                {COST_BEHAVIOR_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </SelectInput>
            </Field>
          </div>

          {error ? (
            <div className="mt-3">
              <FormError>{error}</FormError>
            </div>
          ) : null}

          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={saving || !name.trim()}>
              {saving ? "Adding…" : "Add category"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setAdding(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </Card>
      ) : null}

      {loadingError ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-tint-danger p-3 text-sm text-tone-danger ring-1 ring-edge-danger">
          <p>Couldn't load categories. {loadingError}</p>
          <Button type="button" variant="secondary" size="sm" disabled={loading} onClick={() => void refresh().catch(() => undefined)}>
            Retry loading categories
          </Button>
        </div>
      ) : null}

      {!loadingError || categories.length > 0 ? (
      <DataTable
        rows={filtered}
        columns={columns}
        getRowKey={(c) => String(c.id)}
        loading={loading}
        caption={selected ? `Expense categories for ${selected.name}` : "Expense categories"}
        itemNoun="categories"
        storageKey="categories"
        initialSort={{ key: "name", direction: "asc" }}
        toolbar={toolbar}
        empty={
          loadingError ? null : keyword ? (
            <EmptyState compact title="No categories match that search" icon="⌕">
              Try a shorter word, or clear the search box.
            </EmptyState>
          ) : (
            <EmptyState
              compact
              title="No categories yet"
              action={
                selected ? (
                  <Button variant="primary" onClick={() => setAdding(true)}>
                    Add your first category
                  </Button>
                ) : (
                  <ButtonLink to="/onboarding" variant="primary">
                    Finish business setup
                  </ButtonLink>
                )
              }
            >
              {selected ? "Start with the three or four you spend on most." : "Set up your business to add categories."}
            </EmptyState>
          )
        }
        mobileRow={(c) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-medium text-ink-900">{c.name}</p>
              <p className="mt-0.5 text-xs text-ink-500">{c.group ?? "Other"}</p>
              {c.description ? (
                <p className="mt-0.5 text-sm text-ink-500">{c.description}</p>
              ) : null}
              <p className="mt-1 text-xs text-ink-500">Created {c.createdAt.slice(0, 10)}</p>
              <div className="mt-2 max-w-[10rem]">
                <CostBehaviorSelect category={c} />
              </div>
            </div>
            <Link
              to={`/records?type=expense&categoryId=${c.id}`}
              className="tap shrink-0 rounded-lg px-3 text-sm font-medium text-tone-brand transition hover:bg-tint-brand"
            >
              Records
            </Link>
          </div>
        )}
      />
      ) : null}

      {selected && categories.length > 0 ? <CategoryRules key={selected.id} businessProfileId={selected.id} categories={categories} /> : null}
    </div>
  );
}
