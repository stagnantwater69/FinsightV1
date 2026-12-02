import { useRef, useState } from "react";
import { Dimensions, type ViewInstance } from "react-native";
import * as haptics from "./haptics";
import { space } from "../theme/tokens";

/** Roughly a menu's height, to decide whether it fits under what was pressed. */
const MENU_HEIGHT = 160;

/** Long-press menu placement, measured from the pressed message. */
export function useMessageMenu() {
  const anchor = useRef<ViewInstance>(null);
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const open = () => {
    haptics.tapped();
    anchor.current?.measureInWindow((x, y, width, height) => {
      const window = Dimensions.get("window");
      const below = y + height + space.sm;
      // Under the message, or above it when the composer would cover the menu.
      const top = below + MENU_HEIGHT > window.height - space.xxl ? Math.max(space.xxl, y - MENU_HEIGHT - space.sm) : below;
      setAt({ top, right: Math.max(space.lg, window.width - (x + width)) });
    });
  };
  return { anchor, at, open, close: () => setAt(null) };
}
