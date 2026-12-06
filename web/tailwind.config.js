import defaultTheme from "tailwindcss/defaultTheme";

// Settings → Appearance → Density scales padding, gaps and stacks through
// --density (1 by default, so the output is unchanged); sizes do not scale.
const densitySpacing = Object.fromEntries(
  Object.entries(defaultTheme.spacing).map(([key, value]) => [
    key,
    key === "0" || key === "px" ? value : `calc(${value} * var(--density, 1))`,
  ]),
);

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        // FinSight brand palette — teal-based. Use `brand-*` in UI, not
        // Tailwind's default indigo/orange.
        // Themed since 2026-12-05: Classic resolves to the original teal
        // (index.css :root); Light and Dark resolve to the reference dashboard's
        // neutral greys. Each step keeps its lightness direction, so a fill
        // like bg-brand-600 still takes white text in every theme.
        brand: {
          50: "rgb(var(--brand-50) / <alpha-value>)",
          100: "rgb(var(--brand-100) / <alpha-value>)",
          200: "rgb(var(--brand-200) / <alpha-value>)",
          300: "rgb(var(--brand-300) / <alpha-value>)",
          400: "rgb(var(--brand-400) / <alpha-value>)",
          500: "rgb(var(--brand-500) / <alpha-value>)",
          600: "rgb(var(--brand-600) / <alpha-value>)",
          700: "rgb(var(--brand-700) / <alpha-value>)",
          800: "rgb(var(--brand-800) / <alpha-value>)",
          900: "rgb(var(--brand-900) / <alpha-value>)",
          950: "rgb(var(--brand-950) / <alpha-value>)",
        },

        // ============================================================
        // accent — warm amber. DELIBERATELY RARE.
        // ============================================================
        // Allowed in exactly these places:
        //   1. The Recovery Meter and adjusted recovery target data
        //   2. Warning semantics
        //   3. Public landing CTAs (in-app Save/Confirm moved to `control` dark teal)
        //
        // Nowhere else. Its whole job is to mean "this is the thing that
        // matters"; if it leaks into general chrome it stops meaning anything.
        // It is intentionally NOT one of the status colours — amber-as-warning
        // lives in STATUS_TEXT_COLORS and is a separate idea.
        //
        // Steps 600+ are the ink-safe ones (>= 4.5:1 on paper); 400-500 are
        // fills. See lib/chartPalette.ts for the measured contrast numbers.
        accent: {
          50: "#fff9ed",
          100: "#fdedcc",
          200: "#fbd894",
          300: "#f8bd55",
          400: "#f5a524",
          500: "#e08c0b",
          600: "#b96c06",
          700: "#94520b",
          800: "#7a4210",
          900: "#683810",
          950: "#3c1c04",
        },

        // ============================================================
        // ink / paper — the reading surface. THEME-DRIVEN.
        // ============================================================
        // These name intent ("ink-500 is secondary text", "paper is a card")
        // instead of leaving `slate-500` to mean whatever the nearest
        // component happened to assume.
        //
        // Their VALUES live in CSS custom properties (see index.css), not
        // here, because FinSight ships three themes — Classic, Light and
        // Dark. Resolving them at paint time rather than at build time is what
        // lets `bg-paper` and `text-ink-900` flip with the theme without a
        // single `dark:` variant at any call site. Swap the variables on
        // <html data-theme>, and every surface and every piece of text in the
        // app follows.
        //
        // Classic keeps the original very slightly teal-cooled neutral, so
        // the theme that existed before this system still looks identical.
        ink: {
          50: "rgb(var(--ink-50) / <alpha-value>)",
          100: "rgb(var(--ink-100) / <alpha-value>)",
          200: "rgb(var(--ink-200) / <alpha-value>)",
          300: "rgb(var(--ink-300) / <alpha-value>)",
          400: "rgb(var(--ink-400) / <alpha-value>)", // muted / placeholder
          500: "rgb(var(--ink-500) / <alpha-value>)", // secondary text
          600: "rgb(var(--ink-600) / <alpha-value>)",
          700: "rgb(var(--ink-700) / <alpha-value>)", // body text
          800: "rgb(var(--ink-800) / <alpha-value>)",
          900: "rgb(var(--ink-900) / <alpha-value>)", // headings
          950: "rgb(var(--ink-950) / <alpha-value>)",
        },
        paper: {
          DEFAULT: "rgb(var(--paper) / <alpha-value>)", // cards, panels
          50: "rgb(var(--paper-50) / <alpha-value>)", // page background
          100: "rgb(var(--paper-100) / <alpha-value>)", // subtle inset / hover
          200: "rgb(var(--paper-200) / <alpha-value>)", // borders on paper
        },

        // ============================================================
        // tint / tone / edge — themed status surfaces
        // ============================================================
        // A status chip is three colours that have to stay in step: a wash to
        // sit on, a text colour with enough contrast on that wash, and a
        // hairline. Written literally (`bg-rose-50 text-rose-800
        // ring-rose-200`) they are correct on a white page and unreadable on
        // a dark one — rose-50 becomes a glaring block, rose-800 vanishes
        // into it.
        //
        // So each triple is one themed token instead:
        //   tint-*  the wash            (background)
        //   tone-*  the text on it      (foreground, >= 4.5:1 on its tint)
        //   edge-*  the hairline        (ring / border)
        //
        // In dark themes the relationship inverts — a deep wash carrying a
        // bright tone — but the call site never changes: it still asks for
        // `bg-tint-danger text-tone-danger ring-edge-danger` and gets a
        // legible chip in every theme.
        //
        // `brand` and `accent` above stay literal on purpose: they are the
        // brand marks, and they must not drift between themes.
        tint: {
          brand: "rgb(var(--tint-brand) / <alpha-value>)",
          accent: "rgb(var(--tint-accent) / <alpha-value>)",
          danger: "rgb(var(--tint-danger) / <alpha-value>)",
          info: "rgb(var(--tint-info) / <alpha-value>)",
          neutral: "rgb(var(--tint-neutral) / <alpha-value>)",
        },
        tone: {
          brand: "rgb(var(--tone-brand) / <alpha-value>)",
          accent: "rgb(var(--tone-accent) / <alpha-value>)",
          danger: "rgb(var(--tone-danger) / <alpha-value>)",
          info: "rgb(var(--tone-info) / <alpha-value>)",
          neutral: "rgb(var(--tone-neutral) / <alpha-value>)",
        },
        edge: {
          brand: "rgb(var(--edge-brand) / <alpha-value>)",
          accent: "rgb(var(--edge-accent) / <alpha-value>)",
          danger: "rgb(var(--edge-danger) / <alpha-value>)",
          info: "rgb(var(--edge-info) / <alpha-value>)",
          neutral: "rgb(var(--edge-neutral) / <alpha-value>)",
        },

        // ============================================================
        // sidebar — the rail's own text/wash colours, themed
        // ============================================================
        // Classic and Dark keep the sidebar the fixed deep teal it always
        // was — these resolve to plain white/brand values there, identical to
        // the hardcoded `text-white` / `bg-white/10` classes they replaced.
        // Light is the one theme where the rail itself goes light, which is
        // what makes `sidebar-ink` need to flip to a dark value instead of
        // white staying illegible-on-white. `sidebar-fg` is the wash SOURCE
        // for hover/active/border states — used with Tailwind's opacity
        // suffix (`bg-sidebar-fg/10`, `border-sidebar-fg/25`, ...) exactly
        // like `bg-white/10` was, so every existing opacity step carries over
        // unchanged.
        // Dark teal control fills and the themed control boundary/focus colours
        // (index.css). `control` is for button and control FILLS only.
        control: {
          DEFAULT: "rgb(var(--control) / <alpha-value>)",
          strong: "rgb(var(--control-strong) / <alpha-value>)",
          edge: "rgb(var(--control-edge) / <alpha-value>)",
        },
        "on-control": "rgb(var(--on-control) / <alpha-value>)",
        focus: "rgb(var(--focus) / <alpha-value>)",

        sidebar: {
          ink: "rgb(var(--sidebar-ink) / <alpha-value>)",
          muted: "rgb(var(--sidebar-muted) / <alpha-value>)",
          accent: "rgb(var(--sidebar-accent) / <alpha-value>)",
          fg: "rgb(var(--sidebar-fg) / <alpha-value>)",
        },

        // ============================================================
        // landing — the public landing page's own palette. DELIBERATE
        // exception to the brand teal scale: the approved landing design
        // is built on a warmer emerald/mint/cream scheme with a gold CTA.
        // Scoped by name so it cannot leak into app chrome — nothing
        // outside web/src/components/landing/ and PublicLayout should
        // reference `landing-*`.
        //
        // Contrast notes (measured):
        //   charcoal on cream        ~15.5:1  body text
        //   muted on cream            ~5.6:1  secondary text
        //   green (#0C7A62) on cream  ~5.2:1  links / eyebrows
        //   white on emerald         ~13.9:1  dark-section text
        //   charcoal on gold          ~8.1:1  primary CTA ink (white FAILS)
        //   red (#D95C54) small text  ~3.9:1  — icons/large text only
        // Resolved from CSS variables (see index.css `[data-landing-theme]`)
        // rather than literal hex, exactly like `ink`/`paper` above — that is
        // what lets the landing page's own light/dark toggle (independent of
        // the authenticated app's account theme) flip every landing surface
        // and every piece of landing text without a single `dark:` variant at
        // any call site.
        landing: {
          emerald: "rgb(var(--landing-emerald) / <alpha-value>)",
          "emerald-2": "rgb(var(--landing-emerald-2) / <alpha-value>)", // raised surfaces on the emerald sections
          green: "rgb(var(--landing-green) / <alpha-value>)",
          mint: "rgb(var(--landing-mint) / <alpha-value>)",
          "mint-light": "rgb(var(--landing-mint-light) / <alpha-value>)",
          "mint-pale": "rgb(var(--landing-mint-pale) / <alpha-value>)",
          cream: "rgb(var(--landing-cream) / <alpha-value>)",
          charcoal: "rgb(var(--landing-charcoal) / <alpha-value>)",
          muted: "rgb(var(--landing-muted) / <alpha-value>)",
          gold: "rgb(var(--landing-gold) / <alpha-value>)",
          red: "rgb(var(--landing-red) / <alpha-value>)",
          // The white-card ground — was literal `bg-white` everywhere on the
          // page; now themed so cards go dark in `[data-landing-theme="dark"]`.
          surface: "rgb(var(--landing-surface) / <alpha-value>)",
        },
      },

      fontFamily: {
        // --font-ui (index.css): Nunito in Classic, matching mobile (owner
        // decision 2026-12-04); Urbanist in Light and Dark (2026-12-05 restyle).
        // Headings read --font-heading, which Settings → Appearance can set to
        // Oswald. Self-hosted via @fontsource, so no runtime CDN request.
        // Sora stays only for the FinSight wordmark; landing faces are below.
        sans: ["var(--font-ui)", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
        display: ["var(--font-heading)", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
        wordmark: ["Sora", "Nunito", "system-ui", "sans-serif"],
        mono: ["IBM Plex Mono", "ui-monospace", "SFMono-Regular", "monospace"],
        // Landing-page-only faces (2026 redesign) — scoped so the rest of the
        // app keeps Inter/Sora. Never reference these outside
        // web/src/components/landing/ and PublicLayout.
        "landing-sans": ["DM Sans", "Inter", "system-ui", "sans-serif"],
        "landing-display": ["Plus Jakarta Sans", "Sora", "Inter", "system-ui", "sans-serif"],
      },

      // Settings → Appearance → Roundness sets --radius (16px by default,
      // which reproduces Tailwind's own lg/xl/2xl/3xl exactly).
      borderRadius: {
        lg: "calc(var(--radius, 16px) * 0.5)",
        xl: "calc(var(--radius, 16px) * 0.75)",
        "2xl": "var(--radius, 16px)",
        "3xl": "calc(var(--radius, 16px) * 1.5)",
      },
      padding: densitySpacing,
      gap: densitySpacing,
      space: densitySpacing,

      // ============================================================
      // Elevation — a 3-step scale, green-tinted rather than neutral black
      // ============================================================
      // Adopted from the mockup. A plain black shadow over a warm-white page
      // reads as grey haze; tinting the shadow toward the brand hue keeps
      // cards feeling like they sit ON this surface rather than floating over
      // an unrelated one.
      //
      // The tint is a variable because the trick inverts in the dark theme:
      // a green-tinted shadow on a near-black page is invisible, so dark
      // raises opacity and leans on pure black instead. Same three steps,
      // same call sites.
      boxShadow: {
        sm: "0 1px 2px rgb(var(--shadow) / var(--shadow-sm-a)), 0 1px 3px rgb(var(--shadow) / var(--shadow-sm-b))",
        md: "0 4px 16px rgb(var(--shadow) / var(--shadow-md-a))",
        lg: "0 18px 48px rgb(var(--shadow) / var(--shadow-lg-a))",
      },

      // 44px is the Fitts's-Law floor for a touch target. Named so call sites
      // read as intent rather than as a magic number.
      minWidth: { tap: "44px" },
      minHeight: { tap: "44px" },

      // ============================================================
      // The content measure
      // ============================================================
      // One number, used by the single `.shell` container that every page
      // renders into — which is what makes every page share a left and right
      // boundary.
      //
      // The value itself lives in index.css as `--content-max`, and the
      // reasoning lives with it. This entry just exposes it as a utility so
      // `max-w-content` is available; `.shell` reads the variable directly
      // rather than @apply-ing this, so the app's core layout does not depend
      // on Tailwind having reloaded its config.
      maxWidth: { content: "var(--content-max)" },

      // The two sidebar widths, named so the grid template, the transition
      // and the tooltip offsets can't drift apart.
      spacing: { sidebar: "16rem", "sidebar-collapsed": "4.5rem" },

      transitionDuration: { 250: "250ms" },

      transitionTimingFunction: {
        // The mockup's easing — a slight overshoot-free settle. Used for the
        // sidebar collapse so it decelerates into place instead of stopping.
        shell: "cubic-bezier(.4, 0, .2, 1)",
        // Fast start, long settle. Every entrance below uses it, so a page,
        // a menu and a toast arriving together land with the same feel.
        out: "cubic-bezier(.16, 1, .3, 1)",
      },

      keyframes: {
        "pop-in": {
          "0%": { transform: "scale(0.85)", opacity: "0" },
          "60%": { transform: "scale(1.04)", opacity: "1" },
          "100%": { transform: "scale(1)", opacity: "1" },
        },
        "slide-up": {
          from: { transform: "translateY(8px)", opacity: "0" },
          to: { transform: "translateY(0)", opacity: "1" },
        },
        shimmer: {
          "100%": { transform: "translateX(100%)" },
        },
        // Dropdown/menu entrance — from the mockup's `pop` keyframe.
        "pop-down": {
          from: { opacity: "0", transform: "translateY(-4px)" },
          to: { opacity: "1", transform: "none" },
        },
        // Dropdown/menu exit: shorter than the entrance, lifting back toward
        // its trigger. Duration matches EXIT_MS in src/lib/usePresence.ts.
        "pop-out": {
          from: { opacity: "1", transform: "none" },
          to: { opacity: "0", transform: "translateY(-4px) scale(0.98)" },
        },
        // Page/view transition — the mockup's `fade`.
        "fade-up": {
          from: { opacity: "0", transform: "translateY(6px)" },
          to: { opacity: "1", transform: "none" },
        },
        // Toast entrance.
        "toast-in": {
          from: { opacity: "0", transform: "translateY(10px)" },
          to: { opacity: "1", transform: "none" },
        },
        // Toast exit: quicker than the entrance and sinking back the way it came.
        "toast-out": {
          from: { opacity: "1", transform: "none" },
          to: { opacity: "0", transform: "translateY(6px) scale(0.98)" },
        },
        // Panels that slide in from the right edge — the notification centre
        // and the global-search results on mobile.
        "slide-in-right": {
          from: { opacity: "0", transform: "translateX(8px)" },
          to: { opacity: "1", transform: "none" },
        },
        // The setup wizard's step change: forward slides in from the right,
        // Back from the left, so the direction matches the button pressed.
        "step-next": {
          from: { opacity: "0", transform: "translateX(24px)" },
          to: { opacity: "1", transform: "none" },
        },
        "step-back": {
          from: { opacity: "0", transform: "translateX(-24px)" },
          to: { opacity: "1", transform: "none" },
        },
        // The unread badge on the notification bell, so a count that arrives
        // while the page is open is noticed rather than silently appearing.
        "badge-in": {
          "0%": { transform: "scale(0)", opacity: "0" },
          "70%": { transform: "scale(1.15)", opacity: "1" },
          "100%": { transform: "scale(1)", opacity: "1" },
        },
        // ============================================================
        // The landing page's one authored motion idea
        // ============================================================
        // Swiss layout is built from rules and a column grid, so the page
        // announces itself by DRAWING itself: each hairline scales out from
        // its left edge, and the content it separates rises just behind it.
        //
        // One idea, staggered — not a different effect per section. The
        // easing is a real exponential ease-out (cubic-bezier(.16,1,.3,1)),
        // which decelerates far harder than `ease-out` and is what makes the
        // motion read as settling into place rather than sliding to a stop.
        //
        // Both start from an ALREADY-VISIBLE default in the reduced-motion
        // case: index.css's global rule collapses duration to 0.01ms, and
        // because these animations end at the natural state, collapsing them
        // leaves the page correct rather than blank.
        "rule-draw": {
          from: { transform: "scaleX(0)" },
          to: { transform: "scaleX(1)" },
        },
        rise: {
          from: { opacity: "0", transform: "translateY(14px)" },
          to: { opacity: "1", transform: "none" },
        },
        // Ask FinSight's idle bob, matching the mobile FAB's own loop
        // (mobile/src/components/AskFinSightFab.tsx: 5px over 1400ms each
        // way). Larger than `breathe` on purpose: this one is asking to be
        // noticed, where the greeting mascot is only keeping company.
        bob: {
          "0%, 100%": { transform: "translateY(0)" },
          "50%": { transform: "translateY(-5px)" },
        },
        // ============================================================
        // Landing "Financial Trail" motion
        // ============================================================
        // The trail SVGs set `pathLength="1"` with `stroke-dasharray: 1`, so
        // one keyframe draws any path regardless of its real length. Ends at
        // the natural state, so the global reduced-motion collapse leaves the
        // trail fully drawn rather than invisible.
        "trail-draw": {
          from: { strokeDashoffset: "1" },
          to: { strokeDashoffset: "0" },
        },
        // The one sanctioned alert-node pulse — runs a finite 3 beats, never
        // an endless loop on a large element.
        "soft-pulse": {
          "0%, 100%": { transform: "scale(1)", opacity: "1" },
          "50%": { transform: "scale(1.12)", opacity: "0.85" },
        },
        // Ask FinSight's thinking dots: each rises and brightens in turn
        // (staggered by animation-delay), mirroring mobile's ledger dots.
        "dot-rise": {
          "0%, 60%, 100%": { transform: "translateY(0)", opacity: "0.45" },
          "30%": { transform: "translateY(-4px)", opacity: "1" },
        },
        // A plain crossfade, for swapping one chat answer version for another.
        "fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
      },
      animation: {
        "pop-in": "pop-in 380ms cubic-bezier(.2,.9,.3,1) both",
        "slide-up": "slide-up 260ms cubic-bezier(.16,1,.3,1) both",
        shimmer: "shimmer 1.6s infinite",
        "pop-down": "pop-down 160ms cubic-bezier(.16,1,.3,1) both",
        "pop-out": "pop-out 120ms cubic-bezier(.4,0,1,1) both",
        "fade-up": "fade-up 220ms cubic-bezier(.16,1,.3,1) both",
        "toast-in": "toast-in 250ms cubic-bezier(.16,1,.3,1) both",
        "toast-out": "toast-out 180ms cubic-bezier(.4,0,1,1) both",
        "slide-in-right": "slide-in-right 200ms cubic-bezier(.16,1,.3,1) both",
        "step-next": "step-next 360ms cubic-bezier(.16,1,.3,1) both",
        "step-back": "step-back 360ms cubic-bezier(.16,1,.3,1) both",
        "badge-in": "badge-in 260ms cubic-bezier(.2,.9,.3,1) both",
        bob: "bob 2.8s ease-in-out infinite",
        "rule-draw": "rule-draw 700ms cubic-bezier(.16,1,.3,1) both",
        rise: "rise 620ms cubic-bezier(.16,1,.3,1) both",
        "trail-draw": "trail-draw 900ms cubic-bezier(.16,1,.3,1) both",
        "soft-pulse": "soft-pulse 1.6s ease-in-out 3 both",
        "dot-rise": "dot-rise 900ms ease-in-out infinite",
        "fade-in": "fade-in 160ms cubic-bezier(.16,1,.3,1) both",
      },
    },
  },
  plugins: [
    // `short:` — a phone turned sideways: wide enough for `sm`/`md` layouts,
    // but only ~320-430px tall. Sticky bars that are fine in portrait would
    // take a third of the screen there, so `short:` lets them scroll away.
    // A variant rather than a `screens` entry on purpose: a raw media query in
    // `screens` makes Tailwind drop every `max-*` variant (`max-sm:` etc.).
    ({ addVariant }) => {
      addVariant("short", "@media (orientation: landscape) and (max-height: 500px)");
    },
  ],
};
