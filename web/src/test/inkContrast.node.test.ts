/**
 * The ink-400 guard (QA register A11Y-002).
 *
 * `--ink-400` is the muted step. It is a *placeholder* weight: in Classic and
 * Light it sits between 2.08:1 and 3.36:1 on the app's surfaces, which fails
 * WCAG 2.1 AA (1.4.3) for anything a reader actually has to read. It had drifted
 * onto 100+ pieces of informative secondary text — "(optional)" markers, created
 * dates, the product tour's step counter and its "Skip tour" control.
 *
 * Two halves to this file:
 *
 *  1. The arithmetic, computed from the real token values in `index.css`, so
 *     the rule below stays true if a theme's neutrals are ever retuned.
 *  2. A source sweep, so the distinction can't be quietly re-lost — the whole
 *     point of the register entry.
 */
/*
 * Read through `node:fs`, and named `*.node.test.ts` because of it: vitest
 * stubs CSS imports (`index.css?raw` comes back empty), and `import.meta.glob`
 * cannot reach the stylesheet either. tsconfig.app.json compiles `src` with
 * `types: ["vite/client"]` and no node types, so this one file is excluded
 * there and compiled by tsconfig.node.json instead.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CSS = fs.readFileSync(path.join(SRC, "index.css"), "utf8");

type Rgb = [number, number, number];

/** Pulls one theme's block out of index.css and reads its space-separated RGB channels. */
function themeTokens(selector: string): Record<string, Rgb> {
  const at = CSS.indexOf(selector);
  expect(at, `${selector} block missing from index.css`).toBeGreaterThan(-1);
  const block = CSS.slice(at, CSS.indexOf("\n  }", at));
  const out: Record<string, Rgb> = {};
  for (const m of block.matchAll(/--((?:ink|paper|tint)[\w-]*):\s*(\d+) (\d+) (\d+);/g)) {
    out[m[1]] = [Number(m[2]), Number(m[3]), Number(m[4])];
  }
  return out;
}

function relativeLuminance([r, g, b]: Rgb): number {
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(fg: Rgb, bg: Rgb): number {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const THEMES = {
  classic: themeTokens('[data-theme="classic"] {'),
  light: themeTokens('[data-theme="light"] {'),
  dark: themeTokens('[data-theme="dark"] {'),
};

/**
 * Every RGB custom property each theme ends up with on <html>: the Classic
 * block is also `:root`, so Light and Dark inherit anything they don't redeclare
 * (the control tokens, for one), and `var(--x)` aliases are followed the way the
 * browser computes them on that element.
 */
function resolvedTheme(selector: string): Record<string, Rgb> {
  const raw = (sel: string) => {
    const at = CSS.indexOf(sel);
    expect(at, `${sel} block missing from index.css`).toBeGreaterThan(-1);
    const block = CSS.slice(at, CSS.indexOf("\n  }", at));
    return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  };
  const merged: Record<string, string> = { ...raw('[data-theme="classic"] {'), ...raw(selector) };
  const out: Record<string, Rgb> = {};
  for (const name of Object.keys(merged)) {
    let value: string | undefined = merged[name];
    for (let hop = 0; value?.startsWith("var(") && hop < 5; hop++) value = merged[value.slice(6, -1).trim()];
    const rgb = value?.match(/^(\d+) (\d+) (\d+)$/);
    if (rgb) out[name] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  return out;
}

const RESOLVED = {
  classic: resolvedTheme('[data-theme="classic"] {'),
  light: resolvedTheme('[data-theme="light"] {'),
  dark: resolvedTheme('[data-theme="dark"] {'),
};

/** The surfaces text is set on. `paper`/`paper-50` are cards and the page. */
const FLAT_SURFACES = ["paper", "paper-50"] as const;
/** Sunken surfaces: wells, table headers, chips, and every status wash. */
const SUNKEN_SURFACES = ["paper-100", "paper-200"] as const;

const AA = 4.5;

describe("ink token contrast", () => {
  for (const [name, t] of Object.entries(THEMES)) {
    it(`${name}: ink-400 is a placeholder weight, not a reading weight`, () => {
      // Documents WHY the sweep below exists rather than asserting a target:
      // ink-400 misses AA on at least one real surface in every theme.
      const worst = Math.min(
        ...[...FLAT_SURFACES, ...SUNKEN_SURFACES].map((s) => contrast(t["ink-400"], t[s])),
      );
      expect(worst).toBeLessThan(AA);
    });

    it(`${name}: ink-500 clears AA on paper and paper-50`, () => {
      for (const surface of FLAT_SURFACES) {
        expect(
          contrast(t["ink-500"], t[surface]),
          `ink-500 on ${surface} in ${name}`,
        ).toBeGreaterThanOrEqual(AA);
      }
    });

    it(`${name}: ink-600 clears AA on every surface, including the tint washes`, () => {
      const surfaces = [
        ...FLAT_SURFACES,
        ...SUNKEN_SURFACES,
        "tint-brand",
        "tint-accent",
        "tint-danger",
        "tint-info",
        "tint-neutral",
      ];
      for (const surface of surfaces) {
        expect(
          contrast(t["ink-600"], t[surface]),
          `ink-600 on ${surface} in ${name}`,
        ).toBeGreaterThanOrEqual(AA);
      }
    });
  }

  it("Light's ink-500 clears AA on every surface, sunken ones included", () => {
    // The 2026-11 Light retune darkened ink-500 (it used to land at 4.34 on
    // paper-100 and 3.86 on paper-200). Keep it there: grey helper text on a
    // shaded panel is common and should never need a special rule.
    for (const surface of ["paper", "paper-50", "paper-100", "paper-200"] as const) {
      expect(contrast(THEMES.light["ink-500"], THEMES.light[surface]), surface).toBeGreaterThanOrEqual(AA);
    }
  });
});

/**
 * Control boundaries and focus (WCAG 1.4.11, 3:1 for non-text UI).
 *
 * Input borders used ink-200, which measured 1.40 / 1.28 / 1.21:1 against the
 * page in Classic / Light / Dark, so an empty field had no visible edge. The
 * themed `--control-edge` and `--focus` tokens replace it; these numbers are
 * computed from index.css so a retuned ladder can't quietly undo that.
 */
describe("control boundaries, focus and brand text on the retuned surfaces", () => {
  const NON_TEXT = 3;

  for (const [name, t] of Object.entries(RESOLVED)) {
    it(`${name}: control-edge clears 3:1 on paper, paper-50 and paper-100`, () => {
      expect(t["control-edge"], "--control-edge missing").toBeDefined();
      for (const surface of ["paper", "paper-50", "paper-100"]) {
        expect(contrast(t["control-edge"], t[surface]), `control-edge on ${surface} in ${name}`).toBeGreaterThanOrEqual(NON_TEXT);
      }
    });

    it(`${name}: the focus colour clears 3:1 on every paper step`, () => {
      expect(t.focus, "--focus missing").toBeDefined();
      for (const surface of ["paper", "paper-50", "paper-100", "paper-200"]) {
        expect(contrast(t.focus, t[surface]), `focus on ${surface} in ${name}`).toBeGreaterThanOrEqual(NON_TEXT);
      }
    });
  }

  it("inputs draw their border, and the global focus ring, from those tokens", () => {
    const field = fs.readFileSync(path.join(SRC, "components/Field.tsx"), "utf8");
    const base = field.match(/const CONTROL_BASE =\s*"([^"]+)"/)?.[1];
    expect(base, "could not read CONTROL_BASE").toBeTruthy();
    expect(base).toMatch(/(?<![\w:-])border-control-edge(?![\w-])/);
    expect(base).not.toMatch(/(?<![\w:-])border-ink-200(?![\w-])/);
    expect(CSS).toMatch(/:focus-visible\s*\{[^}]*ring-focus(?![\w-])/);
  });

  it("the .eyebrow label clears AA on the page and on cards in every theme", () => {
    // 11px bold uppercase is small text, so 4.5:1. Read from the rules themselves;
    // `brand-*` is themed (--brand-N in index.css), so each theme's own step is used.
    const step = (selector: string) => CSS.match(new RegExp(`${selector}\\s*\\{[^}]*text-brand-(\\d+)`))?.[1];
    const base = step("\\n  \\.eyebrow");
    expect(base, ".eyebrow rule").toBeTruthy();
    for (const [name, t] of Object.entries(RESOLVED)) {
      // A theme's own override wins; otherwise the base rule applies.
      const fg = t[`brand-${step(`\\[data-theme="${name}"\\] \\.eyebrow`) ?? base!}`];
      expect(fg, `brand step for .eyebrow in ${name}`).toBeDefined();
      for (const surface of ["paper", "paper-50"]) {
        expect(contrast(fg, t[surface]), `.eyebrow on ${surface} in ${name}`).toBeGreaterThanOrEqual(AA);
      }
    }
  });

  it("Light's summary wash keeps its text at AA across the whole gradient", () => {
    const rule = CSS.match(/\[data-theme="light"\] \.summary-wash[^{]*\{([^}]*)\}/)?.[1] ?? "";
    const stops = [...rule.matchAll(/#([0-9a-f]{6})/gi)].map((m) => [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) as Rgb);
    expect(stops.length, "summary wash gradient stops").toBeGreaterThanOrEqual(3);
    const light = RESOLVED.light;
    const text: Record<string, Rgb> = {
      "ink-900": light["ink-900"],
      "ink-600": light["ink-600"],
      // GreetingHero's date line sits on the wash in ink-500.
      "ink-500": light["ink-500"],
      "summary muted #4a504a": [74, 80, 74],
      "summary title #141514": [20, 21, 20],
      "brand-700 #0e655c": [14, 101, 92],
    };
    for (const stop of stops) {
      for (const [label, fg] of Object.entries(text)) {
        expect(contrast(fg, stop), `${label} on wash rgb(${stop.join(",")})`).toBeGreaterThanOrEqual(AA);
      }
    }
  });
});

/* ------------------------------------------------------------------ */

const ALLOWED_VARIANTS = new Set([
  // Placeholder text is duplicated by the label above it.
  "placeholder:",
  // Disabled controls are explicitly exempt from WCAG 1.4.3.
  "disabled:",
  "group-disabled:",
  "peer-disabled:",
]);

/** Every non-test source file under `src`, as `{ name, source }`. */
function sourceFiles(dir: string, acc: { name: string; source: string }[] = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(p, acc);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      acc.push({ name: path.relative(SRC, p), source: fs.readFileSync(p, "utf8") });
    }
  }
  return acc;
}

const SOURCES = sourceFiles(SRC);

describe("ink-400 stays a placeholder token", () => {
  it("is never used for text a reader has to read", () => {
    const violations: string[] = [];

    for (const { name, source } of SOURCES) {
      const lines = source.split("\n");

      for (const match of source.matchAll(/([a-zA-Z-]+:)?text-ink-400/g)) {
        const index = match.index ?? 0;
        const lineNo = source.slice(0, index).split("\n").length;
        const line = lines[lineNo - 1];

        // 1. A sanctioned Tailwind variant.
        if (match[1] && ALLOWED_VARIANTS.has(match[1])) continue;
        // Any *other* variant (hover:, group-hover:, …) still has to justify
        // itself — it can end up being the only styling a reader ever sees.

        // 2. A decorative glyph: `aria-hidden`, or one of the shared `<Icon*>`
        //    components, which are all `aria-hidden` internally (icons.tsx).
        const tag = source.slice(source.lastIndexOf("<", index), source.indexOf(">", index) + 1);
        if (/aria-hidden/.test(tag) || /^<Icon[A-Z]/.test(tag)) continue;

        // 3. An explicit, reasoned opt-out on the line or the one above it.
        if (/ink-400-ok:/.test(line) || /ink-400-ok:/.test(lines[lineNo - 2] ?? "")) continue;

        violations.push(`${name}:${lineNo}  ${line.trim()}`);
      }
    }

    expect(
      violations,
      [
        "ink-400 fails WCAG AA for body text in Classic and Light (2.08–3.36:1).",
        "Use text-ink-500 on paper/paper-50, or text-ink-600 on paper-100/",
        "paper-200/tint-* — see the CONTRAST note in src/index.css. If the text",
        "really is decorative, mark the element aria-hidden or annotate the line",
        "with `ink-400-ok: <reason>`.",
        "",
        ...violations,
      ].join("\n"),
    ).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */

/**
 * The other half of the same rule.
 *
 * ink-500 is the correct informative weight on `paper`/`paper-50` and the
 * wrong one everywhere else: 4.34:1 on paper-100 and 3.86:1 on paper-200 in
 * Light, both short of AA (the arithmetic above proves it from the real
 * tokens). Moving ink-400 up to ink-500 fixed the loudest cases and left the
 * pre-existing ones sitting on sunken surfaces — GlobalSearch's keyboard
 * hints inside its `bg-paper-100` footer, ScanProgress's "done" step label
 * inside its `bg-paper-100` card, DataTable's own sticky header.
 *
 * "Which surface is this on" has to be answered from the source, so it is
 * answered the way a reader would: find the nearest enclosing element that
 * declares a background. JSX here is consistently indented, so the enclosing
 * elements are the lines above with strictly smaller indentation — and a
 * sibling's background is never reached, because a sibling is at the same
 * indent, not a smaller one.
 */

/** Sunken enough that ink-500 misses AA. Unprefixed only — see below. */
const SUNKEN_BG = /(?<![\w:-])bg-(?:paper-100|paper-200|tint-[a-z]+)\b/;
/** Flat enough that ink-500 is correct, and stops the upward walk. */
const FLAT_BG = /(?<![\w:-])bg-(?:paper|paper-50|white)(?![\w-])/;

const indentOf = (line: string) => (line.match(/^ */) ?? [""])[0].length;

function enclosingSurface(lines: string[], lineNo: number, beforeOnLine: string) {
  // Same line first: `<div className="bg-paper-100 … text-ink-500">`.
  if (SUNKEN_BG.test(beforeOnLine)) return "sunken";
  if (FLAT_BG.test(beforeOnLine)) return "flat";

  let indent = indentOf(lines[lineNo - 1]);
  for (let i = lineNo - 2; i >= 0; i--) {
    const line = lines[i];
    if (!line.trim()) continue;
    const ind = indentOf(line);
    if (ind >= indent) continue; // a sibling or its contents, not an ancestor
    indent = ind;
    if (SUNKEN_BG.test(line)) return "sunken";
    if (FLAT_BG.test(line)) return "flat";
    if (ind === 0) break;
  }
  return null;
}

describe("ink-500 stays off the sunken surfaces", () => {
  it("is never the colour of text sitting on paper-100, paper-200 or a tint wash", () => {
    const violations: string[] = [];

    for (const { name, source } of SOURCES) {
      const lines = source.split("\n");

      for (const match of source.matchAll(/([a-zA-Z-]+:)?text-ink-500/g)) {
        // Variant-prefixed (`hover:`, `group-hover:`, `disabled:`…) is skipped
        // wholesale: those apply in a state that usually changes the surface
        // underneath them too, so the static surface here says nothing useful
        // about them.
        if (match[1]) continue;

        const index = match.index ?? 0;
        const lineNo = source.slice(0, index).split("\n").length;
        const line = lines[lineNo - 1];
        const lineStart = source.lastIndexOf("\n", index - 1) + 1;

        if (enclosingSurface(lines, lineNo, source.slice(lineStart, index)) !== "sunken") continue;

        // Same two escapes the ink-400 sweep grants, for the same reasons.
        const tag = source.slice(source.lastIndexOf("<", index), source.indexOf(">", index) + 1);
        if (/aria-hidden/.test(tag) || /^<Icon[A-Z]/.test(tag)) continue;
        if (/ink-500-ok:/.test(line) || /ink-500-ok:/.test(lines[lineNo - 2] ?? "")) continue;

        violations.push(`${name}:${lineNo}  ${line.trim()}`);
      }
    }

    expect(
      violations,
      [
        "ink-500 measures 4.34:1 on paper-100 and 3.86:1 on paper-200 in Light —",
        "both under AA. On a sunken surface (paper-100, paper-200, any tint-*",
        "wash) informative text uses text-ink-600; ink-500 is for paper/paper-50.",
        "See the CONTRAST note in src/index.css. If the text really is decorative,",
        "mark the element aria-hidden or annotate the line with",
        "`ink-500-ok: <reason>`.",
        "",
        ...violations,
      ].join("\n"),
    ).toEqual([]);
  });
});

/**
 * A fixed-colour fill must take a fixed-colour foreground.
 *
 * The `ink` scale INVERTS per theme — `ink-900` is the near-black body step in
 * Classic/Light and the near-WHITE headings step in Dark. That is correct on a
 * `paper` surface, which inverts with it. It is a bug on a fill that does not
 * invert: `brand-*` and `accent-*` are literal brand values, identical in all
 * three themes, so an `ink` foreground over one of them lands wherever the
 * theme happens to put it.
 *
 * This is how the amber primary button shipped at 1.87:1 in Dark (8.08 Classic
 * / 8.75 Light), and the same shape as the Toast `bg-ink-900` defect. Both
 * were invisible to every other test in the suite.
 */
describe("fixed brand fills take fixed foregrounds", () => {
  const CONFIG = fs.readFileSync(path.resolve(SRC, "../tailwind.config.js"), "utf8");

  /** A literal hex step from one of tailwind.config.js's fixed ramps (`accent`, `brand`). */
  function fixedStep(ramp: string, step: number): Rgb {
    const block = CONFIG.slice(CONFIG.indexOf(`${ramp}: {`));
    const hex = block.slice(0, block.indexOf("}")).match(new RegExp(`\\b${step}:\\s*"#([0-9a-f]{6})"`, "i"))?.[1];
    expect(hex, `${ramp}-${step} missing from tailwind.config.js`).toBeTruthy();
    return [0, 2, 4].map((i) => parseInt(hex!.slice(i, i + 2), 16)) as Rgb;
  }

  /** The Tailwind colour name → CSS variable mapping for the control tokens. */
  const CONTROL_VARS: Record<string, string> = {
    control: /control:\s*\{\s*DEFAULT:\s*"rgb\(var\(--([\w-]+)\)/.exec(CONFIG)?.[1] ?? "",
    "control-strong": /control:\s*\{[^}]*strong:\s*"rgb\(var\(--([\w-]+)\)/.exec(CONFIG)?.[1] ?? "",
    "on-control": /"on-control":\s*"rgb\(var\(--([\w-]+)\)/.exec(CONFIG)?.[1] ?? "",
  };

  it("the primary and brand buttons are control fills with on-control ink that clears AA in every theme", () => {
    const button = fs.readFileSync(path.join(SRC, "components/Button.tsx"), "utf8");
    for (const variant of ["primary", "brand"]) {
      const classes = button.match(new RegExp(`${variant}:\\s*\\n?\\s*"([^"]+)"`))?.[1];
      expect(classes, `could not read the ${variant} variant's classes`).toBeTruthy();
      // The regression this block exists for: a theme-inverting ink foreground on a
      // fill that does not invert (the amber primary shipped at 1.87:1 in Dark).
      expect(classes, `${variant} pairs an ink foreground with a fixed fill`).not.toMatch(/(?<![\w:-])text-ink-\d+/);
      expect(classes).toMatch(/(?<![\w:-])bg-control(?![\w-])/);
      expect(classes).toMatch(/(?<![\w:-])text-on-control(?![\w-])/);
      expect(classes).toMatch(/hover:bg-control-strong(?![\w-])/);
    }

    for (const [name, vars] of Object.entries(CONTROL_VARS)) {
      expect(vars, `tailwind.config.js should map ${name} to a CSS variable`).toMatch(/^[\w-]+$/);
    }
    for (const [theme, t] of Object.entries(RESOLVED)) {
      const ink = t[CONTROL_VARS["on-control"]];
      for (const fill of ["control", "control-strong"]) {
        expect(
          contrast(ink, t[CONTROL_VARS[fill]]),
          `on-control on ${fill} in ${theme}`,
        ).toBeGreaterThanOrEqual(AA);
      }
    }
  });

  it("amber, still used for the Recovery Meter and warnings, keeps its fixed dark foreground", () => {
    // Any amber fill takes accent-950, never an ink step (see the sweep below).
    expect(contrast(fixedStep("accent", 950), fixedStep("accent", 400))).toBeGreaterThanOrEqual(AA);
    expect(contrast(fixedStep("accent", 950), fixedStep("accent", 500))).toBeGreaterThanOrEqual(AA);
  });

  it("no source pairs an ink foreground with a fixed brand fill", () => {
    const offenders: string[] = [];
    for (const { name, source } of SOURCES) {
      source.split("\n").forEach((line, i) => {
        // Same class attribute containing both a fixed fill and an ink text
        // token — both UNPREFIXED, i.e. applied in the same state. A
        // variant-prefixed pair (`aria-pressed:bg-brand-700` with
        // `aria-pressed:text-white`) is its own self-consistent state and
        // cannot be judged by scanning one line, so those are skipped, as the
        // ink-400/ink-500 sweeps above also do.
        for (const m of line.matchAll(/class(?:Name)?="([^"]*)"/g)) {
          const cls = m[1];
          const fill = cls.match(/(?<![\w:-])bg-(?:(?:accent|brand)-\d+|control(?:-strong)?(?![\w-]))/);
          const ink = cls.match(/(?<![\w:-])text-ink-\d+/);
          if (fill && ink) offenders.push(`${name}:${i + 1} — ${fill[0]} with ${ink[0]}`);
        }
      });
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("admin console contrast", () => {
  const styles = fs.readFileSync(path.join(SRC, "pages/admin/admin.css"), "utf8");

  function tokens(selector: string) {
    const rule = styles.indexOf(selector);
    expect(rule, selector).toBeGreaterThanOrEqual(0);
    const block = styles.slice(rule, styles.indexOf("\n}", rule));
    return Object.fromEntries(
      [...block.matchAll(/--([\w-]+):\s*(\d+) (\d+) (\d+);/g)].map(([, key, r, g, b]) => [key, [Number(r), Number(g), Number(b)] as Rgb]),
    );
  }

  const light = tokens(".admin-console {");
  const dark = { ...light, ...tokens('.admin-console[data-admin-theme="dark"] {') };
  for (const [theme, t] of Object.entries({ light, dark })) {
    it(`${theme}: text and status surfaces clear AA`, () => {
      for (const surface of ["paper", "paper-50", "paper-100", "paper-200"]) {
        for (const ink of ["ink-500", "ink-600", "ink-700", "ink-800", "ink-900", "ink-950", "brand-700"]) {
          expect(contrast(t[ink], t[surface]), `${ink} on ${surface}`).toBeGreaterThanOrEqual(AA);
        }
      }
      for (const tone of ["brand", "accent", "danger", "info", "neutral"]) {
        for (const surface of [`tint-${tone}`, "paper", "paper-50"]) {
          expect(contrast(t[`tone-${tone}`], t[surface]), `tone-${tone} on ${surface}`).toBeGreaterThanOrEqual(AA);
        }
      }
      for (const button of ["control", "control-strong"]) {
        expect(contrast(t["on-control"], t[button]), `on-control on ${button}`).toBeGreaterThanOrEqual(AA);
      }
      for (const surface of ["rail", "rail-hover", "rail-active"]) {
        for (const ink of ["rail-ink", "rail-muted", "rail-accent", "rail-warning"]) {
          expect(contrast(t[`console-${ink}`], t[`console-${surface}`]), `${ink} on ${surface}`).toBeGreaterThanOrEqual(AA);
        }
      }
    });

    it(`${theme}: focus, control outlines, and chart series clear non-text AA`, () => {
      for (const surface of ["paper", "paper-50", "paper-100"]) {
        for (const stroke of ["focus", "control-edge"]) {
          expect(contrast(t[stroke], t[surface]), `${stroke} on ${surface}`).toBeGreaterThanOrEqual(3);
        }
      }
      for (const series of ["receipt", "chat", "lookup", "category", "review"]) {
        expect(contrast(t[`console-chart-${series}`], t.paper), `chart ${series} on paper`).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
