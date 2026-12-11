import { useId } from "react";
import type { useStarterCategories } from "../lib/useStarterCategories";
import { Button } from "./Button";
import { Checkbox } from "./Field";

export function StarterCategories({ picker, disabled }: { picker: ReturnType<typeof useStarterCategories>; disabled: boolean }) {
  const id = useId();
  if (!picker.available) return null;

  return (
    <div className="space-y-2">
      <Button type="button" variant="secondary" size="sm" aria-expanded={picker.open} aria-controls={id} onClick={picker.toggleOpen} disabled={disabled}>
        {picker.open ? "Hide starter categories" : "Choose starter categories"}
      </Button>
      {picker.keys.length > 0 ? <span className="ml-2 text-sm text-ink-500" role="status">{picker.keys.length} selected</span> : null}
      <div id={id} hidden={!picker.open}>
        {picker.open && (picker.categories === undefined ? (
          <p className="text-sm text-ink-500" role="status">Loading starter categories…</p>
        ) : picker.categories === null ? (
          <div className="space-y-2">
            <p className="text-sm text-ink-500" role="status">Starter categories couldn’t load. You can add categories after setup.</p>
            <Button type="button" variant="secondary" size="sm" onClick={picker.retry} disabled={disabled}>Retry</Button>
          </div>
        ) : picker.categories.length === 0 ? (
          <p className="text-sm text-ink-500">You can add your own categories after setup.</p>
        ) : (
          <fieldset disabled={disabled} className="space-y-1 rounded-lg border border-paper-200 px-3 pb-2">
            <legend className="px-1 text-sm font-semibold text-ink-800">Starter categories</legend>
            {picker.categories.map((category) => (
              <Checkbox
                key={category.key}
                label={category.name}
                hint={category.description}
                checked={picker.keys.includes(category.key)}
                onChange={(checked) => picker.select(checked ? [...picker.keys, category.key] : picker.keys.filter((key) => key !== category.key))}
              />
            ))}
          </fieldset>
        ))}
      </div>
    </div>
  );
}
