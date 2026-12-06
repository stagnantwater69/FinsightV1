import { Leaf } from "lucide-react";
import { nextTheme, useTheme } from "../context/ThemeContext";
import { THEME_LABELS } from "../lib/appearance";
import { IconMoon, IconSun } from "./icons";

/**
 * The top bar's theme button: each press steps Light → Dark → Classic (the
 * original green FinSight look) → Light, and the new theme grows out of the
 * button as a circle (ThemeContext). No menu. The icon shows where the next
 * press takes you — a moon in Light, a leaf in Dark, a sun in Classic.
 * System and the other appearance options live in Settings → Appearance.
 */
export function ThemeSwitcher({ className = "" }: { className?: string }) {
  const { theme, toggleTheme } = useTheme();
  const upcoming = nextTheme(theme);
  const Icon = upcoming === "dark" ? IconMoon : upcoming === "classic" ? Leaf : IconSun;
  const label = `Theme: ${THEME_LABELS[theme].label}. Switch to ${THEME_LABELS[upcoming].label}`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={toggleTheme}
      className={`tap h-11 w-11 rounded-xl border border-paper-200/70 bg-paper/70 text-ink-600 shadow-sm backdrop-blur transition hover:bg-paper hover:text-ink-900 ${className}`}
    >
      <Icon aria-hidden className="h-[18px] w-[18px]" />
    </button>
  );
}
