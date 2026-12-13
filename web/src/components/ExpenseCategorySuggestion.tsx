import { useEffect, useId, useRef, useState } from "react";
import { api } from "../lib/api";
import { saveCategoryRules } from "../lib/categoryRules";
import { getErrorMessage } from "../lib/errors";
import type { CategorySuggestion, CategorySuggestionResult } from "../lib/types";
import { Button } from "./Button";

interface Props {
  businessProfileId: number;
  description: string;
  vendor: string;
  categoryId: number | "";
  onApply: (categoryId: number) => void;
}

export function ExpenseCategorySuggestion(props: Props) {
  const description = props.description.trim();
  const vendor = props.vendor.trim();
  if (!description) return null;
  return (
    <SuggestionAction
      key={JSON.stringify([props.businessProfileId, description, vendor])}
      {...props}
      description={description}
      vendor={vendor}
    />
  );
}

function suggestionReason(suggestion: CategorySuggestion, vendor: string): string {
  if (suggestion.reason) return suggestion.reason;
  if (suggestion.source === "rule") return "From a filing rule you set.";
  if (suggestion.source === "history") return "Based on how you filed this item before.";
  return vendor ? "Based on the description and vendor." : "Based on the description.";
}

function SuggestionAction({ businessProfileId, description, vendor, categoryId, onApply }: Props) {
  const alternativesLabelId = useId();
  const request = useRef<AbortController | null>(null);
  const [result, setResult] = useState<CategorySuggestionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [ruleStatus, setRuleStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [ruleError, setRuleError] = useState<string | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function suggest() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(false);
    setResult(null);
    setRuleError(null);
    try {
      const { data } = await api.post<CategorySuggestionResult>("/ai/suggest-category", {
        businessProfileId,
        description,
        ...(vendor ? { vendor } : {}),
        includeReviewChoices: true,
      }, { signal: controller.signal });
      if (!controller.signal.aborted) setResult(data);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const suggestion = result?.suggestion;
  const alternatives = result?.alternatives ?? suggestion?.alternatives ?? [];
  const alternativesLabel = result?.clarification === "purchasePurpose"
    ? "What was this purchase for?"
    : suggestion ? "Other possible categories" : "Categories to consider";
  const offeredRule = result?.ruleOffer;
  const rule = vendor && (categoryId === "" || categoryId === offeredRule?.categoryId) ? offeredRule : undefined;

  async function saveRule() {
    if (!rule || ruleStatus !== "idle") return;
    setRuleStatus("saving");
    setRuleError(null);
    try {
      await saveCategoryRules(businessProfileId, [{ kind: "itemVendor", text: description, vendor, categoryId: rule.categoryId }]);
      setRuleStatus("saved");
    } catch (err) {
      setRuleError(getErrorMessage(err));
      setRuleStatus("idle");
    }
  }

  return (
    <div className="space-y-2 text-sm text-ink-700">
      <Button type="button" variant="secondary" onClick={() => void suggest()} disabled={loading || ruleStatus === "saving"}>
        {loading ? "Finding a category…" : "Suggest a category"}
      </Button>
      <div aria-live="polite" className="space-y-2">
        {suggestion ? (
          <div className="space-y-1">
            <p className="[overflow-wrap:anywhere]"><span className="text-ink-600">Suggested category</span> <strong>{suggestion.categoryName}</strong></p>
            <p className="text-xs text-ink-500">{suggestionReason(suggestion, vendor)}</p>
            {suggestion.categoryId === categoryId ? <p className="text-xs text-ink-500">Matches your selected category.</p> : (
              <Button type="button" variant="secondary" size="sm" onClick={() => onApply(suggestion.categoryId)}>
                Apply suggestion
              </Button>
            )}
          </div>
        ) : null}
        {alternatives.length ? (
          <div role="group" aria-labelledby={alternativesLabelId}>
            <p id={alternativesLabelId} className="text-xs font-semibold text-ink-600">{alternativesLabel}</p>
            <ul className="mt-1 divide-y divide-paper-200">
              {alternatives.map((choice) => (
                <li key={choice.categoryId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <p className="font-semibold text-ink-900">{choice.categoryName}</p>
                    <p className="text-xs text-ink-500">{choice.reason}</p>
                  </div>
                  <Button type="button" variant="ghost" size="sm" className="max-w-full [overflow-wrap:anywhere]" disabled={choice.categoryId === categoryId} onClick={() => onApply(choice.categoryId)}>
                    {choice.categoryId === categoryId ? "Selected" : `Use ${choice.categoryName}`}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {error ? <p className="text-xs text-ink-500">Suggestions are unavailable. Choose a category above.</p> :
          result && !suggestion && !alternatives.length ? <p className="text-xs text-ink-500">No clear match. Choose a category above.</p> : null}
        {ruleStatus === "saved" ? <p className="text-xs text-ink-600">Filing rule saved.</p> : rule ? (
          <div className="space-y-1 border-t border-paper-200 pt-2">
            <p className="[overflow-wrap:anywhere]">Always file {description} from {vendor} under {rule.categoryName}?</p>
            <Button type="button" variant="secondary" size="sm" disabled={ruleStatus === "saving"} onClick={() => void saveRule()}>
              {ruleStatus === "saving" ? "Saving rule…" : "Save filing rule"}
            </Button>
            {ruleError ? <p className="text-xs text-tone-danger">{ruleError}</p> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
