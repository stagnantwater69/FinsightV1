import { useEffect, useState } from "react";
import { Keyboard, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { barAreaHeight } from "../../../components/floatingTabBarLayout";
import { space } from "../../../theme/tokens";

/**
 * Bottom padding for an Import CSV footer. The floating tab bar stays on this
 * screen, so the footer clears it; while the keyboard is up the bar is hidden
 * (Android) or under the keyboard (iOS) and CsvKeyboardFrame already lifts the
 * footer, so only the safe-area padding stays.
 */
export function useCsvFooterPadding(): number {
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const [keyboardOpen, setKeyboardOpen] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setKeyboardOpen(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return keyboardOpen ? Math.max(insets.bottom, space.md) : barAreaHeight(insets.bottom, fontScale);
}
