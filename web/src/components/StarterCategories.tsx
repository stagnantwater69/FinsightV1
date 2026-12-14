import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { api } from "../lib/api";
import { Button } from "./Button";

interface StarterCategory {
  key: string;
  name: string;
  description: string;
}

interface Props {
  businessType: string;
  selected: string[];
  onChange: (keys: string[]) => void;
  disabled: boolean;
}

export function StarterCategories({ businessType, selected, onChange, disabled }: Props) {
  const id = useId();
  const request = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<StarterCategory[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  async function load() {
    if (request.current || options) return;
    const controller = new AbortController();
    request.current = controller;
    setFailed(false);
    try {
      const { data } = await api.get<{ categories: StarterCategory[] }>("/business-profiles/starter-categories", {
        params: { type: businessType },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setOptions(data.categories);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return (
    <fieldset disabled={disabled} className="min-w-0 border-t border-paper-200 sm:col-span-2">
      <legend className="sr-only">Expense categories</legend>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          if (!open) void load();
          setOpen(!open);
        }}
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded text-left text-sm font-semibold text-ink-900"
      >
        Suggested expense categories
        <span className="flex shrink-0 items-center gap-2 text-xs font-normal text-ink-600">
          {selected.length ? `${selected.length} selected` : "Optional"}
          <ChevronDown aria-hidden className={`h-4 w-4 text-ink-500 transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      </button>
      <div id={id} hidden={!open}>
        {failed ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-sm text-ink-600">Suggestions unavailable. You can add categories later.</p>
            <Button type="button" size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>
          </div>
        ) : !options ? (
          <p role="status" className="text-sm text-ink-600">Loading categories...</p>
        ) : !options.length ? (
          <p role="status" className="text-sm text-ink-600">No suggestions for this business type. You can add categories later.</p>
        ) : (
          <>
            <p className="text-sm text-ink-600">Select the categories you want to add when you create your business.</p>
            <div className="flex flex-wrap justify-end gap-1">
              <Button type="button" variant="ghost" size="sm" disabled={selected.length === options.length}
                onClick={() => onChange(options.map(({ key }) => key))}>Select all</Button>
              <Button type="button" variant="ghost" size="sm" disabled={!selected.length}
                onClick={() => onChange([])}>Clear all</Button>
            </div>
            <div className="grid min-w-0 gap-x-4 sm:grid-cols-2">
              {options.map(({ key, name, description }) => (
                <label key={key} className="flex min-h-11 cursor-pointer items-start gap-2.5 border-t border-paper-200 py-2.5">
                  <input
                    type="checkbox"
                    aria-labelledby={`${id}-name-${key}`}
                    aria-describedby={`${id}-desc-${key}`}
                    checked={selected.includes(key)}
                    onChange={(event) => onChange(event.target.checked
                      ? [...selected, key]
                      : selected.filter((item) => item !== key))}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-control"
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <span id={`${id}-name-${key}`} className="block text-sm font-semibold text-ink-900">{name}</span>
                    <span id={`${id}-desc-${key}`} className="block text-xs text-ink-600">{description}</span>
                  </span>
                </label>
              ))}
            </div>
          </>
        )}
      </div>
    </fieldset>
  );
}
