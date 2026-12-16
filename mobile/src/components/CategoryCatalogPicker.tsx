import { useEffect, useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { CategoryCatalogEntry } from "../lib/types";
import { CategorySelect, T } from "./ui";
import { SkeletonBox } from "./Skeleton";
import { TAP_FLOOR } from "./touchTarget";

// The list is the same for every business and only changes with a release.
let cached: Promise<CategoryCatalogEntry[]> | null = null;

function loadCatalog() {
  cached ??= api.get<CategoryCatalogEntry[]>("/records/categories/catalog").then((data) => {
    if (!Array.isArray(data)) throw new Error("Unexpected reply from the server.");
    return data;
  });
  cached.catch(() => { cached = null; });
  return cached;
}

/**
 * Picks a category from FinSight's list, each shown with its report group.
 * Owners turn categories on from here; they never type a name. `taken` hides
 * the ones the business already has.
 */
export function CategoryCatalogPicker({ taken, value, onChange, disabled }: {
  taken: string[];
  value: string;
  onChange: (name: string) => void;
  disabled?: boolean;
}) {
  const [catalog, setCatalog] = useState<CategoryCatalogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadCatalog().then((data) => { if (live) setCatalog(data); }, (err) => { if (live) setError(errorMessage(err)); });
    return () => { live = false; };
  }, []);

  // Quiet on purpose: this picker sits beside forms whose own errors are the alerts.
  if (error) return <T variant="caption">{`Couldn't load FinSight's categories. ${error}`}</T>;
  if (!catalog) return <SkeletonBox height={TAP_FLOOR} />;

  const owned = new Set(taken.map((name) => name.toLowerCase()));
  const options = catalog
    .filter((entry) => !owned.has(entry.name.toLowerCase()))
    .map((entry, index) => ({ id: index + 1, name: entry.name, kind: entry.kind, detail: entry.group }));
  return (
    <CategorySelect
      options={options}
      value={options.find((option) => option.name === value)?.id ?? null}
      onChange={(id) => onChange(options.find((option) => option.id === id)?.name ?? "")}
      placeholder="Choose from FinSight's list"
      sheetTitle="Add a category"
      accessibilityContext="category to add"
      disabled={disabled}
    />
  );
}
