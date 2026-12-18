import { useEffect, useId, useRef, useState } from "react";
import { useExpenseCategories } from "../context/ExpenseCategoryContext";
import { getErrorMessage } from "../lib/errors";
import { Button } from "./Button";
import { Checkbox } from "./Field";
import { useToast } from "./Toast";
import type { useAutomaticCategory } from "./useAutomaticCategory";

interface Props {
  businessProfileId: number;
  field: ReturnType<typeof useAutomaticCategory>;
  onApply: (categoryId: number) => void;
  categoryFieldId: string;
  onAcceptingChange: (accepting: boolean) => void;
}

export function ExpenseCategorySuggestion({ businessProfileId, field, onApply, categoryFieldId, onAcceptingChange }: Props) {
  const { acceptCategoryProposal, loading, loadingError, rememberCategory } = useExpenseCategories();
  const toast = useToast();
  const { result, categories, categoryId, choices, description, vendor, automatic, ruleCategory } = field;
  const [dismissed, setDismissed] = useState(false);
  const proposal = !dismissed && !field.overridden && result?.proposal;
  const accepting = useRef(false);
  const selectedId = useRef(categoryId);
  selectedId.current = categoryId;
  const mounted = useRef(true);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const alternativesLabelId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (accepting.current) onAcceptingChange(false);
    };
  }, [onAcceptingChange]);

  function dismiss() {
    setDismissed(true);
    document.getElementById(categoryFieldId)?.focus();
  }

  async function acceptProposal() {
    if (!proposal || accepting.current) return;
    accepting.current = true;
    setCreating(true);
    onAcceptingChange(true);
    setCreateError(null);
    try {
      const category = await acceptCategoryProposal(businessProfileId, proposal.categoryKey);
      if (!mounted.current) return;
      setDismissed(true);
      if (selectedId.current === categoryId) {
        onApply(category.id);
        toast(`${category.name} selected`);
        document.getElementById(categoryFieldId)?.focus();
      }
    } catch (err) {
      if (mounted.current) setCreateError(getErrorMessage(err));
    } finally {
      accepting.current = false;
      if (mounted.current) {
        setCreating(false);
        onAcceptingChange(false);
      }
    }
  }

  const source = result?.suggestion?.source;
  const showChoices = !categoryId && choices.length >= 2;
  return (
    <div className="space-y-2 text-sm text-ink-700 [overflow-wrap:anywhere]">
      <div role="status" className="text-xs text-ink-600">
        {automatic ? (
          <p className="pt-2">
            <span className="sr-only">{automatic.name}. </span>
            {source === "rule" ? "From your filing rule" : source === "history" ? "Based on previous purchases" : "Suggested by FinSight"}
          </p>
        ) : null}
      </div>
      {showChoices ? (
        <div role="group" aria-labelledby={alternativesLabelId}>
          <p id={alternativesLabelId} className="text-xs font-semibold text-ink-600">
            {result?.clarification === "purchasePurpose" ? "What was this purchase for?" : "Categories to consider"}
          </p>
          <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {choices.slice(0, 2).map((choice) => (
              <button
                type="button"
                key={choice.id}
                disabled={creating}
                aria-label={`Use ${choice.name}${choice.kind === "personal" ? " (Personal)" : ""}`}
                aria-describedby={choice.reason ? `${alternativesLabelId}-${choice.id}` : undefined}
                className="min-h-11 rounded-lg border border-control-edge px-3 py-2 text-left hover:bg-paper-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                onClick={() => {
                  rememberCategory?.(choice.id);
                  onApply(choice.id);
                  dismiss();
                }}
              >
                <span className="block font-semibold text-ink-900">{choice.name}{choice.kind === "personal" ? " (Personal)" : ""}</span>
                {choice.reason ? <span id={`${alternativesLabelId}-${choice.id}`} className="block text-xs text-ink-600">{choice.reason}</span> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {proposal ? (
        <div className="space-y-2">
          <p><span className="text-ink-600">New category</span> <strong>{proposal.categoryName}</strong></p>
          <p className="text-xs text-ink-600">{proposal.reason}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" size="sm" disabled={creating || loading || !!loadingError} onClick={() => void acceptProposal()}>
              {creating ? "Creating category." : "Create & apply"}
            </Button>
            {categories.length > 0 ? (
              <Button type="button" variant="secondary" size="sm" disabled={creating || loading} onClick={dismiss}>
                Choose existing
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="sm" disabled={creating} onClick={dismiss}>Dismiss</Button>
          </div>
          {createError ? <p role="alert" className="text-sm text-tone-danger">{createError}</p> : null}
        </div>
      ) : null}
      {ruleCategory ? (
        <Checkbox
          label={`Always file ${description} from ${vendor} under ${ruleCategory.name}`}
          checked={field.checked}
          onChange={field.onConsent}
        />
      ) : null}
    </div>
  );
}

export function FilingRuleRetry({ retry, onDone }: { retry: () => Promise<boolean>; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function retryRule() {
    if (busy) return;
    setBusy(true);
    const saved = await retry();
    if (!mounted.current) return;
    if (saved) onDone();
    else setBusy(false);
  }
  return (
    <div className="space-y-3">
      <p role="alert" className="text-sm text-ink-800">Expense saved. Your filing rule couldn’t be saved.</p>
      <div className="flex gap-2">
        <Button type="button" disabled={busy} onClick={() => void retryRule()}>{busy ? "Saving rule…" : "Retry rule"}</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}
