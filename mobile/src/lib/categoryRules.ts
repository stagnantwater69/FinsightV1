import { api } from "./api";
import type { CategoryRule } from "./types";

const PATH = "/records/categories/rules";

export function listCategoryRules(businessProfileId: number, signal?: AbortSignal): Promise<CategoryRule[]> {
  return api.get<CategoryRule[]>(PATH, { businessProfileId }, signal);
}

export function saveCategoryRules(
  businessProfileId: number,
  rules: (
    | { kind: "item" | "vendor"; text: string; categoryId: number }
    | { kind: "itemVendor"; text: string; vendor: string; categoryId: number }
  )[],
): Promise<CategoryRule[]> {
  return api.post<CategoryRule[]>(PATH, { businessProfileId, rules });
}

export function deleteCategoryRule(businessProfileId: number, id: number): Promise<void> {
  return api.delete<void>(`${PATH}/${id}`, undefined, { query: { businessProfileId } });
}
