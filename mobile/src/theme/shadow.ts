import { Platform, processColor, type ViewStyle } from "react-native";

type ShadowOptions = {
  color: string;
  opacity: number;
  offsetY: number;
  blurRadius: number;
  elevation: number;
  offsetX?: number;
};

function rgbaFor(color: string, opacity: number): string {
  const normalized = processColor(color);
  return typeof normalized === "number"
    ? `rgba(${(normalized >>> 16) & 255}, ${(normalized >>> 8) & 255}, ${normalized & 255}, ${((normalized >>> 24) / 255) * opacity})`
    : color;
}

/**
 * A tight contact shadow under a wide soft one, the layered depth cards use.
 * React Native 0.88 draws `boxShadow` natively (New Architecture), so one
 * string serves every platform.
 */
export function layeredShadowStyle(color: string, strength: number): ViewStyle {
  const contact = rgbaFor(color, 0.04 * strength);
  const mid = rgbaFor(color, 0.04 * strength);
  const ambient = rgbaFor(color, 0.08 * strength);
  return { boxShadow: `0px 1px 2px ${contact}, 0px 4px 12px -2px ${mid}, 0px 18px 40px -12px ${ambient}` };
}

export function shadowStyle({ color, opacity, offsetX = 0, offsetY, blurRadius, elevation }: ShadowOptions): ViewStyle {
  if (Platform.OS === "web") {
    return { boxShadow: `${offsetX}px ${offsetY}px ${blurRadius}px ${rgbaFor(color, opacity)}` };
  }

  return {
    shadowColor: color,
    shadowOpacity: opacity,
    shadowOffset: { width: offsetX, height: offsetY },
    shadowRadius: blurRadius,
    elevation,
  };
}
