import { View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { T } from "../../../components/ui";
import { font, radius, space } from "../../../theme/tokens";
import { useTheme } from "../../../context/ThemeContext";

const LABELS = ["Choose file", "Review", "Import"] as const;

/**
 * Where the owner is in the three steps.
 *
 * Bars rather than filled circles, matching SetupProgress — a fully-rounded
 * brand-filled shape is this app's SELECTION CHIP, and borrowing its look for
 * something that cannot be tapped is exactly the drift chipConsistency exists
 * to stop.
 */
export function ImportSteps({ current }: { current: 0 | 1 | 2 }) {
  const t = useTheme();
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`Step ${current + 1} of 3 · ${LABELS[current]}`}
      accessibilityValue={{ min: 1, max: 3, now: current + 1 }}
      style={{ flexDirection: "row", gap: space.sm, marginBottom: space.sm }}
    >
      {LABELS.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <View key={label} style={{ flex: 1, minWidth: 0, gap: 6 }}>
            <View style={{ height: 4, borderRadius: radius.sm, backgroundColor: i <= current ? t.brandSolid : t.border }} />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              {done ? <Ionicons name="checkmark" size={14} color={t.brandText} accessible={false} /> : null}
              <T variant="caption" numberOfLines={1} style={{ flexShrink: 1, color: active ? t.textPrimary : done ? t.brandText : t.textMuted, fontFamily: active ? font.sansSemibold : undefined }}>{label}</T>
            </View>
          </View>
        );
      })}
    </View>
  );
}
