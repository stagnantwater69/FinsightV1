import type { ViewStyle } from "react-native";
import type { Palette } from "./palette";
import { layeredShadowStyle } from "./shadow";
import { radius, space } from "./tokens";

/**
 * The card plane without its padding: surface, radius, hairline edge with a
 * brighter top edge, and the layered shadow. Screen-level cards that cannot
 * use <Card> (a pressable, a clipped list group) spread this instead.
 */
export function cardSurface(t: Palette, cornerRadius: number = radius.xl): ViewStyle {
  return {
    backgroundColor: t.surface,
    borderRadius: cornerRadius,
    borderWidth: 1,
    borderColor: t.cardEdge,
    // The lit top edge is an inner line, so it follows the corner radius instead of ending in a hard joint.
    boxShadow: `${layeredShadowStyle(t.shadow, t.shadowStrength).boxShadow}, inset 0px 1px 0px ${t.cardHighlight}`,
  };
}

/** One item in a list of cards (a record, a review flag, a repeating payment). */
export function listCard(t: Palette): ViewStyle {
  return { ...cardSurface(t, radius.lg), paddingVertical: space.lg, paddingHorizontal: space.lg };
}
