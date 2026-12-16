import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { FileSpreadsheet, Pencil, Plus, RotateCcw, Trash2, Undo2, type LucideIcon } from "lucide-react";
import { Button } from "../../components/Button";
import { SelectInput } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { PAGE_SIZES, Pagination } from "../../components/Pagination";
import { LoadingRows } from "../../components/Skeleton";
import { api } from "../../lib/api";
import {
  activityKind,
  activitySource,
  activitySummary,
  activityTitle,
  changeLabel,
  changeValue,
  type ActivityItem,
} from "../../lib/activityHistory";
import { formatCalendarDate, toLocalIsoDate } from "../../lib/dates";
import { getErrorMessage } from "../../lib/errors";
import { CSV_IMPORT_HISTORY_PATH } from "../../lib/importHistory";
import { useImportHistoryPage } from "../../lib/useImportHistoryPage";

const ICONS: Record<ReturnType<typeof activityKind>, LucideIcon> = {
  added: Plus,
  edited: Pencil,
  deleted: Trash2,
  restored: RotateCcw,
  imported: FileSpreadsheet,
  undone: Undo2,
};

// Colour only where it means something: removals in red, additions in the brand teal.
const ICON_TONE: Record<ReturnType<typeof activityKind>, string> = {
  added: "text-tone-brand",
  restored: "text-tone-brand",
  imported: "text-tone-brand",
  deleted: "text-tone-danger",
  undone: "text-tone-danger",
  edited: "text-ink-500",
};

const RANGES = [
  { id: "any", label: "Any time", hours: 0 },
  { id: "24h", label: "Last 24 hours", hours: 24 },
  { id: "7d", label: "Last 7 days", hours: 24 * 7 },
  { id: "30d", label: "Last 30 days", hours: 24 * 30 },
] as const;
type RangeId = typeof RANGES[number]["id"];

function timeOf(iso: string, timeZone: string | undefined) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone }).format(new Date(iso));
}

function dayHeading(key: string, timeZone: string | undefined) {
  const today = toLocalIsoDate(new Date(), timeZone);
  const yesterday = toLocalIsoDate(new Date(Date.now() - 24 * 60 * 60 * 1000), timeZone);
  if (key === today) return "Today";
  if (key === yesterday) return "Yesterday";
  return formatCalendarDate(key);
}

/** All activity or only record changes, newest first, grouped by the day they happened. */
export function ActivityTimeline({ businessProfileId, timeZone, tab }: { businessProfileId: number; timeZone: string | undefined; tab: "all" | "records" }) {
  const [range, setRange] = useState<RangeId>("any");
  // Fixed when the range is picked, so paging through results keeps the same window.
  const filters = useMemo((): Record<string, string> => {
    const hours = RANGES.find((option) => option.id === range)!.hours;
    return hours ? { dateFrom: new Date(Date.now() - hours * 60 * 60 * 1000).toISOString() } : {};
  }, [range]);
  const history = useImportHistoryPage<ActivityItem>(businessProfileId, tab, filters);

  const groups = useMemo(() => {
    const byDay = new Map<string, ActivityItem[]>();
    for (const item of history.items) {
      const key = toLocalIsoDate(new Date(item.createdAt), timeZone);
      byDay.set(key, [...byDay.get(key) ?? [], item]);
    }
    return [...byDay];
  }, [history.items, timeZone]);

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-paper-200 px-4 py-3 sm:px-5">
        <label className="flex items-center gap-2 text-sm text-ink-700">
          <span>Show</span>
          <SelectInput value={range} onChange={(event) => setRange(event.target.value as RangeId)} className="w-auto">
            {RANGES.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </SelectInput>
        </label>
      </div>

      {groups.map(([day, items]) => (
        <section key={day} aria-label={dayHeading(day, timeZone)}>
          <h3 className="bg-paper-50 px-4 py-2 text-xs font-semibold text-ink-600 sm:px-5">{dayHeading(day, timeZone)}</h3>
          <ul className="divide-y divide-paper-200">
            {items.map((item) => <li key={item.id}><ActivityEntry item={item} timeZone={timeZone} /></li>)}
          </ul>
        </section>
      ))}

      {history.loading ? <LoadingRows label="Loading activity…" /> : null}
      {history.error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 p-4">
          <p role="alert" className="text-sm text-tone-danger">{history.error}</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => history.reload()}>Try again</Button>
        </div>
      ) : !history.loading && history.items.length === 0 ? (
        <div className="p-5 text-sm">
          <p className="font-semibold text-ink-900">{range === "any" ? "No activity yet" : "No activity in this period"}</p>
          <p className="mt-1 text-ink-600">
            {range === "any" ? "Changes to your records will appear here." : "Try a longer period."}
          </p>
        </div>
      ) : null}
      {history.totalCount >= PAGE_SIZES[0] ? (
        <Pagination page={history.page} pageSize={history.pageSize} totalItems={history.totalCount}
          onPageChange={history.setPage} onPageSizeChange={history.changePageSize} itemNoun="activities" idPrefix={`activity-${tab}`} />
      ) : null}
      <p className="border-t border-paper-200 px-4 py-3 text-xs text-ink-500 sm:px-5">
        Changes made before Activity history was turned on aren’t listed. Receipt scans and CSV imports keep their full history in their own tabs.
      </p>
    </div>
  );
}

/** One change: what happened, to what, how much, when. Edits open to show each field before and after. */
export function ActivityEntry({ item, timeZone, showDay = false }: { item: ActivityItem; timeZone: string | undefined; showDay?: boolean }) {
  const kind = activityKind(item);
  const Icon = ICONS[kind];
  const summary = activitySummary(item);
  const source = activitySource(item);
  const changes = item.details?.changes ?? [];
  const recordDate = item.details?.date;
  const when = showDay
    ? `${formatCalendarDate(toLocalIsoDate(new Date(item.createdAt), timeZone))}, ${timeOf(item.createdAt, timeZone)}`
    : timeOf(item.createdAt, timeZone);

  return (
    <div className="flex gap-3 px-4 py-3 sm:px-5">
      <Icon aria-hidden size={18} className={`mt-0.5 shrink-0 ${ICON_TONE[kind]}`} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <p className="text-sm font-semibold text-ink-900">{activityTitle(item)}</p>
          <time dateTime={item.createdAt} className="text-xs text-ink-500">{when}</time>
        </div>
        <p className="break-words text-sm text-ink-700">{item.label}</p>
        {summary ? <p className="figure text-sm text-ink-800">{summary}</p> : null}
        {source || recordDate ? (
          <p className="mt-0.5 text-xs text-ink-500">
            {[source, recordDate && item.entityType !== "CSV_IMPORT" ? `Record date ${formatCalendarDate(recordDate)}` : null].filter(Boolean).join(" · ")}
          </p>
        ) : null}
        {item.entityType === "CSV_IMPORT" ? (
          <Link to={CSV_IMPORT_HISTORY_PATH} className="link-action mt-1 inline-block text-xs">View imports</Link>
        ) : null}
        {changes.length > 0 ? (
          <details className="mt-1 text-xs">
            <summary className="tap-inline cursor-pointer font-semibold text-tone-brand">
              {changes.length === 1 ? "1 change" : `${changes.length} changes`}
            </summary>
            <table className="mt-2 w-full max-w-md text-left">
              <thead>
                <tr className="text-ink-500">
                  <th scope="col" className="py-1 pr-3 font-medium">Field</th>
                  <th scope="col" className="py-1 pr-3 font-medium">Before</th>
                  <th scope="col" className="py-1 font-medium">After</th>
                </tr>
              </thead>
              <tbody>
                {changes.map((change) => (
                  <tr key={change.field} className="align-top text-ink-800">
                    <th scope="row" className="py-1 pr-3 font-medium">{changeLabel(change)}</th>
                    <td className={`break-words py-1 pr-3 ${change.field === "amount" ? "figure" : ""}`}>{changeValue(change, "from")}</td>
                    <td className={`break-words py-1 ${change.field === "amount" ? "figure" : ""}`}>{changeValue(change, "to")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        ) : null}
      </div>
    </div>
  );
}

/** One record's trail, oldest first, from the Records page. */
export function RecordHistoryModal({ record, businessProfileId, timeZone, onClose }: {
  record: { id: number; type: "expense" | "sales"; description: string } | null;
  businessProfileId: number;
  timeZone: string | undefined;
  onClose: () => void;
}) {
  const [state, setState] = useState<{ key: string; items: ActivityItem[]; error: string | null } | null>(null);
  const key = record ? `${businessProfileId}:${record.type}:${record.id}` : "";

  useEffect(() => {
    if (!record) return;
    const controller = new AbortController();
    const kind = record.type === "expense" ? "EXPENSE" : "SALE";
    api.get<{ items: ActivityItem[] }>(`/activity-history/records/${kind}/${record.id}`, { params: { businessProfileId }, signal: controller.signal })
      .then(({ data }) => setState({ key, items: data.items, error: null }))
      .catch((error) => { if (!controller.signal.aborted) setState({ key, items: [], error: getErrorMessage(error) }); });
    return () => controller.abort();
  }, [record, businessProfileId, key]);

  const current = state?.key === key ? state : null;
  return (
    <Modal open={record !== null} onClose={onClose} title="Record history" subtitle={record?.description}>
      {!current ? <LoadingRows label="Loading history…" /> : current.error ? (
        <p role="alert" className="text-sm text-tone-danger">{current.error}</p>
      ) : current.items.length === 0 ? (
        <p className="text-sm text-ink-600">No changes recorded yet. Activity history only covers changes made since it was turned on.</p>
      ) : (
        <ol className="-mx-4 divide-y divide-paper-200 sm:-mx-5">
          {current.items.map((item) => <li key={item.id}><ActivityEntry item={item} timeZone={timeZone} showDay /></li>)}
        </ol>
      )}
    </Modal>
  );
}
