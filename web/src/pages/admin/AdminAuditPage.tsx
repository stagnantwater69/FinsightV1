import { useState } from "react";
import { Button } from "../../components/Button";
import { TextInput } from "../../components/Field";
import { getErrorMessage } from "../../lib/errors";
import { useDebounced } from "../../lib/hooks";
import { AdminPageHeader, LoadState } from "./AdminApp";
import { ACTION_LABEL, adminApi, describeChange, formatWhen, fullName, useAdminData, type AuditEntry } from "./adminApi";

export function AuditList({ entries, empty, showTarget = true }: { entries: AuditEntry[]; empty: string; showTarget?: boolean }) {
  if (entries.length === 0) return <p className="py-6 text-center text-sm text-ink-500">{empty}</p>;
  return (
    <ul className="divide-y divide-paper-200">
      {entries.map((entry) => (
        <li key={entry.id} className="py-2.5 text-sm">
          <p className="font-semibold text-ink-900">
            {ACTION_LABEL[entry.action] ?? entry.action}
            {showTarget ? (
              <span className="font-normal text-ink-500"> · {entry.targetType === "payment" ? "payment" : "account"} #{entry.targetId}</span>
            ) : null}
            {describeChange(entry) ? <span className="font-normal text-ink-500"> · {describeChange(entry)}</span> : null}
          </p>
          <p className="text-ink-700">“{entry.reason}”</p>
          <p className="text-xs text-ink-500">
            {entry.actor ? fullName(entry.actor) : entry.actorId === null ? "Server console" : `Admin #${entry.actorId}`} ·{" "}
            {formatWhen(entry.createdAt)}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function AdminAuditPage() {
  const [action, setAction] = useState("");
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 300);
  const { data, loading, error, reload } = useAdminData(() => adminApi.auditLog({ action: action || undefined, q: q || undefined }), `${action}|${q}`);
  const [more, setMore] = useState<{ key: string; entries: AuditEntry[]; nextCursor: number | null } | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const key = `${action}|${q}`;
  const extra = more?.key === key ? more : null;
  const entries = [...(data?.entries ?? []), ...(extra?.entries ?? [])];
  const nextCursor = extra ? extra.nextCursor : (data?.nextCursor ?? null);

  async function loadMore() {
    if (nextCursor === null || loadingMore) return;
    setMoreError(null);
    setLoadingMore(true);
    const pageKey = key;
    try {
      const page = await adminApi.auditLog({ action: action || undefined, q: q || undefined, cursor: nextCursor });
      // Appended only to the list it was asked for; a filter changed meanwhile drops it.
      setMore((prev) => {
        const base = prev?.key === pageKey ? prev.entries : [];
        return { key: pageKey, entries: [...base, ...page.entries], nextCursor: page.nextCursor };
      });
    } catch (err) {
      setMoreError(getErrorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <>
      <AdminPageHeader title="Audit log">
        Every administrator action, newest first. Rows cannot be edited or deleted, including by administrators.
      </AdminPageHeader>
      <div className="mb-4 flex flex-wrap gap-2">
        <label className="sr-only" htmlFor="audit-search">Search reasons, account ids or request ids</label>
        <TextInput
          id="audit-search"
          type="search"
          placeholder="Search reason, account id or request id"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="max-w-sm flex-1"
        />
        <label className="sr-only" htmlFor="audit-action">Action</label>
        <select
          id="audit-action"
          value={action}
          onChange={(event) => setAction(event.target.value)}
          className="min-h-tap rounded-lg border border-control-edge bg-paper px-3 text-sm text-ink-800"
        >
          <option value="">All actions</option>
          {Object.entries(ACTION_LABEL).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </div>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <section className="rounded-xl border border-paper-200 bg-paper px-4">
          <AuditList entries={entries} empty={q || action ? "No entries match." : "No administrator has changed anything yet."} />
        </section>
      ) : null}
      {moreError ? <p role="alert" className="mt-2 text-sm text-tone-danger">{moreError}</p> : null}
      {nextCursor !== null && data ? (
        <div className="mt-3 flex justify-center">
          <Button type="button" variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Show older entries"}
          </Button>
        </div>
      ) : null}
    </>
  );
}
