import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Button, T } from "./ui";
import { api } from "../lib/api";
import { saveCategoryRules } from "../lib/categoryRules";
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
}: Props) {
  const mounted = useRef(true);
  const request = useRef<AbortController | null>(null);
  const savingRule = useRef(false);
  const accepting = useRef(false);
  const selected = useRef(value);
  selected.current = value;
  const [acceptState, setAcceptState] = useState<"saving" | "failed" | null>(null);
  const creating = acceptState === "saving";
  const [busy, setBusy] = useState(false);
  const [offer, setOffer] = useState<CategorySuggestionResult | null>(null);
  const [failed, setFailed] = useState(false);
  const [ruleState, setRuleState] = useState<"saving" | "saved" | "failed" | null>(null);
  const suggestion = categories.some(({ id }) => id === offer?.suggestion?.categoryId) ? offer?.suggestion : null;
  const choices = (suggestion?.alternatives ?? offer?.alternatives ?? [])
    .filter(({ categoryId }) => categories.some(({ id }) => id === categoryId));
  const ruleOffer = categories.some(({ id }) => id === offer?.ruleOffer?.categoryId) ? offer?.ruleOffer : null;
  const proposal = onAcceptProposal ? offer?.proposal : undefined;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
    };
  }, []);

  async function suggest() {
    if (request.current || accepting.current || description.length < 3) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setAcceptState(null);
    setFailed(false);
    setOffer(null);
    try {
      const result = await api.post<CategorySuggestionResult>("/ai/suggest-category", {
        businessProfileId: businessId,
        description,
        ...(vendor ? { vendor } : {}),
        includeReviewChoices: true,
      }, controller.signal);
      if (!controller.signal.aborted) setOffer(result);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function accept() {
    if (!proposal || !onAcceptProposal || accepting.current || request.current || !mounted.current) return;
    accepting.current = true;
    setAcceptState("saving");
    try {
      const category = await onAcceptProposal(proposal.categoryKey);
      if (!mounted.current) return;
      if (category.businessProfileId !== businessId || !Number.isSafeInteger(category.id) || category.id <= 0) {
        throw new Error("Invalid category.");
      }
      setOffer(null);
      setAcceptState(null);
      if (selected.current === value) onApply(category.id);
    } catch {
      if (mounted.current) setAcceptState("failed");
    } finally {
      accepting.current = false;
    }
  }

  function applyExisting(id: number) {
    if (accepting.current) return;
    if (proposal) setOffer(null);
    onApply(id);
  }

  async function saveRule() {
    if (!ruleOffer || !vendor || savingRule.current) return;
    savingRule.current = true;
    setRuleState("saving");
    try {
      await saveCategoryRules(businessId, [{
        kind: "itemVendor",
        text: description,
        vendor,
        categoryId: ruleOffer.categoryId,
      }]);
      if (mounted.current) setRuleState("saved");
    } catch {
      if (mounted.current) setRuleState("failed");
    } finally {
      savingRule.current = false;
    }
  }

  return (
    <View style={{ marginBottom: space.md, gap: space.xs }}>
      <Button title="Suggest a category" variant="ghost" onPress={() => void suggest()} disabled={description.length < 3 || busy || creating} loading={busy} />
      {failed ? <T variant="caption" accessibilityLiveRegion="polite">Suggestion unavailable. You can choose a category.</T> : null}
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
              <Button title="Choose existing" variant="ghost" disabled={creating} onPress={() => { setOffer(null); onChooseExisting(); }} />
            ) : null}
            <Button title="Dismiss" variant="ghost" disabled={creating} onPress={() => setOffer(null)} />
          </View>
        </>
      ) : null}
      {suggestion ? (
        <>
          <T variant="label" accessibilityLiveRegion="polite">Suggested: {suggestion.categoryName}</T>
          {suggestion.reason ? <T variant="caption">{suggestion.reason}</T> : null}
          {suggestion.categoryId !== value ? (
            <Button title="Apply suggestion" variant="secondary" disabled={creating} onPress={() => applyExisting(suggestion.categoryId)} />
          ) : <T variant="caption">Matches your selected category.</T>}
        </>
      ) : choices.length > 0 ? (
        <T variant="label" accessibilityLiveRegion="polite">
          {offer?.clarification === "purchasePurpose" && choices.length > 1 ? "What was this purchase for?" : "Categories to consider"}
        </T>
      ) : offer && !proposal ? (
        <T variant="caption" accessibilityLiveRegion="polite">No clear match. Choose the category that fits best.</T>
      ) : null}
      {choices.map((choice) => (
        <View key={choice.categoryId}>
          <Button
            title={choice.categoryId === value ? `Selected: ${choice.categoryName}` : `Use ${choice.categoryName}`}
            variant="ghost"
            accessibilityLabel={`${choice.categoryId === value ? "Selected:" : "Use"} ${choice.categoryName}. ${choice.reason}`}
            disabled={creating || choice.categoryId === value}
            onPress={() => applyExisting(choice.categoryId)}
          />
          <T variant="caption">{choice.reason}</T>
        </View>
      ))}
      {ruleState === "saved" ? (
        <T variant="caption" accessibilityLiveRegion="polite">Filing rule saved.</T>
      ) : ruleOffer && vendor && (value === ruleOffer.categoryId || value === null) ? (
        <View style={{ marginTop: space.sm, gap: space.xs }}>
          <T variant="caption">For future expenses, file {description} from {vendor} under {ruleOffer.categoryName}.</T>
          <Button title="Save filing rule" variant="secondary" loading={ruleState === "saving"} onPress={() => void saveRule()} />
          {ruleState === "failed" ? <T variant="caption" accessibilityLiveRegion="polite">Couldn't save the filing rule. Try again.</T> : null}
        </View>
      ) : null}
    </View>
  );
}
