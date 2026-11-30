/**
 * Mobile design tokens. Shared roles follow the web app; font delivery and
 * platform typefaces are defined independently in DESIGN.md.
 *
 * Deliberately a hand-kept mirror of web/tailwind.config.js and
 * web/src/lib/chartPalette.ts rather than a shared package: the two apps have
 * no build-time relationship, and introducing a workspace just to share ~80
 * lines of constants would couple their release cycles for very little.
 *
 * Shared role changes need review in both apps. Mobile typography uses IBM
 * Plex Sans with Plex Mono for fixed-width financial data.
 *
 * WHAT IS AND IS NOT IN HERE
 * --------------------------
 * Only the tokens a theme has no opinion about: the type scale, the font
 * families, radius, space and the tap target. A card is 16pt round and a
 * caption is 12pt in Light and in Dark alike.
 *
 * COLOUR MOVED to theme/palette.ts, behind a resolved palette that
 * `context/ThemeContext.tsx` hands out through `useTheme()`. It is not
 * re-exported from here, so an unmigrated `import { ink } from
 * "../theme/tokens"` is a typecheck failure rather than a component that
 * quietly stays light on a dark device.
 */

/**
 * Nunito everywhere: a rounded sans that keeps titles, controls and figures in
 * one friendly voice. The mono roles point at Nunito too, so money reads in the
 * same face as its label; App.tsx loads only these named weights through
 * individual @expo-google-fonts entrypoints.
 */
export const font = {
  sans: "Nunito_400Regular",
  sansMedium: "Nunito_500Medium",
  sansSemibold: "Nunito_600SemiBold",
  display: "Nunito_600SemiBold",
  displayBold: "Nunito_700Bold",
  mono: "Nunito_500Medium",
  monoMedium: "Nunito_600SemiBold",
  monoSemibold: "Nunito_700Bold",
} as const;

/**
 * Type sizes. `radius` and `space` have been tokens for a long time; type size
 * was the one dimension still written as a bare number everywhere, which is how
 * the app drifted to sixteen distinct sizes including 10.5, 11.5, 12.5 and 13.5.
 *
 * These names are roles, not a geometric ramp — they were read off what the app
 * already does rather than invented. `bodySm` is the most-used size in the whole
 * codebase (33 sites): the supporting copy under a heading, one step below
 * `body`. It had no variant, which is exactly why it was always a raw 14.
 *
 * NOT in here, deliberately:
 *   - Glyph sizes (the 20 and 22 on `×` close controls, 9 on a page badge).
 *     Those size an icon, not text, and borrowing a type name for them would
 *     make the scale mean two things.
 *   - The receipt-camera overlay's fractional sizes. That text sits on live
 *     video and was tuned as a set; snapping it to this scale would trade
 *     legibility where it matters most for tidiness.
 * Both are flagged by scripts/check-type-tokens.mjs rather than silently
 * allowed — see the allowlist there.
 */
export const typeScale = {
  axis: 10, // chart axes only; below the floor for anything a user must read
  micro: 11, // badges, pills, dense chrome
  caption: 12,
  label: 13,
  bodySm: 14,
  body: 16, // Material 3 body-large; iOS body is 17. 15 read cramped on a phone.
  bodyLg: 17,
  title: 18,
  subpageTitle: 22,
  titleLg: 26,
  display: 34, // the one hero figure on Home; nothing else is this size
} as const;

export const radius = { sm: 10, md: 14, lg: 20, xl: 24, full: 999 } as const;
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24 } as const;

/**
 * Minimum touch target. React Native's hit handling is more forgiving than the
 * web's, but the guidance is the same and `hitSlop` is used where a control is
 * visually smaller than this.
 */
export const TAP = 44;
