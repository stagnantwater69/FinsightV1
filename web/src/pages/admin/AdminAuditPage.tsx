import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../../components/Button";
import { TextInput } from "../../components/Field";
import { getErrorMessage } from "../../lib/errors";
import { useDebounced } from "../../lib/hooks";
import { AdminPageHeader, LoadState } from "./AdminPageParts";
import { AuditList } from "./AdminAuditList";
import { ACTION_LABEL, adminApi, useAdminData, type AuditEntry } from "./adminApi";

export function AdminAuditPage() {
  const [params, setParams] = useSearchParams();
  const action = (params.get("action") ?? "").slice(0, 60);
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
        Administrator actions, newest first. Search by reason, account ID, or request ID.
      </AdminPageHeader>
      <div className="admin-toolbar">
        <label className="sr-only" htmlFor="audit-search">Search reasons, account ids or request ids</label>
        <TextInput
          id="audit-search"
          type="search"
          placeholder="Search reason, account id or request id"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="max-w-sm flex-[1_1_15rem]"
        />
        <label className="sr-only" htmlFor="audit-action">Action</label>
        <select
          id="audit-action"
          value={action}
          onChange={(event) => {
            const next = new URLSearchParams(params);
            if (event.target.value) next.set("action", event.target.value);
            else next.delete("action");
            setParams(next, { replace: true });
          }}
          className="min-h-tap rounded-lg border border-control-edge bg-paper px-3 text-sm text-ink-800"
        >
          <option value="">All actions</option>
          {action && !Object.hasOwn(ACTION_LABEL, action) ? <option value={action}>{action}</option> : null}
          {Object.entries(ACTION_LABEL).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </div>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <section aria-label="Administrator actions" className="admin-panel px-4">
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
