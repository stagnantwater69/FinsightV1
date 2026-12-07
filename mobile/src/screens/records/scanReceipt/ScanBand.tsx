import Ionicons from "@expo/vector-icons/Ionicons";
import { View } from "react-native";
import { T } from "../../../components/ui";
import { BAND_COPY, type scanConfidenceBand } from "../../../lib/confidenceBands";
import { font, space, typeScale } from "../../../theme/tokens";
import { useTheme } from "../../../context/ThemeContext";
import { ResultDetails } from "../../../components/ResultDetails";

/**
 * How much of this reading the owner should distrust, said in words.
 *
 * WHAT IT REPLACES: "Reading confidence 87%", which is not a sentence anyone
 * can act on — 87 of what, out of what, and is that good? It was tesseract's
 * mean per-word certainty for the page, a property of the ENGINE rather than a
 * probability that the total is right, and owners read it as the latter. The
 * band says what to DO instead; the number survives only where it is evidence
 * (an item's own reading), never as the headline.
 *
 * The mapping is lib/confidenceBands.ts, shared with the website and pinned
 * against it by tests/webParity.test.ts — the same receipt must not be called
 * clear on a laptop and suspect on a phone.
 *
 * A line inside the photo card, not a card of its own: as a bordered green
 * card beside the amber "Check before saving" card it read as a verdict
 * competing with the warnings, when it only grades how well the photo read.
 */
export function ScanBand({ band, fields }: { band: ReturnType<typeof scanConfidenceBand>; fields: string[] }) {
  const t = useTheme();
  const copy = BAND_COPY[band];
  const tint = t.statusText[copy.tone];
  return (
    <View style={{ marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: t.border }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        {/* A glyph and words as well as the tint — never colour alone. */}
        <Ionicons name={band === "clear" ? "checkmark-circle-outline" : "warning-outline"} size={18} color={tint} accessibilityElementsHidden importantForAccessibility="no" />
        <T
          accessibilityRole="header"
          style={{ flex: 1, fontSize: typeScale.label, color: t.textSecondary }}
        >
          Reading: <T style={{ fontSize: typeScale.label, color: tint, fontFamily: font.sansSemibold }}>{copy.label}</T>
        </T>
      </View>
      {fields.length > 0 ? (
        <T variant="caption" style={{ marginTop: space.xs }}>
          Worth checking first: {fields.join(", ")}.
        </T>
      ) : null}
      <ResultDetails label="reading confidence">
        <T variant="caption">{copy.detail}</T>
      </ResultDetails>
    </View>
  );
}
