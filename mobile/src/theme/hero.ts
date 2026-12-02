import { useTheme } from "../context/ThemeContext";

/**
 * The deep-green "coach" panel used at the top of Home, Recovery,
 * Expenses, Spending Impact and More. Fixed in both themes, for the same
 * reason web's RecoveryHero and the mobile `brandSolid` chrome are: a brand
 * surface that flips with the theme stops reading as the brand. Everything
 * drawn on it therefore uses these fixed inks too.
 */
export interface HeroPalette {
  from: string; mid: string; to: string; ink: string; muted: string; soft: string; amber: string;
  bubble: string; bubbleInk: string; bubbleAccent: string; wash: string; washStrong: string; hairline: string;
  inFill: string; outFill: string; goodInk: string; badInk: string; amberWash: string; series: readonly string[];
}

export const HERO: HeroPalette = {
  // Forest green into near-black green. The lightest stop still holds white
  // at 9.7:1, lime at 6.2:1 and `muted` at 4.8:1 (WCAG AA body text).
  from: "#1f4d30",
  mid: "#12321f",
  to: "#0a1a11",
  ink: "#ffffff",
  muted: "#b3b7b3",
  soft: "#d0d3d0",
  amber: "#fbd894",
  /** Fin's speech bubble is white on the panel; its text is the light theme's ink. */
  bubble: "#ffffff",
  bubbleInk: "#141514",
  /** Highlighted words inside the bubble: the light theme's brand text, since the bubble is always white. */
  bubbleAccent: "#3f7a0e",
  /** Translucent fills for chips and tiles that sit on the panel. */
  wash: "rgba(255,255,255,0.08)",
  washStrong: "rgba(255,255,255,0.14)",
  hairline: "rgba(255,255,255,0.12)",
  /** Money in / money out bars, and good / bad figures, on the panel. */
  inFill: "#9be15a",
  outFill: "#f2827a",
  goodInk: "#c3f27a",
  badInk: "#f8b4b4",
  amberWash: "rgba(245,165,36,0.2)",
  /** Category slices drawn on the panel (largest first); the last is "Others". */
  series: ["#9be15a", "#f5a524", "#8aa6f0", "#e79ac3", "#b0bbbe"],
};

/**
 * The same panel in Light: a lime wash with dark ink, so the top of Home,
 * Recovery, Expenses and More sits with the light page instead of as a
 * near-black block on it. Dark mode keeps HERO, drawn on its plain dark card.
 * The wash is a step lighter than the + button's lime (#9be15a), so the two
 * read as related without matching. Inks hold AA on the deepest stop
 * (#aee46f): ink 12.3:1, muted 5.6:1, amber 4.8:1, bad 5.3:1, good 5.2:1.
 */
export const LIGHT_HERO: HeroPalette = {
  from: "#aee46f",
  mid: "#c3ec8c",
  to: "#dcf4b8",
  ink: "#141514",
  muted: "#4a504a",
  soft: "#3a3f3a",
  amber: "#7a4f00",
  bubble: "#ffffff",
  bubbleInk: "#141514",
  bubbleAccent: "#3f7a0e",
  wash: "rgba(35,71,7,0.07)",
  washStrong: "rgba(35,71,7,0.12)",
  hairline: "rgba(35,71,7,0.14)",
  // Lime would vanish on a lime wash, so the bars and good figures go a step deeper.
  inFill: "#4a8a16",
  outFill: "#d04a42",
  goodInk: "#2f5e08",
  badInk: "#9f1f15",
  amberWash: "rgba(245,165,36,0.2)",
  series: ["#4a8a16", "#d98a0b", "#4f6fd1", "#c45d95", "#8a949a"],
};

/** The panel's inks for the painted theme. */
export function useHero(): HeroPalette {
  return useTheme().mode === "light" ? LIGHT_HERO : HERO;
}
