import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../../components/Button";
import { SupportMessages, SupportReply } from "../../components/SupportThread";
import { SUPPORT_CATEGORY_LABEL, formatSupportTime } from "../../lib/support";
import { useToast } from "../../components/Toast";
import { getErrorMessage } from "../../lib/errors";
import type { SupportStatus } from "../../lib/types";
import { AdminPageHeader, LoadState, StatusChip } from "./AdminApp";
import { adminApi, fullName, useAdminData, type AdminSupportDetail } from "./adminApi";

export function AdminSupportPage() {
  const [params, setParams] = useSearchParams();
  const status = (params.get("status") === "RESOLVED" ? "RESOLVED" : "OPEN") as SupportStatus;
  const [openId, setOpenId] = useState<number | null>(null);
  const { data, loading, error, reload } = useAdminData(() => adminApi.supportTickets({ status }), `support-${status}`);

  return (
    <>
      <AdminPageHeader title="Support">
        Problems owners reported from the app. You see only what they wrote; replies show up on their Report a problem page.
      </AdminPageHeader>
      <div className="mb-4">
        <label className="sr-only" htmlFor="support-status">Show</label>
        <select
          id="support-status"
          value={status}
          onChange={(event) => {
            setOpenId(null);
            setParams({ status: event.target.value }, { replace: true });
          }}
          className="min-h-tap rounded-lg border border-control-edge bg-paper px-3 text-sm text-ink-800"
        >
          <option value="OPEN">Open</option>
          <option value="RESOLVED">Resolved</option>
        </select>
      </div>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <ul className="divide-y divide-paper-200 self-start rounded-xl border border-paper-200 bg-paper">
            {data.tickets.length === 0 ? <li className="p-6 text-center text-sm text-ink-500">Nothing here.</li> : null}
            {data.tickets.map((ticket) => (
              <li key={ticket.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(ticket.id)}
                  aria-current={openId === ticket.id ? "true" : undefined}
                  className={`flex min-h-tap w-full items-start justify-between gap-3 px-4 py-3 text-left hover:bg-paper-100 ${openId === ticket.id ? "bg-paper-100" : ""}`}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-ink-900">{ticket.subject}</span>
                    <span className="block truncate text-xs text-ink-500">
                      {fullName(ticket.user)} · {SUPPORT_CATEGORY_LABEL[ticket.category]} · {formatSupportTime(ticket.lastMessageAt)}
                    </span>
                  </span>
                  {ticket.unread > 0 ? <StatusChip status="PENDING" label={`${ticket.unread} new`} /> : null}
                </button>
              </li>
            ))}
          </ul>
          {openId !== null ? <TicketPanel key={openId} id={openId} onChanged={reload} /> : (
            <p className="hidden text-sm text-ink-500 lg:block">Choose a request to read it.</p>
          )}
        </div>
      ) : null}
    </>
  );
}

function TicketPanel({ id, onChanged }: { id: number; onChanged: () => void }) {
  const [ticket, setTicket] = useState<AdminSupportDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const show = useCallback((next: AdminSupportDetail) => {
    setTicket(next);
    const last = next.messages.at(-1);
    if (last) void adminApi.supportRead(next.id, last.id).catch(() => undefined);
  }, []);

  useEffect(() => {
    adminApi.supportTicket(id).then(show, (err: unknown) => setError(getErrorMessage(err)));
  }, [id, show]);

  if (error) return <p role="alert" className="text-sm text-tone-danger">{error}</p>;
  if (!ticket) return <p role="status" className="text-sm text-ink-500">Loading…</p>;

  const resolved = ticket.status === "RESOLVED";
  async function toggle() {
    setBusy(true);
    try {
      show(await adminApi.supportStatus(ticket!.id, resolved ? "OPEN" : "RESOLVED"));
      toast(resolved ? "Reopened" : "Marked resolved");
      onChanged();
    } catch (err) {
      toast(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={ticket.subject} className="space-y-4 rounded-xl border border-paper-200 bg-paper p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-ink-900">{ticket.subject}</h2>
          <p className="break-all text-sm text-ink-500">
            {fullName(ticket.user)} · {ticket.user.email} · {SUPPORT_CATEGORY_LABEL[ticket.category]}
          </p>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={() => void toggle()} disabled={busy}>
          {resolved ? "Reopen" : "Mark resolved"}
        </Button>
      </header>
      <SupportMessages messages={ticket.messages} viewer="admin" />
      <SupportReply
        onSend={async (body) => {
          show(await adminApi.supportReply(ticket.id, body));
          onChanged();
        }}
      />
    </section>
  );
}
