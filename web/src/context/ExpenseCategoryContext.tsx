import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { useBusinessProfiles } from "./BusinessProfileContext";
import type { ExpenseCategory, ExpenseCostBehavior } from "../lib/types";

interface ExpenseCategoryContextValue {
  categories: ExpenseCategory[];
  loading: boolean;
  loadingError: string | null;
  createCategory: (input: {
    name: string;
    description?: string;
    costBehavior?: ExpenseCostBehavior;
  }) => Promise<ExpenseCategory>;
  /**
   * PATCH `/records/categories/:id` — plan §5.2/§15 Phase 5. Currently only
   * used to change `costBehavior` after creation (name/description edits
   * have no UI yet), but the input shape matches the backend's full
   * `updateSchema` so it isn't reshaped if that changes.
   */
  updateCategory: (
    id: number,
    input: { name?: string; description?: string | null; costBehavior?: ExpenseCostBehavior },
  ) => Promise<ExpenseCategory>;
  acceptCategoryProposal: (businessProfileId: number, categoryKey: string) => Promise<ExpenseCategory>;
  refresh: () => Promise<void>;
  recentCategoryIds: number[];
  rememberCategory: (id: number) => void;
}

const ExpenseCategoryContext = createContext<ExpenseCategoryContextValue | undefined>(undefined);

function mergeCategories(categories: ExpenseCategory[], additions: ExpenseCategory[]) {
  const byId = new Map(categories.map((category) => [category.id, category]));
  for (const category of additions) byId.set(category.id, category);
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function ExpenseCategoryProvider({ children }: { children: ReactNode }) {
  const { selected } = useBusinessProfiles();
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailure, setLoadFailure] = useState<{ profileId: number; message: string } | null>(null);
  const [loadedProfileId, setLoadedProfileId] = useState<number | null>(null);
  const [recentByProfile, setRecentByProfile] = useState<Record<number, number[]>>({});
  const pendingRefresh = useRef<{ profileId: number; accepted: ExpenseCategory[] } | null>(null);
  const activeProfileId = useRef(selected?.id);
  activeProfileId.current = selected?.id;

  async function refresh() {
    if (!selected) {
      pendingRefresh.current = null;
      setCategories([]);
      setLoadFailure(null);
      setLoading(false);
      return;
    }
    const profileId = selected.id;
    const request = { profileId, accepted: [] as ExpenseCategory[] };
    pendingRefresh.current = request;
    setLoading(true);
    setLoadFailure(null);
    try {
      const { data } = await api.get<ExpenseCategory[]>("/records/categories", {
        params: { businessProfileId: selected.id },
      });
      if (request !== pendingRefresh.current || activeProfileId.current !== profileId) return;
      setCategories(request.accepted.length ? mergeCategories(data, request.accepted) : data);
      setLoadedProfileId(profileId);
    } catch (err) {
      if (request !== pendingRefresh.current || activeProfileId.current !== profileId) return;
      setLoadFailure({ profileId, message: getErrorMessage(err) });
      throw err;
    } finally {
      if (request === pendingRefresh.current) {
        pendingRefresh.current = null;
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void refresh().catch(() => undefined);
    return () => { pendingRefresh.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  async function createCategory(input: { name: string; description?: string; costBehavior?: ExpenseCostBehavior }) {
    if (!selected) throw new Error("No business profile selected");
    const { data } = await api.post<ExpenseCategory>("/records/categories", {
      businessProfileId: selected.id,
      ...input,
      ...(input.costBehavior === "UNCLASSIFIED" ? { costBehaviorSetBy: "owner" } : {}),
    });
    if (activeProfileId.current !== selected.id) throw new Error("Business changed. Choose a category for the current business.");
    // The server returns the business's existing category when it already has this one.
    setCategories((prev) => mergeCategories(prev, [data]));
    return data;
  }

  async function acceptCategoryProposal(businessProfileId: number, categoryKey: string) {
    if (activeProfileId.current !== businessProfileId) throw new Error("Choose a category for the current business.");
    const { data } = await api.post<ExpenseCategory>("/records/categories/suggestions/accept", {
      businessProfileId, categoryKey,
    });
    if (activeProfileId.current !== businessProfileId || data.businessProfileId !== businessProfileId) {
      throw new Error("Business changed. Choose a category for the current business.");
    }
    if (pendingRefresh.current?.profileId === businessProfileId) pendingRefresh.current.accepted.push(data);
    setCategories((prev) => mergeCategories(prev, [data]));
    return data;
  }

  async function updateCategory(
    id: number,
    input: { name?: string; description?: string | null; costBehavior?: ExpenseCostBehavior },
  ) {
    const { data } = await api.patch<ExpenseCategory>(`/records/categories/${id}`, { ...input, ...(input.costBehavior === "UNCLASSIFIED" ? { costBehaviorSetBy: "owner" } : {}) });
    if (activeProfileId.current === selected?.id) setCategories((prev) => prev.map((c) => (c.id === id ? data : c)));
    return data;
  }

  return (
    <ExpenseCategoryContext.Provider value={{
      categories: loadedProfileId === selected?.id ? categories : [], loading,
      loadingError: loadFailure && loadFailure.profileId === selected?.id ? loadFailure.message : null,
      createCategory, updateCategory, acceptCategoryProposal, refresh,
      recentCategoryIds: selected ? recentByProfile[selected.id] ?? [] : [],
      rememberCategory: (id) => {
        if (!selected || !categories.some((category) => category.id === id)) return;
        setRecentByProfile((previous) => ({ ...previous, [selected.id]: [id, ...(previous[selected.id] ?? []).filter((recent) => recent !== id)].slice(0, 5) }));
      },
    }}>
      {children}
    </ExpenseCategoryContext.Provider>
  );
}

export function useExpenseCategories() {
  const ctx = useContext(ExpenseCategoryContext);
  if (!ctx) {
    throw new Error("useExpenseCategories must be used within an ExpenseCategoryProvider");
  }
  return ctx;
}
