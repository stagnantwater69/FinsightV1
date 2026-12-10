import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../../components/Button";
import { SupportMessages, SupportReply } from "../../components/SupportThread";
import { SUPPORT_CATEGORY_LABEL, formatSupportTime } from "../../lib/support";
import { useToast } from "../../components/Toast";
import { getErrorMessage } from "../../lib/errors";
import type { SupportStatus } from "../../lib/types";
import { AdminModal, AdminPageHeader, LoadState, StatusChip } from "./AdminPageParts";
import { adminApi, fullName, useAdminData, type AdminSupportDetail } from "./adminApi";

export function AdminSupportPage({ onUnreadChanged }: { onUnreadChanged?: () => void }) {
  const [params, setParams] = useSearchParams();
  const status: SupportStatus = params.get("status") === "RESOLVED" ? "RESOLVED" : "OPEN";
  const [openId, setOpenId] = useState<number | null>(null);
  const { data, loading, error, reload } = useAdminData(() => adminApi.supportTickets({ status }), `support-${status}`);
  const refreshInbox = useCallback(() => {
    reload();
    onUnreadChanged?.();
  }, [reload, onUnreadChanged]);

  return (
    <>
      <AdminPageHeader title="Support">Read and reply to requests submitted from the owner app.</AdminPageHeader>
      <div className="admin-toolbar">
        <label htmlFor="support-status" className="font-semibold">Request status</label>
        <select
          id="support-status"
          value={status}
          onChange={(event) => {
            setOpenId(null);
            setParams({ status: event.target.value }, { replace: true });
          }}
          className="min-h-tap rounded-lg border border-control-edge bg-paper px-3 text-ink-800"
        >
          <option value="OPEN">Open</option>
          <option value="RESOLVED">Resolved</option>
        </select>
      </div>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <section className="admin-panel min-w-0 self-start" aria-labelledby="support-inbox">
            <h2 id="support-inbox" className="border-b border-paper-200 bg-paper-100 px-4 py-3 font-bold">
              {status === "OPEN" ? "Open requests" : "Resolved requests"}
            </h2>
            {data.tickets.length === 0 ? (
              <p className="p-4 text-ink-500">No {status === "OPEN" ? "open" : "resolved"} requests.</p>
            ) : (
              <ul className="divide-y divide-paper-200">
                {data.tickets.map((ticket) => (
                  <li key={ticket.id}>
                    <button
                      type="button"
                      onClick={() => setOpenId(ticket.id)}
                      aria-current={openId === ticket.id ? "true" : undefined}
                      className="admin-ticket flex min-h-tap w-full items-start justify-between gap-3 px-4 py-3 text-left hover:bg-paper-100"
                    >
                      <span className="min-w-0">
                        <span className="block break-words font-semibold text-ink-900">{ticket.subject}</span>
                        <span className="block text-xs text-ink-500">
                          {fullName(ticket.user)} · {SUPPORT_CATEGORY_LABEL[ticket.category]} · {formatSupportTime(ticket.lastMessageAt)}
                        </span>
                      </span>
                      {ticket.unread > 0 ? <StatusChip status="PENDING" label={`${ticket.unread} unread`} /> : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {openId !== null ? <TicketPanel key={openId} id={openId} onChanged={refreshInbox} /> : (
            <p className="admin-panel hidden self-start p-4 text-ink-500 lg:block">Choose a request to read it.</p>
          )}
        </div>
      ) : null}
    </>
  );
}

function TicketPanel({ id, onChanged }: { id: number; onChanged: () => void }) {
  const { data, loading, error, reload } = useAdminData(() => adminApi.supportTicket(id), `ticket-${id}`);
  const [fresh, setFresh] = useState<AdminSupportDetail | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [changingStatus, setChangingStatus] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const toast = useToast();
  const ticket = fresh ?? data;

  const markRead = useCallback((next: AdminSupportDetail) => {
    const last = next.messages.at(-1);
    if (last) void adminApi.supportRead(next.id, last.id).then(onChanged, () => undefined);
  }, [onChanged]);

  useEffect(() => {
    if (!data) return;
    markRead(data);
    heading.current?.focus();
  }, [data, markRead]);

  if (!ticket) return <LoadState loading={loading} error={error} onRetry={reload} />;

  const resolved = ticket.status === "RESOLVED";
  async function toggle() {
    setChangingStatus(true);
    setStatusError(null);
    try {
      setFresh(await adminApi.supportStatus(id, resolved ? "OPEN" : "RESOLVED"));
      toast(resolved ? "Reopened" : "Marked resolved");
      onChanged();
    } catch (err) {
      setStatusError(getErrorMessage(err));
    } finally {
      setChangingStatus(false);
    }
  }

  return (
    <section aria-label={ticket.subject} className="admin-panel admin-support-thread min-w-0 space-y-4 p-4">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-paper-200 pb-3">
        <div className="min-w-0">
          <h2 ref={heading} tabIndex={-1} className="break-words text-lg font-bold text-ink-900">{ticket.subject}</h2>
          <p className="break-all text-ink-500">
            {fullName(ticket.user)} · {ticket.user.email} · {SUPPORT_CATEGORY_LABEL[ticket.category]}
          </p>
        </div>
        <div>
          <Button type="button" variant="secondary" size="sm" onClick={() => void toggle()} disabled={changingStatus}>
            {resolved ? "Reopen" : "Mark resolved"}
          </Button>
          {statusError ? <p role="alert" className="mt-1 text-tone-danger">{statusError}</p> : null}
        </div>
      </header>
      <SupportMessages messages={ticket.messages} viewer="admin" />
      <div className="flex justify-end border-t border-paper-200 pt-3">
        <Button type="button" onClick={() => setReplyOpen(true)}>Reply</Button>
      </div>
      <AdminModal open={replyOpen} onClose={() => setReplyOpen(false)} busy={sending} title="Reply to support request">
        <SupportReply
          onSend={async (body) => {
            setSending(true);
            try {
              const updated = await adminApi.supportReply(id, body);
              setFresh(updated);
              markRead(updated);
              setReplyOpen(false);
            } finally {
              setSending(false);
            }
          }}
        />
      </AdminModal>
    </section>
  );
}
