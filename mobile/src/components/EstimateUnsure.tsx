import { useState } from "react";
import { View } from "react-native";
import { Button, Checkbox, T } from "./ui";
import { useTheme } from "../context/ThemeContext";
import { isVeryLowEstimate, type BusinessProfileDraft } from "../lib/businessProfileDraft";
import { space, typeScale } from "../theme/tokens";

/**
 * Sits under the monthly expense estimate on the business form and in setup:
 * "I'm not sure yet", and a one-time question when the number is very low.
 * Keeping a low number never changes it. Same wording as web BusinessFields.
 */
export function EstimateUnsure({
  draft,
  onUnsureChange,
  disabled = false,
}: {
  draft: BusinessProfileDraft;
  onUnsureChange: (unsure: boolean) => void;
  disabled?: boolean;
}) {
  const t = useTheme();
  const [keptLow, setKeptLow] = useState<string | null>(null);
  return (
    <View>
      <Checkbox
        label="I'm not sure yet"
        checked={draft.expensesUnsure}
        onChange={(next) => { if (!disabled) onUnsureChange(next); }}
      />
      {isVeryLowEstimate(draft) && keptLow !== draft.expectedMonthlyExpenses ? (
        <View accessibilityLiveRegion="polite" style={{ marginTop: -space.sm, marginBottom: space.md, gap: space.xs }}>
          <T style={{ fontSize: typeScale.bodySm, color: t.statusText.warning }}>
            {"That's very low for rent, stock, wages and bills in a month. Keep it?"}
          </T>
          <Button title="Keep it" variant="ghost" onPress={() => setKeptLow(draft.expectedMonthlyExpenses)} />
        </View>
      ) : null}
    </View>
  );
}
