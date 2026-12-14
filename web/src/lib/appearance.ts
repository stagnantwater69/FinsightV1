/**
 * Appearance preferences (Settings → Appearance).
 *
 * Everything here is a CSS custom property or a data attribute on <html>, read
 * by index.css and the Tailwind config. A value left at its default is removed
 * rather than written, so the stylesheet's own theme values stay in charge
 * until the owner changes something.
 *
 * Saved per device, like the theme.
 */

export type ThemePreference = "light" | "dark" | "classic" | "system";

export const THEME_PREFERENCES = ["light", "dark", "classic", "system"] as const;

export const THEME_LABELS: Record<ThemePreference, { label: string; hint: string }> = {
  light: { label: "Light", hint: "Charcoal navigation, warm white cards and orange highlights" },
  dark: { label: "Dark", hint: "Easier on the eyes at night" },
  classic: { label: "Classic", hint: "The original green FinSight look" },
  system: { label: "System", hint: "Follows your device" },
};
export type TextSize = "s" | "m" | "l" | "xl";
export type HeadingFont = "urbanist" | "oswald";

export interface Appearance {
  palette: string;
  primary: string;
  secondary: string;
  background: string;
  /** A hex, or "" for none. Light theme only: a light page under dark-theme ink would be unreadable. */
  ownBackground: string;
  textSize: TextSize;
  /** 0–100. */
  glow: number;
  headingFont: HeadingFont;
  style: "solid" | "glass";
  /** Card radius in px; smaller corners scale from it. */
  roundness: number;
  density: "comfortable" | "compact";
  /** Focus ring width in px. */
  focusRing: number;
  motion: "full" | "calm";
}

export const PALETTES = [
  { id: "graphite", label: "Graphite", primary: "#161616", secondary: "#d2d2cd" },
  { id: "pine", label: "Pine", primary: "#1f4a3a", secondary: "#bfd6c8" },
  { id: "harbour", label: "Harbour", primary: "#1c3d63", secondary: "#bccfe6" },
  { id: "terracotta", label: "Terracotta", primary: "#8b3a20", secondary: "#e6c9b8" },
  { id: "ochre", label: "Ochre", primary: "#5e430f", secondary: "#e6d39f" },
] as const;

/** Page colours. `null` keeps the theme's own page. */
export const BACKGROUNDS = [
  { id: "paper", label: "Paper", light: null, dark: null },
  { id: "stone", label: "Stone", light: "#ececeb", dark: "#111112" },
  { id: "sand", label: "Sand", light: "#f3eee2", dark: "#16130e" },
  { id: "sage", label: "Sage", light: "#e8eee6", dark: "#0f1410" },
  { id: "mist", label: "Mist", light: "#e8edf3", dark: "#0e1217" },
  { id: "blush", label: "Blush", light: "#f5eae8", dark: "#171010" },
] as const;

export const TEXT_SIZES: Record<TextSize, string> = { s: "93.75%", m: "100%", l: "106.25%", xl: "112.5%" };

export const DEFAULT_APPEARANCE: Appearance = {
  palette: "graphite",
  primary: "#161616",
  secondary: "#d2d2cd",
  background: "paper",
  ownBackground: "",
  textSize: "m",
  glow: 0,
  headingFont: "urbanist",
  style: "solid",
  roundness: 16,
  density: "comfortable",
  focusRing: 2,
  motion: "full",
};

const STORAGE_KEY = "finsight.appearance";

const HEX = /^#[0-9a-f]{6}$/i;

export function isHex(value: string) {
  return HEX.test(value);
}

/** Reads the saved preferences, dropping anything malformed back to its default. */
export function readAppearance(): Appearance {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<Appearance>;
    const out = { ...DEFAULT_APPEARANCE };
    for (const key of Object.keys(DEFAULT_APPEARANCE) as (keyof Appearance)[]) {
      const value = raw[key];
      if (typeof value === typeof DEFAULT_APPEARANCE[key]) (out as Record<string, unknown>)[key] = value;
    }
    if (!isHex(out.primary)) out.primary = DEFAULT_APPEARANCE.primary;
    if (!isHex(out.secondary)) out.secondary = DEFAULT_APPEARANCE.secondary;
    if (out.ownBackground && !isOwnBackgroundUsable(out.ownBackground)) out.ownBackground = "";
    if (!(out.textSize in TEXT_SIZES)) out.textSize = "m";
    out.glow = clamp(out.glow, 0, 100);
    out.roundness = clamp(out.roundness, 4, 24);
    out.focusRing = clamp(out.focusRing, 1, 4);
    return out;
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function saveAppearance(value: Appearance) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage disabled: the change still applies for this visit.
  }
}

function clamp(n: number, min: number, max: number) {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : min;
}

/* ---------------- colour maths ---------------- */

type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

function luminance([r, g, b]: Rgb) {
  const c = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}

export function contrast(a: Rgb, b: Rgb) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return a.map((v, i) => Math.round(v + (b[i]! - v) * t)) as Rgb;
}

const channels = (rgb: Rgb) => rgb.join(" ");
const WHITE: Rgb = [250, 250, 248];
const BLACK: Rgb = [20, 20, 20];
/** Light theme's secondary text (--ink-500), which a custom page must still carry at AA. */
const LIGHT_INK_500: Rgb = [96, 96, 89];

/** A custom page colour is only accepted if Light's secondary text stays readable on it. */
export function isOwnBackgroundUsable(hex: string) {
  return isHex(hex) && contrast(LIGHT_INK_500, hexToRgb(hex)) >= 4.5;
}

/** The ink that reads best on a fill: near-white or near-black. */
export function inkFor(fill: Rgb): Rgb {
  return contrast(WHITE, fill) >= contrast(BLACK, fill) ? WHITE : BLACK;
}

/* ---------------- applying ---------------- */

/** Every property this module may write, so a reset can remove them all. */
const MANAGED = [
  "--control",
  "--control-strong",
  "--on-control",
  "--chart-emphasis",
  "--chart-muted",
  "--paper-50",
  "--radius",
  "--density",
  "--focus-ring",
  "--glow",
  "--font-heading",
  "font-size",
] as const;

/**
 * Writes the preferences onto <html> for the resolved theme. Called on load
 * and whenever the theme or a preference changes.
 */
export function applyAppearance(
  a: Appearance,
  resolved: "light" | "dark" | "classic",
  root: HTMLElement = document.documentElement,
) {
  // Classic is a light theme: it takes the light half of every pairing.
  const theme = resolved === "dark" ? "dark" : "light";
  const style = root.style;
  for (const prop of MANAGED) style.removeProperty(prop);

  const custom = a.primary !== DEFAULT_APPEARANCE.primary || a.secondary !== DEFAULT_APPEARANCE.secondary;
  if (custom) {
    const primary = hexToRgb(a.primary);
    const secondary = hexToRgb(a.secondary);
    // As in the reference, Dark fills with the light half of the pair and
    // Light with the dark half, so a control always stands off its page.
    const fill = theme === "dark" ? secondary : primary;
    const context = theme === "dark" ? mix(primary, [27, 27, 26], 0.35) : secondary;
    const ink = inkFor(fill);
    style.setProperty("--control", channels(fill));
    style.setProperty("--control-strong", channels(mix(fill, ink, 0.16)));
    style.setProperty("--on-control", channels(ink));
    style.setProperty("--chart-emphasis", channels(fill));
    style.setProperty("--chart-muted", channels(context));
  }

  const preset = BACKGROUNDS.find((b) => b.id === a.background);
  const page = theme === "light" && a.ownBackground && isOwnBackgroundUsable(a.ownBackground)
    ? a.ownBackground
    : preset?.[theme];
  if (page) style.setProperty("--paper-50", channels(hexToRgb(page)));

  if (a.textSize !== "m") style.setProperty("font-size", TEXT_SIZES[a.textSize]);
  if (a.roundness !== DEFAULT_APPEARANCE.roundness) style.setProperty("--radius", `${a.roundness}px`);
  if (a.density === "compact") style.setProperty("--density", "0.8");
  if (a.focusRing !== DEFAULT_APPEARANCE.focusRing) style.setProperty("--focus-ring", `${a.focusRing}px`);
  if (a.glow > 0) style.setProperty("--glow", String(a.glow / 100));
  if (a.headingFont === "oswald") style.setProperty("--font-heading", '"Oswald"');

  root.dataset.style = a.style;
  root.dataset.motion = a.motion;
}
