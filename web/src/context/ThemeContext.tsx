import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  DEFAULT_APPEARANCE,
  applyAppearance,
  readAppearance,
  saveAppearance,
  THEME_PREFERENCES,
  type Appearance,
  type ThemePreference,
} from "../lib/appearance";

// Where the theme-switch reveal starts: the last press anywhere, so it works for
// every switcher without threading coordinates through. Keyboard switches start
// from wherever the pointer last was (the top-left corner before any press).
const lastPointer = { x: 0, y: 0 };
if (typeof window !== "undefined") {
  window.addEventListener(
    "pointerdown",
    (e) => {
      lastPointer.x = e.clientX;
      lastPointer.y = e.clientY;
    },
    { capture: true, passive: true },
  );
}

/**
 * Theme — Light, Dark or Classic (the original green FinSight look), or
 * System to follow the device. The top bar's button cycles the three.
 *
 * This writes `data-theme` onto <html> and remembers the choice. The colours
 * live in index.css as CSS custom properties, which the Tailwind `paper` /
 * `ink` / `tint` / `tone` / `edge` scales read at paint time, so no component
 * carries a `dark:` variant. Appearance preferences (lib/appearance.ts) are
 * applied here too, because several of them depend on the resolved theme.
 */

export const THEMES = ["light", "dark", "classic"] as const;
export type Theme = (typeof THEMES)[number];
const STORAGE_KEY = "finsight.theme";

function isPreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEME_PREFERENCES as readonly string[]).includes(value);
}

/** Reads the persisted choice. With none saved (or anything unexpected), Classic: the default theme (owner decision 2026-12-05). */
export function readStoredTheme(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isPreference(stored)) return stored;
  } catch {
    // Private browsing / storage disabled: the choice just isn't remembered.
  }
  return "classic";
}

/** The top bar button's cycle: Light → Dark → Classic → Light. */
export function nextTheme(current: string | undefined): Theme {
  return current === "light" ? "dark" : current === "dark" ? "classic" : "light";
}

function systemTheme(): Theme {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function resolve(preference: ThemePreference): Theme {
  return preference === "system" ? systemTheme() : preference;
}

interface ThemeContextValue {
  /** The theme on screen. */
  theme: Theme;
  /** What the owner picked, which may be "system". */
  preference: ThemePreference;
  setTheme: (preference: ThemePreference) => void;
  /** Steps Light → Dark → Classic (the top bar's theme button). */
  toggleTheme: () => void;
  appearance: Appearance;
  updateAppearance: (patch: Partial<Appearance>) => void;
  resetAppearance: () => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

export function ThemeProvider({ children }: { children: ReactNode }) {
  // Initialised from storage rather than corrected in an effect, so the first
  // React paint matches what the boot script in index.html put on <html>.
  const [preference, setPreference] = useState<ThemePreference>(readStoredTheme);
  const [theme, setResolved] = useState<Theme>(() => resolve(readStoredTheme()));
  const [appearance, setAppearance] = useState<Appearance>(readAppearance);
  const timerRef = useRef<number | undefined>(undefined);
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    applyAppearance(appearance, theme);
  }, [theme, appearance]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, preference);
    } catch {
      // A theme that doesn't persist is better than a crash.
    }
  }, [preference]);

  const switchTo = useCallback((next: Theme, nextPreference: ThemePreference) => {
    const root = document.documentElement;
    const calm =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || appearanceRef.current.motion === "calm";
    if (root.dataset.theme !== next && typeof document.startViewTransition === "function" && !calm) {
      // The new theme grows out of the last press as a circle. The DOM theme is
      // committed inside the callback so the snapshot already shows it.
      const { x, y } = lastPointer;
      const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      const transition = document.startViewTransition(() => {
        root.dataset.theme = next;
        applyAppearance(appearanceRef.current, next);
        flushSync(() => {
          setResolved(next);
          setPreference(nextPreference);
        });
      });
      transition.ready
        .then(() =>
          root.animate(
            { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
            { duration: 1200, easing: "cubic-bezier(.65,0,.35,1)", pseudoElement: "::view-transition-new(root)" },
          ),
        )
        .catch(() => {});
      return;
    }
    // The colour transition is enabled only for the length of the switch.
    // Left on permanently it would make every hover state feel laggy.
    root.classList.add("theme-switching");
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => root.classList.remove("theme-switching"), 260);
    setResolved(next);
    setPreference(nextPreference);
  }, []);

  const setTheme = useCallback((next: ThemePreference) => switchTo(resolve(next), next), [switchTo]);
  const toggleTheme = useCallback(() => {
    const next = nextTheme(document.documentElement.dataset.theme);
    switchTo(next, next);
  }, [switchTo]);

  const updateAppearance = useCallback((patch: Partial<Appearance>) => {
    setAppearance((prev) => {
      const next = { ...prev, ...patch };
      saveAppearance(next);
      return next;
    });
  }, []);

  const resetAppearance = useCallback(() => {
    saveAppearance(DEFAULT_APPEARANCE);
    setAppearance({ ...DEFAULT_APPEARANCE });
  }, []);

  // Follow the device while on System.
  useEffect(() => {
    if (preference !== "system" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => switchTo(query.matches ? "dark" : "light", "system");
    query.addEventListener?.("change", onChange);
    return () => query.removeEventListener?.("change", onChange);
  }, [preference, switchTo]);

  // A switch in another tab is reflected here too.
  useEffect(() => {
    function onStorage(e: StorageEvent) {
      if (e.key === STORAGE_KEY && isPreference(e.newValue)) {
        setPreference(e.newValue);
        setResolved(resolve(e.newValue));
      }
      if (e.key === "finsight.appearance") setAppearance(readAppearance());
    }
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <ThemeContext.Provider
      value={{ theme, preference, setTheme, toggleTheme, appearance, updateAppearance, resetAppearance }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within a ThemeProvider");
  return ctx;
}
