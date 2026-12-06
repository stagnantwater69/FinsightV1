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
 * The same panel in Light: a light emerald/teal wash with dark ink, so the top
 * of Home, Recovery, Expenses and More sits with the light page instead of as
 * a near-black block on it. Dark mode keeps HERO, drawn on its plain dark card.
 * Lighter than the brand teal on purpose, so the panel stays calm behind the
 * figures and the lime buttons on it still stand out. Inks hold AA on the
 * deepest stop (#a6eadb).
 */
export const LIGHT_HERO: HeroPalette = {
  from: "#a6eadb",
  mid: "#c6f3e9",
  to: "#e4faf5",
  ink: "#141514",
  muted: "#4a504a",
  soft: "#3a3f3a",
  amber: "#7a4f00",
  bubble: "#ffffff",
  bubbleInk: "#141514",
  bubbleAccent: "#0e655c",
  wash: "rgba(15,66,63,0.07)",
  washStrong: "rgba(15,66,63,0.12)",
  hairline: "rgba(15,66,63,0.14)",
  // A light teal fill would vanish on the teal wash, so the bars and good figures go a step deeper.
  inFill: "#0d7f72",
  outFill: "#d04a42",
  goodInk: "#0e655c",
  badInk: "#9f1f15",
  amberWash: "rgba(245,165,36,0.2)",
  series: ["#0d7f72", "#d98a0b", "#4f6fd1", "#c45d95", "#8a949a"],
};

/** The panel's inks for the painted theme. */
export function useHero(): HeroPalette {
  return useTheme().mode === "light" ? LIGHT_HERO : HERO;
}
