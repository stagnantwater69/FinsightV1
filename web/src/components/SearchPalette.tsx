import { useEffect, useId, useMemo, useRef, useState, type ComponentType } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  CalendarClock,
  ChartLine,
  FileText,
  Flag,
  LayoutDashboard,
  Leaf,
  MessageCircle,
  Moon,
  Plus,
  ScanLine,
  Search,
  Settings,
  Store,
  Sun,
  Tag,
  Upload,
} from "lucide-react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { useExpenseCategories } from "../context/ExpenseCategoryContext";
import { useAiChat } from "../context/AiChatContext";
import { nextTheme, useTheme } from "../context/ThemeContext";
import { THEME_LABELS } from "../lib/appearance";
import { useDebounced } from "../lib/hooks";
import { useCachedFeed, useUpcomingExpenses } from "../pages/dashboard/useDashboardFeeds";
import { Money } from "./Money";
import type { FlaggedRecordCounts, RecordItem } from "../lib/types";

/** The ⌘K palette opened by GlobalSearch. See GlobalSearch for the overview. */

/** The entries that are not pages: they act instead of navigating. */
const ASK_FINSIGHT = "#ask-finsight";
const TOGGLE_THEME = "#toggle-theme";

type Icon = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

interface Destination {
  label: string;
  to: string;
  section: string;
  keywords: string;
}

/**
 * Every navigable destination, including the ones with no dedicated nav item.
 * The keyword lists carry the words someone would actually type ("dark mode",
 * "duplicates", "password") rather than only the page's own title.
 */
const DESTINATIONS: Destination[] = [
  { label: "Dashboard", to: "/dashboard", section: "Overview", keywords: "home summary overview alerts funds" },
  { label: "Records", to: "/records", section: "Overview", keywords: "expenses sales list table history" },
  { label: "Ask FinSight", to: ASK_FINSIGHT, section: "Overview", keywords: "ai chat assistant conversation ask question explain history" },
  { label: "Expense insight", to: "/insights/expense-behavior", section: "Insights", keywords: "expense behaviour trends categories unusual anomaly spending patterns where money went daily chart" },
  { label: "Payment calendar", to: "/calendar", section: "Insights", keywords: "calendar due dates upcoming payments recurring bills rent salary schedule closed days month" },
  { label: "Spending impact", to: "/insights/spending-impact", section: "Insights", keywords: "simulate what if afford purchase plan impact" },
  { label: "Recovery target", to: "/insights/recovery", section: "Insights", keywords: "daily target sales goal month coverage break even" },
  { label: "Month-end review", to: "/insights/recovery/month-end-review", section: "Insights", keywords: "recovery month summary recap last month coverage surplus shortfall suggested questions" },
  { label: "Recovery target notifications", to: "/business-profiles/:id/recovery-notifications", section: "Insights", keywords: "recovery alerts notify quiet hours frequency reminders coverage" },
  { label: "Add expense", to: "/records/expenses/new", section: "Actions", keywords: "new create spend cost" },
  { label: "Add sale", to: "/records/sales/new", section: "Actions", keywords: "new create revenue income takings" },
  { label: "Scan receipt", to: "/records/receipts/new", section: "Actions", keywords: "ocr photo camera capture" },
  { label: "Import CSV", to: "/records/csv-imports/new", section: "Actions", keywords: "upload spreadsheet excel bulk import file" },
  { label: "Add recurring payment", to: "/insights/recurring-schedules/new", section: "Actions", keywords: "recurring repeat schedule monthly weekly rent salary bill subscription due watch" },
  { label: "Needs review", to: "/records/flagged", section: "Actions", keywords: "flagged duplicates needs review large expense unusual scan issue findings queue" },
  { label: "Expense categories", to: "/records/categories", section: "Management", keywords: "category tags groups organise rent supplies" },
  { label: "Business profile", to: "/business-profiles", section: "Management", keywords: "business shop branch company funds expenses operating days threshold" },
  { label: "All businesses", to: "/business-profiles/all", section: "Management", keywords: "business shop branch switch archive company list compare" },
  { label: "Add business profile", to: "/business-profiles/new", section: "Management", keywords: "new business create shop branch" },
  { label: "My profile", to: "/profile", section: "Account", keywords: "account name email phone password personal details delete account devices" },
  { label: "Account settings", to: "/account-settings", section: "Account", keywords: "settings preferences guided tour walkthrough tutorial mascot daily message greeting" },
  { label: "Appearance", to: "/settings/appearance", section: "Account", keywords: "settings theme appearance dark light system palette colour color font text size roundness density glass motion" },
  { label: "Notifications", to: "/notifications", section: "Account", keywords: "alerts bell unread messages announcements" },
];

/** "Go to" on the empty palette: the main pages, with what each one holds. */
const GO_TO: { label: string; to: string; meta: string; icon: Icon }[] = [
  { label: "Dashboard", to: "/dashboard", meta: "Page", icon: LayoutDashboard },
  { label: "Records", to: "/records", meta: "Expenses · Sales · Categories · Needs review", icon: FileText },
  { label: "Expense insight", to: "/insights/expense-behavior", meta: "Unusual expenses · Findings · Recurring payments", icon: ChartLine },
  { label: "Payment calendar", to: "/calendar", meta: "Due dates · Recurring payments", icon: CalendarClock },
  { label: "Spending impact", to: "/insights/spending-impact", meta: "What-if purchases", icon: ChartLine },
  { label: "Recovery target", to: "/insights/recovery", meta: "Daily target · Month-end review", icon: ChartLine },
  { label: "Business profile", to: "/business-profiles", meta: "Funds · Operating days · All businesses", icon: Store },
  { label: "Settings", to: "/settings/appearance", meta: "My profile · Business profile · Account settings · Appearance", icon: Settings },
];

const ACTIONS: { label: string; to: string; icon: Icon }[] = [
  { label: "Add sale", to: "/records/sales/new", icon: Plus },
  { label: "Add expense", to: "/records/expenses/new", icon: Plus },
  { label: "Scan receipt", to: "/records/receipts/new", icon: ScanLine },
  { label: "Import CSV", to: "/records/csv-imports/new", icon: Upload },
  { label: "Add recurring payment", to: "/insights/recurring-schedules/new", icon: CalendarClock },
  { label: "Ask FinSight", to: ASK_FINSIGHT, icon: MessageCircle },
];

const SECTION_ICONS: Record<string, Icon> = {
  Overview: LayoutDashboard,
  Insights: ChartLine,
  Actions: Plus,
  Management: Store,
  Account: Settings,
  "Expense categories": Tag,
  "Business profiles": Store,
  Records: FileText,
  "Due soon": CalendarClock,
};

interface Result {
  id: string;
  label: string;
  meta?: string;
  trailing?: React.ReactNode;
  section: string;
  to: string;
  icon: Icon;
}

/** Same as RecurringAgenda's: a date-only value, so it renders in UTC. */
function formatDueDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

function matches(haystack: string, needle: string) {
  return haystack.toLowerCase().includes(needle);
}

export function SearchPalette({ leaving, onClose }: { leaving: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const { profiles, selected, selectProfile } = useBusinessProfiles();
  const { categories } = useExpenseCategories();
  const { openChat } = useAiChat();
  const { theme, toggleTheme } = useTheme();

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [recordResult, setRecordResult] = useState<{ query: string; items: RecordItem[] } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<{ query: string; message: string } | null>(null);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const searchId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const trimmed = query.trim();
  const debounced = useDebounced(trimmed, 220);
  const businessProfileId = selected?.id ?? null;
  const records = useMemo(() => (recordResult?.query === trimmed ? recordResult.items : []), [recordResult, trimmed]);

  // What needs the owner: the same cached feeds the dashboard and insights read.
  const { state: schedulesState } = useUpcomingExpenses(businessProfileId);
  const { state: flaggedState } = useCachedFeed<FlaggedRecordCounts>(
    "/records/flagged/count",
    businessProfileId === null ? null : { businessProfileId },
    businessProfileId,
    ["records", "financial"],
    { optional: true },
  );
  const schedules = useMemo(() => (schedulesState.data ?? []).filter((s) => s.isActive), [schedulesState.data]);
  const flaggedTotal = flaggedState.data?.total ?? 0;

  // A modal: the app behind it is inert while it is open, so screen readers
  // stay in the palette; Tab is wrapped by onDialogKeyDown. On unmount the app
  // comes back and focus returns to whatever opened the palette.
  // Cleared when the palette hands focus to the Ask FinSight drawer, which
  // focuses its own question box while the palette is still fading out.
  const restoreFocus = useRef(true);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    const app = document.getElementById("root");
    app?.setAttribute("inert", "");
    return () => {
      app?.removeAttribute("inert");
      if (restoreFocus.current && opener?.isConnected) opener.focus();
    };
  }, []);

  const dialogRef = useRef<HTMLDivElement>(null);
  function onDialogKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      if (query) setQuery("");
      else onClose();
    } else if (e.key === "Tab") {
      const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>("input, button:not([disabled])") ?? [])];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  }

  // ---- remote: records ----
  useEffect(() => {
    if (businessProfileId === null || debounced.length < 2) {
      setRecordResult(null);
      setSearchError(null);
      setSearching(false);
      return;
    }
    // AbortController rather than a "still the latest?" flag: it also stops
    // the browser holding open a request whose answer is already stale.
    const controller = new AbortController();
    setSearching(true);
    setSearchError(null);
    api
      .get<{ items: RecordItem[]; nextCursor: string | null }>("/records/search", {
        params: { businessProfileId, type: "all", keyword: debounced, limit: 6 },
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (!controller.signal.aborted) setRecordResult({ query: debounced, items: data.items });
      })
      .catch((err) => {
        if (!controller.signal.aborted) setSearchError({ query: debounced, message: getErrorMessage(err) });
      })
      .finally(() => {
        if (!controller.signal.aborted) setSearching(false);
      });
    return () => controller.abort();
  }, [debounced, businessProfileId, searchAttempt]);

  // ---- assemble ----
  const results = useMemo<Result[]>(() => {
    const q = trimmed.toLowerCase();
    const out: Result[] = [];
    const overdue = schedules.filter((s) => s.dueState === "OVERDUE");
    const dueSoon = schedules
      .filter((s) => s.dueState === "DUE_SOON")
      .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate));
    const upcoming = nextTheme(theme);
    const themeAction: Result = {
      id: "act:theme",
      label: `Switch to ${THEME_LABELS[upcoming].label.toLowerCase()} mode`,
      meta: "Action",
      section: "Actions",
      to: TOGGLE_THEME,
      icon: upcoming === "dark" ? Moon : upcoming === "classic" ? Leaf : Sun,
    };

    if (!q) {
      if (flaggedTotal > 0) {
        out.push({
          id: "wait:flagged",
          label: `${flaggedTotal} record${flaggedTotal === 1 ? "" : "s"} to review`,
          meta: "Records › Needs review",
          section: "Waiting for you",
          to: "/records/flagged",
          icon: Flag,
        });
      }
      if (overdue.length > 0) {
        out.push({
          id: "wait:overdue",
          label: `${overdue.length} overdue payment${overdue.length === 1 ? "" : "s"}`,
          meta: "Expense insight › Recurring payments",
          section: "Waiting for you",
          to: "/insights/expense-behavior/recurring",
          icon: CalendarClock,
        });
      }
      for (const s of dueSoon.slice(0, 3)) {
        out.push({
          id: `due:${s.id}`,
          label: s.label,
          meta: `Due ${formatDueDate(s.nextDueDate)} · ${s.categoryName}`,
          trailing: <Money value={s.expectedAmount} />,
          section: "Due soon",
          to: `/insights/recurring-schedules/${s.id}/edit`,
          icon: CalendarClock,
        });
      }
      for (const g of GO_TO) {
        out.push({ id: `go:${g.to}`, label: g.label, meta: g.meta, section: "Go to", to: g.to, icon: g.icon });
      }
      for (const a of ACTIONS) {
        out.push({ id: `act:${a.to}`, label: a.label, meta: "Action", section: "Actions", to: a.to, icon: a.icon });
      }
      out.push(themeAction);
      return out;
    }

    for (const d of DESTINATIONS) {
      // Destinations scoped to the active business need one to be selected,
      // or the path would keep a literal ":id".
      if (d.to.includes(":id") && !selected) continue;
      if (matches(d.label, q) || matches(d.keywords, q)) {
        out.push({
          id: `nav:${d.to}`,
          label: d.label,
          section: d.section,
          to: selected ? d.to.replace(":id", String(selected.id)) : d.to,
          meta: d.to === ASK_FINSIGHT ? "Open the assistant" : "Go to page",
          icon: d.to === ASK_FINSIGHT ? MessageCircle : (SECTION_ICONS[d.section] ?? ArrowRight),
        });
      }
    }
    if (matches(`${themeAction.label} theme dark light classic green mode`, q)) out.push(themeAction);

    for (const s of schedules) {
      if (matches(s.label, q) || matches(s.vendor ?? "", q)) {
        out.push({
          id: `due:${s.id}`,
          label: s.label,
          meta: `Due ${formatDueDate(s.nextDueDate)} · ${s.categoryName}`,
          trailing: <Money value={s.expectedAmount} />,
          section: "Recurring payments",
          to: `/insights/recurring-schedules/${s.id}/edit`,
          icon: CalendarClock,
        });
      }
    }

    for (const c of categories) {
      if (matches(c.name, q)) {
        out.push({
          id: `cat:${c.id}`,
          label: c.name,
          section: "Expense categories",
          // Deep-links into Records already filtered to the category.
          to: `/records?categoryId=${c.id}&type=expense`,
          meta: "View its records",
          icon: Tag,
        });
      }
    }

    for (const p of profiles) {
      if (matches(p.name, q) || matches(p.type, q)) {
        out.push({
          id: `biz:${p.id}`,
          label: p.name,
          section: "Business profiles",
          to: `/business-profiles`,
          meta: p.id === selected?.id ? `${p.type} · active` : `${p.type} · switch to this`,
          icon: Store,
        });
      }
    }

    // Records come last but keep their place: local matches are cut first,
    // so a broad query can never push the server's record hits off the list.
    const recordResults: Result[] = [];
    for (const r of records) {
      recordResults.push({
        id: `rec:${r.type}:${r.id}`,
        label: r.description,
        section: "Records",
        to: r.type === "expense" ? `/records/expenses/${r.id}/edit` : `/records/sales/${r.id}/edit`,
        meta: `${r.date.slice(0, 10)} · ${r.type === "expense" ? "Expense" : "Sale"}`,
        trailing: <Money value={r.amount} />,
        icon: FileText,
      });
    }

    return [...out.slice(0, 30 - recordResults.length), ...recordResults];
  }, [trimmed, categories, profiles, records, selected, schedules, flaggedTotal, theme]);

  // Reset the highlight whenever the result set changes, so Enter can never
  // fire whatever happened to be at the old index.
  useEffect(() => setActiveIndex(0), [results.length, trimmed]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  function go(result: Result) {
    // Choosing a business from search switches to it as well as navigating.
    if (result.id.startsWith("biz:")) selectProfile(Number(result.id.slice(4)));
    setQuery("");
    onClose();
    if (result.to === ASK_FINSIGHT) {
      // A drawer over the current page, so it must not navigate away.
      restoreFocus.current = false;
      openChat("Dashboard");
      return;
    }
    if (result.to === TOGGLE_THEME) {
      toggleTheme();
      return;
    }
    navigate(result.to);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (results.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + results.length) % results.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosen = results[activeIndex];
      if (chosen) go(chosen);
    }
  }

  const listboxId = `${searchId}-results`;
  const pending = searching || trimmed !== debounced;

  return (
    <div
      inert={leaving}
      className={`fixed inset-0 z-[60] flex items-start justify-center px-3 pt-[min(12vh,6rem)] ${leaving ? "animate-pop-out" : "animate-fade-in"}`}
    >
      <div aria-hidden className="absolute inset-0 bg-ink-950/40 backdrop-blur-[2px]" onMouseDown={onClose} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        onKeyDown={onDialogKeyDown}
        aria-label="Search FinSight"
        className={`relative flex max-h-[min(36rem,calc(100dvh-8rem))] w-full max-w-[40rem] flex-col overflow-hidden rounded-2xl border border-paper-200 bg-paper shadow-lg ${leaving ? "" : "animate-pop-down"}`}
      >
        <div className="flex items-center gap-3 border-b border-paper-200 px-4">
          <Search aria-hidden className="h-[18px] w-[18px] shrink-0 text-ink-500" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={results[activeIndex] ? `${searchId}-${activeIndex}` : undefined}
            aria-label="Search FinSight"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search records, payments, categories, pages…"
            className="min-h-[3.5rem] min-w-0 flex-1 border-0 bg-transparent text-[15px] text-ink-900 outline-none placeholder:text-ink-400 focus:ring-0 focus-visible:ring-0 focus-visible:ring-offset-0"
          />
          <button
            type="button"
            onClick={onClose}
            className="tap -mr-2 text-[11px] font-semibold text-ink-500 hover:text-ink-900"
          >
            {/* A small chip, as in the reference, inside a full 44px target. */}
            <span className="rounded-md border border-paper-200 px-1.5 py-0.5">esc</span>
            <span className="sr-only"> — close search</span>
          </button>
        </div>

        {results.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <Search aria-hidden className="mx-auto h-5 w-5 text-ink-500" />
            <p className="mt-3 text-sm font-semibold text-ink-900">
              {pending
                ? "Searching…"
                : searchError?.query === trimmed
                  ? "Record search could not finish."
                  : <>Nothing for “{trimmed}”</>}
            </p>
            {!pending && searchError?.query !== trimmed ? (
              <p className="mx-auto mt-1 max-w-xs text-xs text-ink-500">
                Try a record like Rice, a category like Supplies, or a page like Payment calendar.
              </p>
            ) : null}
          </div>
        ) : (
          <ul
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label="Search results"
            className="scroll-slim min-h-0 flex-1 overflow-y-auto p-2"
          >
            {results.map((result, index) => {
              const showSection = index === 0 || results[index - 1]!.section !== result.section;
              const active = index === activeIndex;
              const RowIcon = result.icon;
              return (
                <li key={result.id}>
                  {showSection ? (
                    <div role="presentation" className="px-2.5 pb-1.5 pt-3 text-[11px] font-bold uppercase tracking-[0.12em] text-ink-500">
                      {result.section}
                    </div>
                  ) : null}
                  <div
                    id={`${searchId}-${index}`}
                    role="option"
                    aria-selected={active}
                    data-index={index}
                    // Pointer, not focus: focus stays in the input so the
                    // arrow keys keep working while you scan the list.
                    onMouseEnter={() => setActiveIndex(index)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      go(result);
                    }}
                    className={`group flex min-h-[3.25rem] cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2 transition-colors ${
                      active ? "bg-paper-100" : ""
                    }`}
                  >
                    <RowIcon aria-hidden className="h-[18px] w-[18px] shrink-0 text-ink-500" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-semibold text-ink-900">{result.label}</span>
                      {result.meta ? <span className="block truncate text-xs text-ink-500">{result.meta}</span> : null}
                    </span>
                    {result.trailing ? (
                      <span className="shrink-0 text-[13px] font-medium text-ink-700">{result.trailing}</span>
                    ) : null}
                    <ArrowRight
                      aria-hidden
                      className={`h-4 w-4 shrink-0 text-ink-500 transition ${active ? "translate-x-0.5 opacity-100" : "opacity-60"}`}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {searchError?.query === trimmed ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-paper-200 px-3 py-2">
            <p role="alert" className="flex-1 text-xs text-tone-danger">Couldn't search records. {searchError.message}</p>
            <button type="button" disabled={searching} onClick={() => setSearchAttempt((value) => value + 1)} className="tap rounded-lg px-3 text-xs font-semibold text-tone-brand hover:bg-tint-brand">Retry record search</button>
          </div>
        ) : null}
        <div className="flex items-center gap-4 border-t border-paper-200 bg-paper-100 px-4 py-2.5 text-xs text-ink-600">
          <span className="flex items-center gap-1.5">
            <kbd className="rounded-md border border-paper-200 bg-paper px-1.5 py-0.5 font-sans font-semibold">↑↓</kbd> move
          </span>
          <span className="flex items-center gap-1.5">
            <kbd className="rounded-md border border-paper-200 bg-paper px-1.5 py-0.5 font-sans font-semibold">↵</kbd> open
          </span>
          {searching ? <span className="ml-auto">Searching records…</span> : null}
        </div>
      </div>
    </div>
  );
}
