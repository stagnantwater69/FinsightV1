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
  // Deep teal into near-black teal. The lightest stop still holds white
  // and `muted` at WCAG AA body-text contrast.
  from: "#14625a",
  mid: "#0f504b",
  to: "#052624",
  ink: "#ffffff",
  muted: "#a7e9dc",
  soft: "#d0d3d0",
  amber: "#fbd894",
  /** Fin's speech bubble is white on the panel; its text is the light theme's ink. */
  bubble: "#ffffff",
  bubbleInk: "#141514",
  /** Highlighted words inside the bubble: the light theme's brand text, since the bubble is always white. */
  bubbleAccent: "#0e655c",
  /** Translucent fills for chips and tiles that sit on the panel. */
  wash: "rgba(255,255,255,0.08)",
  washStrong: "rgba(255,255,255,0.14)",
  hairline: "rgba(255,255,255,0.12)",
  /** Money in / money out bars, and good / bad figures, on the panel. */
  inFill: "#2ec2ac",
  outFill: "#f2827a",
  goodInk: "#92eeda",
  badInk: "#f8b4b4",
  amberWash: "rgba(245,165,36,0.2)",
  /** Category slices drawn on the panel (largest first); the last is "Others". */
  series: ["#2ec2ac", "#f5a524", "#8aa6f0", "#e79ac3", "#b0bbbe"],
};

/**
 * The same panel in Classic (Auto): a fresh green gradient with white ink.
 * The lightest stop (#0f7a3a) still holds white at 5.4:1 and every light ink
 * below at AA, which is why it is deeper than a vivid #22c55e.
 */
export const LIGHT_HERO: HeroPalette = {
  from: "#0f7a3a",
  mid: "#0c6a33",
  to: "#09592b",
  ink: "#ffffff",
  muted: "#d7f5e2",
  soft: "#e9f8ee",
  amber: "#fff0c8",
  bubble: "#ffffff",
  bubbleInk: "#141514",
  bubbleAccent: "#11843f",
  wash: "rgba(255,255,255,0.12)",
  washStrong: "rgba(255,255,255,0.2)",
  hairline: "rgba(255,255,255,0.16)",
  inFill: "#8ff0b4",
  outFill: "#ffab9e",
  goodInk: "#d7f5e2",
  badInk: "#ffe6e1",
  amberWash: "rgba(245,165,36,0.22)",
  series: ["#8ff0b4", "#fbd894", "#b9c9f7", "#f5bfdc", "#d5dcd7"],
};

/** Web Dark: the panel is a plain charcoal card with neutral inks. */
export const MONO_DARK_HERO: HeroPalette = {
  ...HERO,
  muted: "#bebeb8",
  soft: "#d3d3cf",
  amber: "#f5b961",
  bubbleAccent: "#171714",
  inFill: "#e9e9e7",
  outFill: "#ff9c92",
  goodInk: "#7fd49b",
  badInk: "#ff9c92",
  series: ["#e9e9e7", "#f5a524", "#8aa6f0", "#e79ac3", "#80807a"],
};

/**
 * Light: the key panels take the + button's near-black, as Classic's take its
 * lime, with Dark's light inks on top.
 */
export const MONO_LIGHT_HERO: HeroPalette = {
  ...MONO_DARK_HERO,
  from: "#33332e",
  mid: "#1e1e1b",
  to: "#111110",
};

/** The panel's inks for the painted theme. */
export function useHero(): HeroPalette {
  const name = useTheme().name;
  return name === "classic" ? LIGHT_HERO : name === "light" ? MONO_LIGHT_HERO : MONO_DARK_HERO;
}
