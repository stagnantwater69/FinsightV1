import { useEffect, useState, type ComponentProps } from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import type { CategoryCatalogEntry } from "../lib/types";
import { SelectInput } from "./Field";

// The list is the same for every business and only changes with a release.
let cached: Promise<CategoryCatalogEntry[]> | null = null;

function loadCatalog() {
  cached ??= api.get<CategoryCatalogEntry[]>("/records/categories/catalog").then(({ data }) => {
    if (!Array.isArray(data)) throw new Error("Unexpected reply from the server.");
    return data;
  });
  cached.catch(() => { cached = null; });
  return cached;
}

/**
 * Picks a category from FinSight's list, under its report group. Owners turn
 * categories on from here; they never type a name. `taken` hides the ones the
 * business already has.
 */
export function CategoryCatalogPicker({
  value, onChange, taken, ...props
}: Omit<ComponentProps<typeof SelectInput>, "value" | "onChange"> & {
  value: string;
  onChange: (name: string) => void;
  taken: string[];
}) {
  const [catalog, setCatalog] = useState<CategoryCatalogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadCatalog().then((data) => { if (live) setCatalog(data); }, (err) => { if (live) setError(getErrorMessage(err)); });
    return () => { live = false; };
  }, []);

  const owned = new Set(taken.map((name) => name.toLowerCase()));
  const available = (catalog ?? []).filter((entry) => !owned.has(entry.name.toLowerCase()));
  const groups = [...new Set(available.map((entry) => entry.group))];

  return (
    <>
      <SelectInput {...props} value={value} onChange={(e) => onChange(e.target.value)} disabled={props.disabled || !catalog}>
        <option value="" disabled>{catalog ? "Choose a category" : "Loading categories…"}</option>
        {groups.map((group) => (
          <optgroup key={group} label={group}>
            {available.filter((entry) => entry.group === group).map((entry) => (
              <option key={entry.key} value={entry.name}>{entry.name}</option>
            ))}
          </optgroup>
        ))}
      </SelectInput>
      {error ? <p role="alert" className="mt-1 text-sm text-tone-danger">Couldn't load FinSight's categories. {error}</p> : null}
    </>
  );
}
