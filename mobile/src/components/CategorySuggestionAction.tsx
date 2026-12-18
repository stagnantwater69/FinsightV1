import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { InfoTip } from "./InfoTip";
import { Button, Checkbox, T } from "./ui";
import { api } from "../lib/api";
import { FIELD_LIMITS } from "../lib/fieldLimits";
import type { CategorySuggestionResult, ExpenseCategory } from "../lib/types";
import { space } from "../theme/tokens";

interface Props {
  businessId: number;
  description: string;
  vendor?: string;
  categories: ExpenseCategory[];
  value: number | null;
  onApply: (categoryId: number) => void;
  onAutoSelect?: (id: number) => void;
  onSuggestionsChange?: (ids: number[]) => void;
  automaticId?: number | null;
  pickerOpen?: boolean;
  ruleChecked?: boolean;
  onRuleChange?: (checked: boolean) => void;
  onAcceptProposal?: (categoryKey: string) => Promise<ExpenseCategory>;
  onChooseExisting?: () => void;
}

export function CategorySuggestionAction(props: Props) {
  const description = props.description.trim().slice(0, FIELD_LIMITS.recordDescription);
  const vendor = props.vendor?.trim().slice(0, FIELD_LIMITS.vendor);
  return (
    <CategorySuggestionForInput
      key={JSON.stringify([props.businessId, description, vendor])}
      {...props}
      description={description}
      vendor={vendor}
    />
  );
}

function CategorySuggestionForInput({
  businessId, description, vendor, categories, value, onApply, onAcceptProposal, onChooseExisting,
  onAutoSelect, onSuggestionsChange, automaticId, pickerOpen, ruleChecked, onRuleChange,
}: Props) {
  const mounted = useRef(true);
  const accepting = useRef(false);
  const selected = useRef(value);
  selected.current = value;
  const initialChoice = useRef(value);
  const published = useRef(false);
  const [acceptState, setAcceptState] = useState<"saving" | "failed" | null>(null);
  const creating = acceptState === "saving";
  const [result, setResult] = useState<CategorySuggestionResult | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    mounted.current = true;
    if (!description) return () => { mounted.current = false; };
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await api.post<CategorySuggestionResult>("/ai/suggest-category", {
          businessProfileId: businessId,
          description,
          ...(vendor ? { vendor } : {}),
          includeReviewChoices: true,
          mode: "automatic",
        }, controller.signal);
        if (!controller.signal.aborted) setResult(response);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }, 500);
    return () => {
      mounted.current = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [businessId, description, vendor]);

  const [offer, setOffer] = useState<CategorySuggestionResult | null>(null);
  useEffect(() => {
    // Keep the open picker stable and give an intervening manual choice priority.
    if (!result || pickerOpen || published.current) return;
    published.current = true;
    if (initialChoice.current !== value) return;
    const valid = new Set(categories.filter((c) => c.businessProfileId === businessId).map((c) => c.id));
    const pick = result.suggestion;
    const alternatives = pick?.alternatives ?? result.alternatives ?? [];
    const ranked = [...(pick ? [pick.categoryId] : []), ...alternatives.map((entry) => entry.categoryId)];
    onSuggestionsChange?.([...new Set(ranked.filter((id) => valid.has(id)))].slice(0, 3));
    setOffer(result);
    if (value === null && result.decision === "autoSelect" && !result.clarification && !result.proposal &&
        pick && pick.source !== "ai" && valid.has(pick.categoryId)) {
      onAutoSelect?.(pick.categoryId);
    }
  }, [businessId, categories, onAutoSelect, onSuggestionsChange, pickerOpen, result, value]);

  const current = categories.filter((c) => c.businessProfileId === businessId);
  const suggestion = current.find((c) => c.id === offer?.suggestion?.categoryId);
  const ranked = [
    ...(offer?.suggestion ? [offer.suggestion] : []),
    ...(offer?.suggestion?.alternatives ?? offer?.alternatives ?? []),
  ];
  const choices = ranked
    .flatMap((choice) => {
      const category = current.find((c) => c.id === choice.categoryId);
      if (!category) return [];
      const name = category.kind === "personal" ? `${category.name} (Personal)` : category.name;
      return [{ categoryId: category.id, categoryName: name, reason: choice.reason || category.description }];
    }).filter((choice, index, all) => all.findIndex((c) => c.categoryId === choice.categoryId) === index).slice(0, 2);
  const showChoices = value === null && choices.length === 2 && offer?.decision !== "autoSelect";
  const ruleCategory = current.find((c) => c.id === offer?.ruleOffer?.categoryId && c.id === value);
  const proposal = onAcceptProposal && !dismissed && value === initialChoice.current ? offer?.proposal : undefined;

  async function accept() {
    if (!proposal || !onAcceptProposal || accepting.current || !mounted.current) return;
    accepting.current = true;
    setAcceptState("saving");
    try {
      const category = await onAcceptProposal(proposal.categoryKey);
      if (!mounted.current) return;
      if (category.businessProfileId !== businessId || !Number.isSafeInteger(category.id) || category.id <= 0) {
        throw new Error("Invalid category.");
      }
      setDismissed(true);
      setAcceptState(null);
      if (selected.current === value) onApply(category.id);
    } catch {
      if (mounted.current) setAcceptState("failed");
    } finally {
      accepting.current = false;
    }
  }

  const automatic = suggestion && value === suggestion.id && automaticId === value;
  const showRule = ruleCategory && vendor && onRuleChange;
  if (!automatic && !showRule && !proposal && !showChoices && !(failed && !value)) return null;

  return (
    <View style={{ marginBottom: space.md, gap: space.xs }}>
      {failed && !value ? <T variant="caption" accessibilityLiveRegion="polite">Suggestion unavailable. You can choose a category.</T> : null}
      {automatic ? (
        <View style={{ flexDirection: "row", gap: space.xs, alignItems: "center" }}>
          <T variant="caption" style={{ flexShrink: 1 }} accessibilityLiveRegion="polite" accessibilityLabel={`${suggestion.name} selected`}>
            {offer?.suggestion?.source === "rule" ? "From your filing rule" : offer?.suggestion?.source === "history" ? "Based on previous purchases" : "Suggested by FinSight"}
          </T>
          {offer?.suggestion?.reason?.trim() ? (
            <InfoTip label={`Why was ${suggestion.name} selected?`} title={`Why ${suggestion.name}?`}>
              <T>{offer.suggestion.reason}</T>
            </InfoTip>
          ) : null}
        </View>
      ) : null}
      {proposal ? (
        <>
          <T variant="label" accessibilityLiveRegion="polite">New category: {proposal.categoryName}</T>
          <T variant="caption">{proposal.reason}</T>
          <Button title="Create & apply" variant="secondary" onPress={() => void accept()} loading={creating} />
          {acceptState === "failed" ? (
            <T variant="caption" accessibilityLiveRegion="polite">Couldn't apply this category. Try again or choose another category.</T>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
            {categories.length > 0 && onChooseExisting ? (
              <Button title="Choose existing" variant="ghost" disabled={creating} onPress={() => { setDismissed(true); onChooseExisting(); }} />
            ) : null}
            <Button title="Dismiss" variant="ghost" disabled={creating} onPress={() => setDismissed(true)} />
          </View>
        </>
      ) : null}
      {showChoices ? (
        <T variant="label" accessibilityLiveRegion="polite">
          {offer?.clarification === "purchasePurpose" ? "What was this purchase for?" : "Categories to consider"}
        </T>
      ) : null}
      {showChoices && choices.map((choice) => (
        <View key={choice.categoryId}>
          <Button
            title={choice.categoryName}
            variant="ghost"
            accessibilityLabel={`Use ${choice.categoryName}${choice.reason ? `. ${choice.reason}` : ""}`}
            disabled={creating}
            onPress={() => onApply(choice.categoryId)}
          />
          {choice.reason ? <T variant="caption">{choice.reason}</T> : null}
        </View>
      ))}
      {showRule ? (
        <Checkbox
          label={`Always file ${description} from ${vendor} under ${ruleCategory.name}`}
          checked={!!ruleChecked}
          onChange={onRuleChange}
        />
      ) : null}
    </View>
  );
}
