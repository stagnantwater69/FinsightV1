import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { T } from "../../../components/ui";
import { font, space, typeScale } from "../../../theme/tokens";
import { useTheme } from "../../../context/ThemeContext";

/**
 * One answer to "what is this difference".
 *
 * A single decision with mutually exclusive answers, so it behaves as a radio
 * for assistive tech rather than as three unrelated buttons. Drawn as divided
 * radio rows, not a card per answer: three nested boxes inside the summary
 * card read as three more things to check rather than one question.
 */
export function GapOption({
  selected,
  onPress,
  title,
  detail,
  children,
}: {
  selected: boolean;
  onPress: () => void;
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  const t = useTheme();
  const { brand, ink, border } = t;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={`${title}. ${detail}`}
      accessibilityState={{ selected, checked: selected }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "flex-start",
        gap: space.md,
        borderTopWidth: 1,
        borderTopColor: border,
        paddingVertical: space.md,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Ionicons name={selected ? "radio-button-on" : "radio-button-off"} size={20} color={selected ? brand[700] : ink[500]} style={{ marginTop: 1 }} accessible={false} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T style={{ fontSize: typeScale.bodySm, color: ink[900], fontFamily: selected ? font.sansSemibold : font.sansMedium }}>{title}</T>
        <T variant="caption" style={{ marginTop: 2 }}>{detail}</T>
        {children}
      </View>
    </Pressable>
  );
}
