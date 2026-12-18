import { useEffect, useRef, useState } from "react";
import { useExpenseCategories } from "../context/ExpenseCategoryContext";
import { api } from "../lib/api";
import { saveCategoryRules } from "../lib/categoryRules";
import type { CategorySuggestionResult } from "../lib/types";

interface Input {
  scope: string;
  businessProfileId?: number;
  enabled: boolean;
  submitting: boolean;
  description: string;
  vendor: string;
  manualCategoryId: number | "";
  setCategoryId: (value: number | "") => void;
}

type Reply = { key: string; result: CategorySuggestionResult };
type FilingRule = {
  scope: string;
  profileId: number;
  entry: { kind: "itemVendor"; text: string; vendor: string; categoryId: number };
};

export function useAutomaticCategory(input: Input) {
  const { scope, businessProfileId, enabled, submitting, manualCategoryId } = input;
  const { categories: allCategories } = useExpenseCategories();
  const categories = allCategories.filter((category) =>
    category.businessProfileId === undefined || category.businessProfileId === businessProfileId);
  const description = input.description.trim();
  const vendor = input.vendor.trim();
  const key = JSON.stringify([scope, businessProfileId, description, vendor]);
  const [reply, setReply] = useState<Reply | null>(null);
  const [overriddenKey, setOverriddenKey] = useState<string | null>(null);
  const overridden = overriddenKey === key;
  useEffect(() => { setOverriddenKey(null); }, [key]);
  const pickerFocused = useRef(false);
  const deferred = useRef<Reply | null>(null);
  const [consent, setConsent] = useState<string | null>(null);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [failedRule, setFailedRule] = useState<FilingRule | null>(null);
  const retry = failedRule?.scope === scope ? failedRule : null;
  const active = enabled && !retry;

  useEffect(() => {
    pickerFocused.current = false;
    setFailedRule(null);
  }, [scope]);

  useEffect(() => {
    if (!active || !businessProfileId || !description) {
      setReply(null);
      return;
    }
    if (submitting || overridden || reply?.key === key) return;
    setReply(null);
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await api.post<CategorySuggestionResult>("/ai/suggest-category", {
          businessProfileId, description, ...(vendor ? { vendor } : {}),
          includeReviewChoices: true, mode: "automatic",
        }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const next = { key, result: data };
        if (pickerFocused.current) deferred.current = next;
        else setReply(next);
      } catch {
        // Manual entry remains available even when the lookup fails.
      }
    }, 500);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      deferred.current = null;
    };
  }, [active, businessProfileId, description, vendor, key, submitting, overridden, reply?.key]);

  function choose(value: number | "") {
    deferred.current = null;
    setOverriddenKey(key);
    input.setCategoryId(value);
  }

  function onPickerBlur() {
    pickerFocused.current = false;
    if (deferred.current?.key === key) setReply(deferred.current);
    deferred.current = null;
  }

  const result = active && reply?.key === key ? reply.result : null;
  const suggestion = result?.suggestion;
  const byId = new Map(categories.map((category) => [category.id, category]));
  const candidates = [suggestion, ...(result?.alternatives ?? suggestion?.alternatives ?? [])];
  const choices = candidates.flatMap((choice, index) => {
    if (!choice || candidates.findIndex((candidate) => candidate?.categoryId === choice.categoryId) !== index) return [];
    const category = byId.get(choice.categoryId);
    return category ? [{ ...category, reason: choice.reason }] : [];
  }).slice(0, 3);

  // A manual choice or restored draft always takes priority, including during a late reply.
  const automatic = !overridden && result?.decision === "autoSelect" && !result.clarification && !result.proposal && suggestion && suggestion.source !== "ai"
    ? byId.get(suggestion.categoryId) : undefined;
  const categoryId = manualCategoryId || automatic?.id || ("" as const);
  const selected = categoryId ? byId.get(categoryId) : undefined;
  const ruleCategory = vendor && selected && selected.id === result?.ruleOffer?.categoryId ? selected : null;
  const consentKey = ruleCategory ? JSON.stringify([key, ruleCategory.id]) : null;
  useEffect(() => { setConsent(null); }, [consentKey]);
  const checked = consentKey !== null && consentKey === consent;

  async function saveRuleAfterExpense() {
    const rule: FilingRule | null = retry ?? (businessProfileId && checked && ruleCategory ? {
      profileId: businessProfileId, scope,
      entry: { kind: "itemVendor", text: description, vendor, categoryId: ruleCategory.id },
    } : null);
    if (!rule) return true;
    try {
      await saveCategoryRules(rule.profileId, [rule.entry]);
      return true;
    } catch {
      if (currentScope.current === rule.scope) setFailedRule(rule);
      return false;
    }
  }

  return {
    key, result, categories, categoryId, choices, description, vendor, checked, ruleCategory, choose, overridden,
    validCategoryId: selected?.id ?? ("" as const),
    automatic: !manualCategoryId ? automatic : undefined,
    onConsent: (next: boolean) => setConsent(next ? consentKey : null),
    onPickerFocus: () => { pickerFocused.current = true; },
    onPickerBlur,
    saveRuleAfterExpense,
    needsRuleRetry: !!retry,
  };
}
