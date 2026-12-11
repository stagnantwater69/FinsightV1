import { useEffect, useState } from "react";
import { api } from "./api";

interface StarterCategory {
  key: string;
  name: string;
  description: string;
}

export function useStarterCategories(businessType: string) {
  const type = businessType.trim();
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [result, setResult] = useState<{ type: string; categories: StarterCategory[] | null } | null>(null);
  const [selection, setSelection] = useState<{ type: string; keys: string[] } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const open = type !== "" && openFor === type;

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    api.get<{ categories: StarterCategory[] }>("/business-profiles/starter-categories", {
      params: { type },
      signal: request.signal,
    }).then(({ data }) => {
      if (!request.signal.aborted) setResult({ type, categories: data.categories });
    }).catch(() => {
      if (!request.signal.aborted) setResult({ type, categories: null });
    });
    return () => request.abort();
  }, [open, type, attempt]);

  const categories = result?.type === type ? result.categories : undefined;
  const keys = selection?.type === type && categories
    ? selection.keys.filter((key) => categories.some((category) => category.key === key))
    : [];

  return {
    available: type !== "",
    open,
    categories,
    keys,
    toggleOpen: () => setOpenFor(open ? null : type),
    retry: () => { setResult(null); setAttempt((n) => n + 1); },
    select: (keys: string[]) => setSelection({ type, keys }),
  };
}
