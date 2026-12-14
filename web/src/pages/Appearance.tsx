import { useId, useState, type ReactNode } from "react";
import { Monitor, Moon, RotateCcw, Sparkles, Sun } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { Card, PageHead } from "../components/ui";
import { Money } from "../components/Money";
import { SlidingIndicator } from "../components/SlidingIndicator";
import {
  BACKGROUNDS,
  PALETTES,
  THEME_LABELS,
  THEME_PREFERENCES,
  isHex,
  isOwnBackgroundUsable,
  type Appearance as Prefs,
} from "../lib/appearance";

/**
 * Settings → Appearance. Every control applies at once to the whole app
 * (ThemeContext writes it onto <html>) and is saved on this device.
 */
export function Appearance() {
  const { preference, setTheme, appearance: a, updateAppearance, resetAppearance } = useTheme();
  const set = (patch: Partial<Prefs>) => updateAppearance(patch);
  const palette = PALETTES.find((p) => p.primary === a.primary && p.secondary === a.secondary)?.id ?? null;

  return (
    <div className="max-w-6xl">
      <PageHead title="Appearance" subtitle="How FinSight looks on this device. Change a setting and the whole app follows." />

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_20rem] 2xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card className="p-2 sm:p-4">
          <div className="divide-y divide-paper-200">
            <Row label="Theme">
              <Segmented
                label="Theme"
                value={preference}
                onChange={setTheme}
                options={THEME_PREFERENCES.map((id) => ({
                  id,
                  label: THEME_LABELS[id].label,
                  icon: id === "light" ? Sun : id === "dark" ? Moon : Monitor,
                }))}
              />
            </Row>

            <Row label="Palette">
              <div role="radiogroup" aria-label="Palette" onKeyDown={radioKeys} className="flex flex-wrap gap-2">
                {PALETTES.map((p, i) => (
                  <Chip
                    key={p.id}
                    selected={palette === p.id}
                    tabIndex={radioTabIndex(palette === p.id, i, palette !== null)}
                    onClick={() => set({ palette: p.id, primary: p.primary, secondary: p.secondary })}
                  >
                    <span aria-hidden className="flex -space-x-1.5">
                      <Dot color={p.primary} />
                      <Dot color={p.secondary} />
                    </span>
                    {p.label}
                  </Chip>
                ))}
              </div>
            </Row>

            <Row label="Primary">
              <ColorField label="Primary colour" value={a.primary} onChange={(primary) => set({ primary, palette: "" })} />
            </Row>

            <Row label="Secondary & frame">
              <ColorField
                label="Secondary colour"
                value={a.secondary}
                onChange={(secondary) => set({ secondary, palette: "" })}
              />
            </Row>

            <Row label="Background">
              <div role="radiogroup" aria-label="Background" onKeyDown={radioKeys} className="flex flex-wrap gap-2">
                {BACKGROUNDS.map((b, i) => (
                  <Chip
                    key={b.id}
                    selected={!a.ownBackground && a.background === b.id}
                    tabIndex={radioTabIndex(!a.ownBackground && a.background === b.id, i, !a.ownBackground)}
                    onClick={() => set({ background: b.id, ownBackground: "" })}
                  >
                    <BackgroundSwatch light={b.light} dark={b.dark} />
                    {b.label}
                  </Chip>
                ))}
              </div>
            </Row>

            <Row label="Own background" hint="Light theme only">
              <ColorField
                label="Own background colour"
                value={a.ownBackground}
                placeholder="#edede9"
                optional
                validate={(hex) => (isOwnBackgroundUsable(hex) ? null : "Too dark for text to stay readable.")}
                onChange={(ownBackground) => set({ ownBackground })}
              />
            </Row>

            <Row label="Text size">
              <Segmented
                label="Text size"
                value={a.textSize}
                onChange={(textSize) => set({ textSize })}
                options={(["s", "m", "l", "xl"] as const).map((id) => ({ id, label: id.toUpperCase() }))}
              />
            </Row>

            <Row label="Glow">
              <Slider label="Glow" value={a.glow} min={0} max={100} unit="%" onChange={(glow) => set({ glow })} />
            </Row>

            <Row label="Heading font">
              <Segmented
                label="Heading font"
                value={a.headingFont}
                onChange={(headingFont) => set({ headingFont })}
                options={[
                  { id: "urbanist", label: "Urbanist" },
                  { id: "oswald", label: "Oswald" },
                ]}
              />
            </Row>

            <Row label="Style">
              <Segmented
                label="Style"
                value={a.style}
                onChange={(style) => set({ style })}
                options={[
                  { id: "solid", label: "Solid" },
                  { id: "glass", label: "Glass" },
                ]}
              />
            </Row>

            <Row label="Roundness">
              <Slider label="Roundness" value={a.roundness} min={4} max={24} unit="px" onChange={(roundness) => set({ roundness })} />
            </Row>

            <Row label="Density">
              <Segmented
                label="Density"
                value={a.density}
                onChange={(density) => set({ density })}
                options={[
                  { id: "comfortable", label: "Comfortable" },
                  { id: "compact", label: "Compact" },
                ]}
              />
            </Row>

            <Row label="Focus ring">
              <Slider label="Focus ring" value={a.focusRing} min={1} max={4} unit="px" onChange={(focusRing) => set({ focusRing })} />
            </Row>

            <Row label="Motion">
              <Segmented
                label="Motion"
                value={a.motion}
                onChange={(motion) => set({ motion })}
                options={[
                  { id: "full", label: "Full" },
                  { id: "calm", label: "Calm" },
                ]}
              />
            </Row>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-paper-100 px-4 py-2">
            <p className="flex items-center gap-2 text-sm text-ink-600">
              <Sparkles aria-hidden className="h-4 w-4" />
              Change a setting and the whole app follows.
            </p>
            <button
              type="button"
              onClick={() => {
                resetAppearance();
                setTheme("classic");
              }}
              className="tap gap-1.5 rounded-lg px-3 text-sm font-semibold text-ink-800 transition hover:bg-paper-200"
            >
              <RotateCcw aria-hidden className="h-4 w-4" />
              Reset
            </button>
          </div>
        </Card>

        <Preview />
      </div>
    </div>
  );
}

/* ---------------- rows and controls ---------------- */

/**
 * Radio-group keyboard behaviour for the custom groups below: one Tab stop
 * (the checked option), arrows move and select.
 */
function radioKeys(e: React.KeyboardEvent<HTMLElement>) {
  const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"];
  if (!keys.includes(e.key)) return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const at = radios.indexOf(document.activeElement as HTMLButtonElement);
  if (at === -1) return;
  e.preventDefault();
  const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
  const next = radios[(at + step + radios.length) % radios.length]!;
  next.focus();
  next.click();
}

/** The checked radio is the group's Tab stop; with none checked, the first is. */
function radioTabIndex(checked: boolean, index: number, anyChecked: boolean) {
  return checked || (!anyChecked && index === 0) ? 0 : -1;
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid gap-2 px-2 py-3.5 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-center sm:gap-4">
      <div>
        <div className="text-sm font-semibold text-ink-900">{label}</div>
        {hint ? <div className="text-xs text-ink-500">{hint}</div> : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { id: T; label: string; icon?: typeof Sun }[];
}) {
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={radioKeys} className={`relative gap-1 rounded-xl bg-paper-100 p-1 ${options.length === 4 ? "grid grid-cols-2 min-[520px]:inline-flex min-[520px]:flex-wrap" : "inline-flex flex-wrap"}`}>
      <SlidingIndicator activeKey={value} className="seg-thumb rounded-lg bg-paper shadow-sm" />
      {options.map((o, i) => {
        const Icon = o.icon;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={o.id === value}
            tabIndex={radioTabIndex(o.id === value, i, options.some((x) => x.id === value))}
            onClick={() => onChange(o.id)}
            className={`relative z-10 inline-flex min-h-tap items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold transition ${
              o.id === value ? "text-ink-900" : "text-ink-600 hover:text-ink-900"
            }`}
          >
            {Icon ? <Icon aria-hidden className="h-4 w-4" /> : null}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Chip({
  selected,
  tabIndex,
  onClick,
  children,
}: {
  selected: boolean;
  tabIndex: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      tabIndex={tabIndex}
      onClick={onClick}
      className={`inline-flex min-h-tap items-center gap-2 rounded-xl px-3 text-[13px] font-semibold text-ink-900 transition ${
        selected ? "bg-paper ring-2 ring-ink-900" : "bg-paper-100 ring-1 ring-paper-200 hover:ring-control-edge"
      }`}
    >
      {children}
    </button>
  );
}

function Dot({ color }: { color: string }) {
  return <span className="h-5 w-5 rounded-full ring-2 ring-paper" style={{ backgroundColor: color }} />;
}

function BackgroundSwatch({ light, dark }: { light: string | null; dark: string | null }) {
  const { theme } = useTheme();
  const color = (theme === "dark" ? dark : light) ?? (theme === "dark" ? "#121211" : "#f2f2f0");
  return <span aria-hidden className="h-5 w-5 rounded-md ring-1 ring-paper-200" style={{ backgroundColor: color }} />;
}

function ColorField({
  label,
  value,
  onChange,
  placeholder,
  optional = false,
  validate,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  placeholder?: string;
  optional?: boolean;
  validate?: (hex: string) => string | null;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  const problem =
    draft === null || (optional && draft === "")
      ? null
      : !isHex(draft)
        ? "Use a six-digit hex colour, like #1f4a3a."
        : (validate?.(draft) ?? null);

  function commit(next: string) {
    const hex = next.trim().toLowerCase();
    if ((optional && hex === "") || (isHex(hex) && !validate?.(hex))) {
      onChange(hex);
      setDraft(null);
    } else {
      setDraft(hex);
    }
  }

  return (
    <div>
      <div className="flex items-center gap-3">
        <input
          id={id}
          aria-label={label}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-error` : undefined}
          value={shown}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(e) => {
            setDraft(e.target.value);
            if (isHex(e.target.value.trim())) commit(e.target.value);
          }}
          onBlur={() => draft !== null && commit(draft)}
          className="min-h-tap w-36 rounded-[10px] border border-control-edge bg-paper px-3 font-mono text-sm text-ink-900 placeholder:text-ink-400"
        />
        <label className="relative h-10 w-10 shrink-0 cursor-pointer rounded-full ring-1 ring-paper-200 focus-within:ring-[length:var(--focus-ring)] focus-within:ring-focus focus-within:ring-offset-2" style={{ backgroundColor: isHex(value) ? value : "transparent" }}>
          <span className="sr-only">{`${label} picker`}</span>
          <input
            type="color"
            value={isHex(value) ? value : placeholder ?? "#000000"}
            onChange={(e) => commit(e.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>
        {optional && value ? (
          <button type="button" onClick={() => commit("")} className="tap rounded-lg px-2 text-sm font-semibold text-ink-600 hover:text-ink-900">
            Clear
          </button>
        ) : null}
      </div>
      {problem ? (
        <p id={`${id}-error`} role="alert" className="mt-1.5 text-xs text-tone-danger">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex items-center gap-4">
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-11 min-w-0 flex-1 accent-[rgb(var(--control))]"
      />
      <span className="w-14 shrink-0 rounded-lg bg-paper-100 py-1 text-center text-xs font-bold tabular-nums text-ink-900">
        {value}
        {unit}
      </span>
    </div>
  );
}

/* ---------------- preview ---------------- */

const BARS = [38, 62, 45, 80, 58, 92, 70];

function Preview() {
  const { profile } = useAuth();
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const name = profile?.firstName?.trim();

  return (
    <Card className="p-5 xl:sticky xl:top-[calc(var(--topbar-h)+1rem)]">
      <div className="text-xs font-bold uppercase tracking-[0.14em] text-ink-500">Preview</div>
      {/* A picture of the current settings, not something to use. */}
      <div aria-hidden className="mt-3 space-y-3">
        <div className="flex items-center gap-2.5">
          <img src="/newmascotlogo.png" alt="" className="h-8 w-8 rounded-lg object-contain" />
          <span className="font-display text-lg font-semibold text-ink-900">
            {greeting}
            {name ? `, ${name}` : ""}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <div className="rounded-2xl border border-paper-200 bg-paper p-3.5">
            <div className="text-xs font-semibold text-ink-500">Sales today</div>
            <div className="mt-2 text-xl font-semibold text-ink-900"><Money value={2450} /></div>
          </div>
          <div className="rounded-2xl bg-control p-3.5 text-on-control">
            <div className="text-xs font-semibold opacity-80">Budget used</div>
            <div className="figure mt-2 text-xl font-semibold">62%</div>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs font-semibold">
          <span className="rounded-lg bg-tint-neutral px-2 py-1" style={{ color: "rgb(var(--sev-good-ink))" }}>On track</span>
          <span className="rounded-lg bg-tint-accent px-2 py-1 text-tone-accent">Due soon</span>
          <span className="rounded-lg bg-tint-danger px-2 py-1 text-tone-danger">Overdue</span>
          <span className="rounded-lg bg-control px-2 py-1 text-on-control">Selected</span>
        </div>
        <div className="flex min-h-tap items-center rounded-[10px] border border-control-edge bg-paper px-3 text-sm text-ink-500">Search FinSight</div>
        <div className="flex h-24 items-end gap-1.5 rounded-xl bg-paper-100 p-3">
          {BARS.map((h, i) => (
            <span
              key={i}
              className="flex-1 rounded-t-md"
              style={{ height: `${h}%`, backgroundColor: `rgb(var(${i === BARS.length - 2 ? "--chart-emphasis" : "--chart-muted"}))` }}
            />
          ))}
        </div>
        <div className="flex gap-2">
          <span className="inline-flex min-h-[2.25rem] items-center rounded-xl bg-control px-3.5 text-sm font-semibold text-on-control">Primary</span>
          <span className="inline-flex min-h-[2.25rem] items-center rounded-[10px] border border-control-edge bg-paper px-3.5 text-sm font-semibold text-ink-700">Secondary</span>
        </div>
      </div>
      <p className="sr-only">A sample of cards, labels, a chart and buttons drawn with your current appearance settings.</p>
    </Card>
  );
}

