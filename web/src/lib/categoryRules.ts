import { api } from "./api";
import type { CategoryRule } from "./types";

const PATH = "/records/categories/rules";

export async function listCategoryRules(businessProfileId: number): Promise<CategoryRule[]> {
  const { data } = await api.get<CategoryRule[]>(PATH, { params: { businessProfileId } });
  return data;
}

/** Saves rules; one for the same item or shop replaces the old one. */
export async function saveCategoryRules(
  businessProfileId: number,
  rules: (
    { kind: "item" | "vendor"; text: string; categoryId: number } |
    { kind: "itemVendor"; text: string; vendor: string; categoryId: number }
  )[],
): Promise<CategoryRule[]> {
  const { data } = await api.post<CategoryRule[]>(PATH, { businessProfileId, rules });
  return data;
}

export async function deleteCategoryRule(businessProfileId: number, id: number): Promise<void> {
  await api.delete(`${PATH}/${id}`, { params: { businessProfileId } });
}
