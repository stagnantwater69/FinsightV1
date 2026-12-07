/**
 * The two palettes — Light and Dark — and the semantic names every screen
 * paints with.
 *
 * ===================================================================
 * WHY THIS FILE EXISTS SEPARATELY FROM tokens.ts
 * ===================================================================
 * `tokens.ts` still holds everything that does NOT change with a theme: the
 * type scale, the font families, radius, space and the tap target. Those are
 * geometry and typography, and a theme switch has no opinion about them.
 *
 * Colour is the part that does change, so it moved here — behind a resolved
 * `Palette` object rather than as static exports. Nothing outside this file
 * imports a colour constant any more; screens read the resolved palette from
 * `useTheme()`. That is enforced structurally: the colour names that used to
 * live in `tokens.ts` are gone from it, so an unmigrated import is a
 * typecheck failure rather than a component that silently stays light.
 *
 * ===================================================================
 * TWO LAYERS, ON PURPOSE
 * ===================================================================
 * 1. SEMANTIC NAMES — `surface`, `textPrimary`, `border`, `brandFill`,
 *    `statusSurface.warning`, `scrim`, `cameraSurface`. These say what a
 *    colour MEANS. They are the names to reach for in new code, and they are
 *    the only honest answer wherever a ramp step means two different things
 *    at once (see "the split roles" below).
 *
 * 2. THEME-RESOLVED RAMPS — `ink`, `paper`, `brand`, `accent`, `status`.
 *    Same shape and same step numbers as before, but their VALUES move with
 *    the theme, exactly the way web's `--ink-*` / `--paper-*` custom
 *    properties do (see web/src/index.css, which this mirrors step for step).
 *    In Dark the `ink` ramp INVERTS: `ink[900]` is the near-white headings
 *    step and `ink[50]` is nearly black. That is what lets a component say
 *    `ink[900]` once and be correct in both themes.
 *
 * Keeping the ramps is a deliberate choice rather than a shortcut. Web —
 * the sister client, built by the same team against the same design system —
 * solved dark mode this way and documents the inverting ink scale as "the
 * whole reason a component can say text-ink-900 once and be correct in every
 * theme". Mobile deviating from that would mean the two apps no longer
 * describe the same colour with the same word, which is the drift every
 * comment in tokens.ts is written to prevent.
 *
 * ===================================================================
 * THE SPLIT ROLES — where a ramp step genuinely could not be re-pointed
 * ===================================================================
 * Four cases where one light-mode value was doing two jobs that pull in
 * opposite directions the moment the surface goes dark. Each is now two
 * names:
 *
 *   brand[600]  was both "the interactive teal" (text, icons, focus rings)
 *               and "the filled-control background under white text". In Dark
 *               the first must lighten and the second must not. Split into
 *               the ramp step (lightens) and `brandFill` (fixed).
 *
 *   brand[700]/[800]  was both "brand text on a light surface" and "the
 *               fixed dark-teal chrome plane" — the raised + button, the Ask
 *               FinSight header, the avatar disc. Split into the ramp step
 *               (lightens) and `brandSolid`/`brandSolidPressed` (fixed, the
 *               same argument web's sidebar makes for staying dark teal in
 *               every theme).
 *
 *   statusText  was both "status as small text" and "a solid badge fill with
 *               white ink on it". A colour dark enough to read on white is
 *               invisible on a near-black card, and one light enough to read
 *               there cannot carry white text. Split into `statusText` (the
 *               text job, theme-resolved) and `statusSolid` (the fill job,
 *               fixed) — the same split web made in chartPalette.ts.
 *
 *   ink[900]    was both "the darkest text" and "the camera viewfinder's
 *               background". Inverting it would turn the viewfinder white.
 *               The viewfinder is `cameraSurface`, fixed in both themes,
 *               because it is a lens, not a page.
 *
 * ===================================================================
 * CONTRAST
 * ===================================================================
 * In both palettes: `ink[500]` and darker/lighter clear 4.5:1 on `paper`,
 * every `statusText` clears 4.5:1 on its own `statusSurface`, and every
 * `*Fill`/`*Solid` clears 4.5:1 against the ink named as its `on*` partner.
 * `ink[400]` is the muted step in both and is decorative/placeholder only.
 */

export type ThemeMode = "light" | "dark";

/**
 * What the OWNER chose. "system" is stored for the Auto option, which paints
 * Classic (it no longer follows the phone); the stored value kept its name so
 * existing installs need no migration.
 */
export type ThemePreference = ThemeMode | "system";

/**
 * Which palette is painted. Light and Dark copy web's Light and Dark
 * (monochrome); Classic is the mint/teal look with lime fills, and is what
 * "Auto" shows. `Palette.mode` stays light/dark: it is the paint flag the
 * components branch on, and Classic paints as light.
 */
export type ThemeName = ThemeMode | "classic";

/** The preference as the palette to paint: Auto ("system") is Classic. */
export function resolveThemeMode(preference: ThemePreference): ThemeName {
  return preference === "system" ? "classic" : preference;
}

export type StatusKey = "good" | "warning" | "serious" | "critical";
export type StatusFamily = Record<StatusKey, string>;

type InkStep = 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;
type BrandStep = 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950;
type AccentStep = 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;

export type InkRamp = Record<InkStep, string>;
export type PaperRamp = { DEFAULT: string; 50: string; 100: string; 200: string };
export type BrandRamp = Record<BrandStep, string>;
export type AccentRamp = Record<AccentStep, string>;

export interface Palette {
  name: ThemeName;
  mode: ThemeMode;

  // ---------------------------------------------------------------- ramps
  ink: InkRamp;
  paper: PaperRamp;
  brand: BrandRamp;
  accent: AccentRamp;

  /**
   * The amber accent's fixed roles. Same two-places-only rule as web:
   *   1. the Recovery Meter's adjusted daily target
   *   2. primary calls to action
   * Never status or progress elements — amber-as-warning is a different idea
   * and lives in `status`/`statusText`.
   *
   * Measured on web: white text on amber fails contrast until accent-700
   * (which reads brown). Dark ink on accent-400 is 8.08:1. So a primary CTA
   * is an amber fill with DARK ink, never white ink — in BOTH themes. That is
   * why `fill`, `fillStrong` and `onFill` do not move; only `text` and
   * `surface`, which are the two that sit against the page, do.
   */
  ACCENT: { fill: string; fillStrong: string; onFill: string; text: string; surface: string };

  // ---------------------------------------------------------------- surfaces
  /** A card, a sheet, an input — the reading plane content sits on. */
  surface: string;
  /** Above the card plane: bottom sheets and menus that overlay the page. */
  surfaceRaised: string;
  /** The page behind the cards. */
  surfaceSunken: string;
  /** A subtle neutral fill — segmented-control track, pressed row. */
  surfaceMuted: string;
  /** A stronger neutral fill — dividers, grabbers, inactive tracks. */
  surfaceStrong: string;

  // ---------------------------------------------------------------- text
  /** Headings and figures. */
  textPrimary: string;
  /** Body copy. */
  textSecondary: string;
  /** Captions, labels, secondary detail. */
  textMuted: string;
  /** Decorative or duplicated text and placeholders only — below 4.5:1. */
  textFaint: string;
  /** Text/icons placed ON a saturated fill. White in both themes. */
  textOnFill: string;

  // ---------------------------------------------------------------- edges
  /** The hairline that separates a card from the page. */
  border: string;
  /** A border meant to be seen — inputs, outlined controls. */
  borderStrong: string;

  // ---------------------------------------------------------------- brand
  /** Brand-tinted wash behind an informational panel. */
  brandSurface: string;
  /** The hairline on that wash. */
  brandBorder: string;
  /** Brand colour as text or an icon on `surface`. */
  brandText: string;
  /** A heading carrying the brand's teal cast. */
  brandHeading: string;
  /** A filled interactive control — chip, checkbox, primary brand button. */
  brandFill: string;
  brandFillPressed: string;
  onBrandFill: string;
  /**
   * The fixed dark-teal chrome plane: the raised + button, the Ask FinSight
   * header, the profile disc. Dark teal in BOTH themes, for the reason web's
   * sidebar stays dark teal in Classic and Dark — a brand surface that
   * changes colour with a theme toggle stops reading as the brand.
   */
  brandSolid: string;
  brandSolidPressed: string;
  onBrandSolid: string;
  /** Secondary text on `brandSolid` — web's `--sidebar-muted`. Fixed. */
  onBrandSolidMuted: string;

  // ---------------------------------------------------------------- status
  /** Saturated fills for bars and meters. Not safe to put text on. */
  status: StatusFamily;
  /** Status as TEXT on `surface`. Resolves per theme. */
  statusText: StatusFamily;
  /** Status as a SOLID under white ink — badge, disc, severity bar. Fixed. */
  statusSolid: StatusFamily;
  /** The wash behind a status panel. */
  statusSurface: StatusFamily;
  /** The hairline on that wash. */
  statusBorder: StatusFamily;

  // ---------------------------------------------------------------- charts
  categorical: readonly string[];
  categoricalOnColor: readonly string[];
  /** The neutral for a folded "Other" slice — never just another category. */
  chartOther: string;

  // ---------------------------------------------------------------- chrome
  /** Behind a modal or sheet. */
  scrim: string;
  /** Behind something that must dominate — the radial menu, the tour. */
  scrimStrong: string;
  /** The camera viewfinder's own plane. A lens, not a page: fixed. */
  cameraSurface: string;
  /** Text and icons on the viewfinder. */
  onCamera: string;

  /**
   * The plate a mascot illustration is framed on. FIXED in both themes, for
   * the same reason `cameraSurface` is: it is not a page, it is a property of
   * the artwork. The mascot PNGs are opaque with a near-white background baked
   * in, so the frame has to be that colour or there is a seam — a themed value
   * here would be a dark plate around a white picture. See
   * components/MascotState.tsx, which is the only thing that reads it, and
   * which explains what replacing the art would let us delete.
   */
  mascotPlate: string;

  /**
   * Card/button shadow. Near-black tinted toward the ink in Light; pure black
   * and much heavier in Dark, where a 4%-opacity shadow is simply invisible.
   * Call sites multiply their own opacity by `shadowStrength`.
   */
  shadow: string;
  shadowStrength: number;
  /** A card's hairline edge, and the brighter top edge that catches the light. */
  cardEdge: string;
  cardHighlight: string;
  /** The faint wash on key summary cards; drawn at low opacity over `surface`. */
  cardWash: string;
  /** The selected chip, page number or option: ink in Light/Dark, the deep brand in Classic. */
  selectFill: string;
  onSelectFill: string;

  /** What `expo-status-bar` should draw — dark glyphs on Light, light on Dark. */
  statusBarStyle: "dark" | "light";
}

/* ==================================================================
   CLASSIC (shown by Auto): fresh green brand, green fills with white ink
   ==================================================================
   White reading surfaces sit above mint-neutral backgrounds; the ink ramp
   keeps secondary text readable even on the strongest neutral fill.
   ------------------------------------------------------------------ */

const LIGHT_INK: InkRamp = {
  50: "#f7f8f5",
  100: "#eef0eb",
  200: "#e2e5df",
  300: "#c3c8c1",
  400: "#8a908a", // decorative / placeholder only
  500: "#5c625c",
  600: "#4a504a",
  700: "#3a3f3a",
  800: "#242824",
  900: "#141514",
};

// White cards on a faint mint page.
const LIGHT_PAPER: PaperRamp = {
  DEFAULT: "#ffffff",
  50: "#f1f7f2",
  100: "#e7f1e9",
  200: "#d9e7dc",
};

// Fresh green brand: text, icons, headings, washes and chrome.
const LIGHT_BRAND: BrandRamp = {
  50: "#effbf3",
  100: "#d3f5df",
  200: "#a8ebc0",
  300: "#6fdc98",
  400: "#34c46f",
  500: "#1fa855",
  600: "#15913f",
  700: "#0e7a3a", // brand text: 5.4:1 on white, 5.0:1 on the mint page
  800: "#0b6b33",
  900: "#0a5a2b",
  950: "#053d1d",
};

// Button fills: the brightest green that still holds white ink at AA (4.8:1); vivid #22c55e is only 2.3:1.
const LIGHT_ACCENT: AccentRamp = {
  50: "#effbf3",
  100: "#d3f5df",
  200: "#a8ebc0",
  300: "#5fd18d",
  400: "#11843f",
  500: "#0f7a3a",
  600: "#0b6b33",
  700: "#0a5a2b",
  800: "#084a24",
  900: "#053d1d",
};

/* ==================================================================
   DARK
   ==================================================================
   Mirrored from web's [data-theme="dark"] block in web/src/index.css, so the
   same account looks like the same product on a laptop and on a phone.

   Surfaces are LIFTED rather than pure black: #121211 page, #1b1b1a neutral cards.
   Pure black plus a bright card is a harsher edge than the OLED saving is
   worth, and the near-black keeps the shadow from disappearing entirely.
   ------------------------------------------------------------------ */

const DARK_INK: InkRamp = {
  50: "#090909",
  100: "#1b1b1a",
  200: "#2d2d2a",
  300: "#464642",
  400: "#80807a", // decorative / placeholder only, same as Light's 400
  500: "#a9a9a2",
  600: "#bebeb8",
  700: "#d3d3cf",
  800: "#e4e4e1",
  900: "#eeeeec",
};

// Neutral elevation ladder from web Dark: page, card, nested tile, edge.
const DARK_PAPER: PaperRamp = {
  DEFAULT: "#1b1b1a",
  50: "#121211",
  100: "#252522",
  200: "#2d2d2a",
};

// Neutral, in this app's Dark sense: 50–200 are washes under light text, 700+ are light text.
const DARK_BRAND: BrandRamp = {
  50: "#252522",
  100: "#3c3c3b",
  200: "#464642",
  300: "#5a5a55",
  400: "#aeaea7",
  500: "#c8c8c1",
  600: "#e9e9e7",
  700: "#e9e9e7",
  800: "#eeeeec",
  900: "#f8f8f6",
  950: "#fafaf5",
};

const DARK_ACCENT: AccentRamp = {
  50: "#252522",
  100: "#3c3c3b",
  200: "#464642",
  300: "#80807a",
  400: "#e9e9e7",
  500: "#c8c8c7",
  600: "#e9e9e7",
  700: "#d3d3cf",
  800: "#e4e4e1",
  900: "#eeeeec",
};

/* ------------------------------------------------------------------
   Theme-independent colour
   ------------------------------------------------------------------ */

/** Fills for bars and meters. Same hue in both themes — the mapping is learned. */
const STATUS: StatusFamily = {
  good: "#0ca30c",
  warning: "#fab219",
  serious: "#ec835a",
  critical: "#d03b3b",
};

/**
 * Darkened steps, kept for the SOLID job only: a severity bar, a glyph disc,
 * a badge — anything painted as a block with white ink on it. All four clear
 * 4.5:1 against white, so they are safe under white text on either surface,
 * and they stay put so a flagged row is recognisably the same flag in both
 * themes.
 */
const STATUS_SOLID: StatusFamily = {
  good: "#0a7d0a",
  warning: "#8a5a00",
  serious: "#a8442a",
  critical: "#c02f2f",
};

/** Validated categorical palette — fixed order, never cycled or reassigned. */
const CATEGORICAL_LIGHT = [
  "#2a78d6", // 1 blue
  "#eb6834", // 2 orange
  "#1baf7a", // 3 aqua
  "#eda100", // 4 yellow
  "#e87ba4", // 5 magenta
  "#008300", // 6 green
  "#4a3aa7", // 7 violet
  "#e34948", // 8 red
] as const;

/**
 * SELECTED, not flipped — mirrored from web's CATEGORICAL_PALETTE_DARK.
 *
 * A palette validated against white is not valid against a near-black card:
 * measured on #151d1e, four of the eight slots fall outside the lightness
 * band that keeps marks distinguishable there — yellow, orange and magenta
 * sit too light, violet too dark. Those four are re-stepped at the same hue
 * angle and chroma. The other four are byte-identical, which is what keeps a
 * category recognisably "the blue one" across a theme switch.
 */
const CATEGORICAL_DARK = [
  "#2a78d6", // 1 blue     unchanged
  "#e5632e", // 2 orange   L 0.671 -> 0.654
  "#1baf7a", // 3 aqua     unchanged
  "#c38400", // 4 yellow   L 0.764 -> 0.661
  "#d36891", // 5 magenta  L 0.716 -> 0.655
  "#008300", // 6 green    unchanged
  "#6055c4", // 7 violet   L 0.433 -> 0.520
  "#e34948", // 8 red      unchanged
] as const;

/**
 * The text colour to put ON each categorical fill, index-paired with the
 * palette above — needed wherever a label sits inside a coloured bar or slice
 * rather than beside it on the page background.
 *
 * NOT a single fixed choice, and NOT theme-resolved either: the fill is the
 * same colour whatever the page behind it is doing, so the ink on it is too.
 * Each entry is WCAG's better of {white, #1a2022} against that specific fill,
 * computed from the actual hex values. Both palettes work out to the same
 * pattern, which is a property of the hues rather than a coincidence.
 *
 * Even the better choice does not clear 4.5:1 everywhere — light's blue lands
 * at 4.42:1 and red at 4.17:1, both just under normal-text AA. Both clear
 * large-text AA (3:1) with room to spare, which is the honest bar for a
 * short, bold numeral rather than body copy. This does not relax the "text
 * wears ink tokens, never the series colour" rule — ordinary chart labels
 * still must not use this. It exists only for text placed directly on top of
 * a fill, where the alternative is no label at all.
 */
const CATEGORICAL_ON_COLOR = [
  "#ffffff",
  "#1a2022",
  "#1a2022",
  "#1a2022",
  "#1a2022",
  "#ffffff",
  "#ffffff",
  "#1a2022",
] as const;

/** Mid-grey, so it holds up on both surfaces. */
const CHART_OTHER = "#8b9a9e";

/** The viewfinder's plane. Light's ink[900] — a lens is not a page. */
const CAMERA_SURFACE = "#1a2022";

/**
 * The mascot plate. Measured off the artwork itself, not chosen: all four
 * corners of all 33 pose PNGs in assets/mascot/ sit at 252–255 on every
 * channel. See `mascotPlate` in the Palette interface for why it is fixed.
 */
const MASCOT_PLATE = "#fdfdfd";

export const classicPalette: Palette = {
  name: "classic",
  mode: "light",

  ink: LIGHT_INK,
  paper: LIGHT_PAPER,
  brand: LIGHT_BRAND,
  accent: LIGHT_ACCENT,
  ACCENT: {
    fill: LIGHT_ACCENT[400],
    fillStrong: LIGHT_ACCENT[500],
    onFill: "#ffffff",
    text: LIGHT_BRAND[700],
    surface: LIGHT_ACCENT[50],
  },

  surface: LIGHT_PAPER.DEFAULT,
  surfaceRaised: LIGHT_PAPER.DEFAULT,
  surfaceSunken: LIGHT_PAPER[50],
  surfaceMuted: LIGHT_PAPER[100],
  surfaceStrong: LIGHT_PAPER[200],

  textPrimary: LIGHT_INK[900],
  textSecondary: LIGHT_INK[700],
  textMuted: LIGHT_INK[500],
  textFaint: LIGHT_INK[400],
  textOnFill: "#ffffff",

  border: LIGHT_PAPER[200],
  borderStrong: LIGHT_INK[200],

  brandSurface: LIGHT_BRAND[50],
  brandBorder: LIGHT_BRAND[100],
  brandText: LIGHT_BRAND[700],
  brandHeading: LIGHT_BRAND[900],
  // Green fills with white ink: 4.8:1 on #11843f.
  brandFill: LIGHT_ACCENT[400],
  brandFillPressed: LIGHT_ACCENT[500],
  onBrandFill: "#ffffff",
  brandSolid: LIGHT_BRAND[800],
  brandSolidPressed: LIGHT_BRAND[900],
  onBrandSolid: "#ffffff",
  onBrandSolidMuted: LIGHT_BRAND[100],

  status: STATUS,
  statusText: STATUS_SOLID,
  statusSolid: STATUS_SOLID,
  statusSurface: {
    good: "#eafaf1",
    warning: "#fffbeb",
    serious: "#fdf0ea",
    critical: "#fdecec",
  },
  statusBorder: {
    good: "#c8ecd8",
    warning: "#f2dda6",
    serious: "#f8d6c4",
    critical: "#f7cccc",
  },

  categorical: CATEGORICAL_LIGHT,
  categoricalOnColor: CATEGORICAL_ON_COLOR,
  chartOther: CHART_OTHER,

  scrim: "rgba(26,32,34,0.45)",
  scrimStrong: "rgba(26,32,34,0.55)",
  cameraSurface: CAMERA_SURFACE,
  onCamera: "#ffffff",
  mascotPlate: MASCOT_PLATE,

  shadow: LIGHT_INK[900],
  shadowStrength: 1,
  cardEdge: "rgba(20,21,20,0.07)",
  cardHighlight: "rgba(255,255,255,0.9)",
  // No wash, as in Light and Dark: key cards are plain white, colour lives on the panels and buttons.
  cardWash: "#ffffff",
  selectFill: LIGHT_BRAND[800],
  onSelectFill: "#ffffff",

  statusBarStyle: "dark",
};


/* ==================================================================
   LIGHT (web's Light: monochrome)
   ==================================================================
   Mirrored from web's [data-theme="light"] block: warm-grey page, near-white
   cards, near-black controls with light ink. Colour is kept for status only.
   ------------------------------------------------------------------ */

const MONO_INK: InkRamp = {
  50: "#f7f7f5",
  100: "#ecece8",
  200: "#e0e0da",
  300: "#c4c4bd",
  400: "#96968e", // decorative / placeholder only
  500: "#606059",
  600: "#505049",
  700: "#33332e",
  800: "#242420",
  900: "#171714",
};

// Pure white cards: web's #fbfbfa on the #f2f2f0 page was too close to separate on a phone.
const MONO_PAPER: PaperRamp = {
  DEFAULT: "#ffffff",
  50: "#f2f2f0",
  100: "#ecece8",
  200: "#e0e0da",
};

const MONO_BRAND: BrandRamp = {
  50: "#f7f7f5",
  100: "#ecece8",
  200: "#deded8",
  300: "#c8c8c1",
  400: "#a0a099",
  500: "#787871",
  600: "#33332e",
  700: "#262622",
  800: "#1e1e1b",
  900: "#171714",
  950: "#0e0e0c",
};

// Fills are web's `control` (#161616) with light ink, so the ramp's fill steps are near-black.
const MONO_ACCENT: AccentRamp = {
  50: "#f2f2f0",
  100: "#e0e0da",
  200: "#d2d2cd",
  300: "#c4c4bd",
  400: "#161616",
  500: "#373737",
  600: "#33332e",
  700: "#33332e",
  800: "#1e1e1b",
  900: "#171714",
};

export const lightPalette: Palette = {
  ...classicPalette,
  name: "light",
  ink: MONO_INK,
  paper: MONO_PAPER,
  brand: MONO_BRAND,
  accent: MONO_ACCENT,
  ACCENT: { fill: "#161616", fillStrong: "#373737", onFill: "#fafaf8", text: MONO_INK[700], surface: MONO_PAPER[50] },

  surface: MONO_PAPER.DEFAULT,
  surfaceRaised: MONO_PAPER.DEFAULT,
  surfaceSunken: MONO_PAPER[50],
  surfaceMuted: MONO_PAPER[100],
  surfaceStrong: MONO_PAPER[200],

  textPrimary: MONO_INK[900],
  textSecondary: MONO_INK[700],
  textMuted: MONO_INK[500],
  textFaint: MONO_INK[400],

  border: MONO_PAPER[200],
  borderStrong: "#d2d2cd",

  brandSurface: "#e9e9e6",
  brandBorder: "#d2d2cd",
  brandText: MONO_INK[900],
  brandHeading: MONO_INK[900],
  brandFill: "#161616",
  brandFillPressed: "#373737",
  onBrandFill: "#fafaf8",
  brandSolid: "#161616",
  brandSolidPressed: "#373737",
  onBrandSolid: "#ffffff",
  onBrandSolidMuted: MONO_INK[300],

  statusSurface: { good: "#eafaf1", warning: "#fdeedd", serious: "#fdeee4", critical: "#fbe4e1" },
  statusBorder: { good: "#c8ecd8", warning: "#f6debe", serious: "#f8d8c4", critical: "#f5cdc8" },

  shadow: "#161614",
  cardEdge: "rgba(22,22,20,0.08)",
  cardHighlight: "rgba(255,255,255,0.9)",
  // No wash: a grey wash on white reads as a smudge.
  cardWash: "#ffffff",
  selectFill: MONO_INK[900],
  onSelectFill: "#ffffff",
};

export const darkPalette: Palette = {
  name: "dark",
  mode: "dark",

  ink: DARK_INK,
  paper: DARK_PAPER,
  brand: DARK_BRAND,
  accent: DARK_ACCENT,
  ACCENT: {
    // Web Dark's control: near-white fill, dark ink.
    fill: DARK_ACCENT[400],
    fillStrong: DARK_ACCENT[500],
    onFill: "#141414",
    text: DARK_ACCENT[700],
    surface: DARK_ACCENT[50],
  },

  surface: DARK_PAPER.DEFAULT,
  // A sheet sits above the page, so it lifts one step rather than matching
  // the cards it covers — the same job the shadow does in Light, done with
  // lightness instead, because a shadow on a near-black page reads as nothing.
  surfaceRaised: "#222220",
  surfaceSunken: DARK_PAPER[50],
  surfaceMuted: DARK_PAPER[100],
  surfaceStrong: DARK_PAPER[200],

  // Slightly off-white: pure #f5f5f5 glares on a dark page.
  textPrimary: DARK_INK[900],
  textSecondary: DARK_INK[700],
  textMuted: DARK_INK[500],
  textFaint: DARK_INK[400],
  textOnFill: "#ffffff",

  border: DARK_PAPER[200],
  borderStrong: DARK_INK[300],

  brandSurface: DARK_BRAND[50],
  brandBorder: DARK_BRAND[100],
  brandText: DARK_BRAND[700],
  brandHeading: DARK_BRAND[900],
  // Web Dark's near-white controls carry dark ink.
  brandFill: DARK_ACCENT[400],
  brandFillPressed: DARK_ACCENT[500],
  onBrandFill: "#141414",
  // The raised chrome (+ button, Ask FinSight) stays a dark plane with white ink, one step above the card.
  brandSolid: "#3c3c3b",
  brandSolidPressed: "#464642",
  onBrandSolid: "#ffffff",
  onBrandSolidMuted: DARK_INK[600],

  status: STATUS,
  /**
   * The four severities keep their hue — red is critical, orange is serious,
   * amber is a warning, green is good — because that mapping is learned and
   * rotating it in one theme would mean relearning it. What changes is which
   * end of the scale carries the text job. Mirrored from web's --sev-*-ink.
   */
  statusText: {
    good: "#7fd49b",
    warning: "#f5b961",
    serious: "#f6a88c",
    critical: "#ff9c92",
  },
  statusSolid: STATUS_SOLID,
  statusSurface: {
    good: "#12331b",
    warning: "#36260f",
    serious: "#371e14",
    critical: "#3a1a17",
  },
  statusBorder: {
    good: "#24512f",
    warning: "#5a421e",
    serious: "#583222",
    critical: "#5c2824",
  },

  categorical: CATEGORICAL_DARK,
  categoricalOnColor: CATEGORICAL_ON_COLOR,
  chartOther: CHART_OTHER,

  // Pure black rather than the ink tint: the page is already near-black, so a
  // tinted scrim over it would barely register as a scrim at all.
  scrim: "rgba(0,0,0,0.62)",
  scrimStrong: "rgba(0,0,0,0.72)",
  cameraSurface: CAMERA_SURFACE,
  onCamera: "#ffffff",
  mascotPlate: MASCOT_PLATE,

  // A tinted shadow at 4% is invisible on a near-black page, so depth here
  // comes from pure black at roughly three times the opacity, plus the border
  // every card already carries.
  shadow: "#000000",
  shadowStrength: 2,
  cardEdge: "rgba(255,255,255,0.07)",
  cardHighlight: "rgba(255,255,255,0.05)",
  cardWash: DARK_BRAND[400],
  selectFill: DARK_INK[900],
  onSelectFill: DARK_PAPER.DEFAULT,

  statusBarStyle: "light",
};

export const palettes: Record<ThemeName, Palette> = {
  light: lightPalette,
  dark: darkPalette,
  classic: classicPalette,
};
