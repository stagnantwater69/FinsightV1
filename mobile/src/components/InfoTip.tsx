import { useState, type ReactNode } from "react";
import { Pressable } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { InfoSheet } from "./InfoSheet";
import { TAP_FLOOR } from "./touchTarget";
import { useTheme } from "../context/ThemeContext";

/**
 * The (i) beside a figure or heading: opens the app's InfoSheet with a short
 * guide to what it is and how FinSight works it out. Same glyph, size and
 * sheet as the Available funds and Monthly target buttons on Home.
 *
 * `-margin` keeps the 44pt target without growing the row it sits in.
 */
export function InfoTip({
  title,
  label,
  color,
  children,
}: {
  title: string;
  /** What a screen reader announces for the (i). */
  label: string;
  /** Override for dark panels (Home's hero); defaults to muted ink. */
  color?: string;
  children: ReactNode;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => setOpen(true)}
        hitSlop={8}
        style={({ pressed }) => ({
          minHeight: TAP_FLOOR,
          minWidth: TAP_FLOOR,
          marginVertical: -12,
          alignItems: "center",
          justifyContent: "center",
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <Ionicons name="information-circle-outline" size={18} color={color ?? t.textMuted} />
      </Pressable>
      <InfoSheet visible={open} onClose={() => setOpen(false)} title={title}>
        {children}
      </InfoSheet>
    </>
  );
}
