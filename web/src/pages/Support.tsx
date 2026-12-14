import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Button } from "../components/Button";
import { Card, PageHead } from "../components/ui";
import { LoadingRows, SkeletonLine } from "../components/Skeleton";
import { Field, FormError, SelectInput, TextInput, Textarea } from "../components/Field";
import { SupportMessages, SupportReply } from "../components/SupportThread";
import { SUPPORT_CATEGORY_LABEL, SUPPORT_MAX_LENGTH, formatSupportTime } from "../lib/support";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import type { SupportCategory, SupportTicketDetail, SupportTicketSummary } from "../lib/types";

/** "Report a problem": the owner's requests to FinSight support, and the replies. */
export function Support() {
  const { id } = useParams();
  return id ? <SupportTicketView id={Number(id)} /> : <SupportHome />;
}

function SupportHome() {
  const [tickets, setTickets] = useState<SupportTicketSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    api.get<{ tickets: SupportTicketSummary[] }>("/support/tickets").then(
      (res) => setTickets(res.data.tickets),
      (err: unknown) => setError(getErrorMessage(err)),
    );
  }, []);

  return (
    <div className="max-w-6xl space-y-5">
      <PageHead title="Report a problem" subtitle="Tell us what went wrong. FinSight's team replies here." />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <NewRequest onCreated={(ticket) => navigate(`/support/${ticket.id}`)} />
        <Card className="min-w-0 p-4 sm:p-5">
          <h2 className="text-lg font-bold text-ink-900">Your requests</h2>
          {error ? (
            <p role="alert" className="mt-3 text-sm text-tone-danger">{error}</p>
          ) : tickets === null ? (
            <LoadingRows label="Loading support requests…" className="mt-2" />
          ) : tickets.length === 0 ? (
            <p className="mt-3 text-sm text-ink-500">None yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-paper-200">
              {tickets.map((ticket) => (
                <li key={ticket.id}>
                  <Link to={`/support/${ticket.id}`} className="flex min-h-tap items-center justify-between gap-3 py-3 hover:underline">
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-ink-900">{ticket.subject}</span>
                      <span className="block text-xs text-ink-500">
                        {ticket.status === "RESOLVED" ? "Resolved" : "Open"} · {formatSupportTime(ticket.lastMessageAt)}
                      </span>
                    </span>
                    {ticket.unread > 0 ? (
                      <span className="shrink-0 rounded-full bg-tone-brand px-2 py-0.5 text-xs font-bold text-white">
                        {ticket.unread} new {ticket.unread === 1 ? "reply" : "replies"}
                      </span>
                    ) : null}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function NewRequest({ onCreated }: { onCreated: (ticket: SupportTicketDetail) => void }) {
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState<SupportCategory>("OTHER");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ subject?: string; body?: string; form?: string }>({});

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const next = { subject: subject.trim() ? undefined : "Add a short subject.", body: body.trim() ? undefined : "Describe the problem." };
    setErrors(next);
    if (next.subject || next.body) return;
    setBusy(true);
    try {
      const res = await api.post<SupportTicketDetail>("/support/tickets", { subject: subject.trim(), category, body: body.trim() });
      onCreated(res.data);
    } catch (err) {
      setErrors({ form: getErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="min-w-0 p-4 sm:p-5">
      <h2 className="text-lg font-bold text-ink-900">New request</h2>
      <form onSubmit={submit} className="mt-3 space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Subject" error={errors.subject}>
            <TextInput value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={120} disabled={busy} />
          </Field>
          <Field label="About">
            <SelectInput value={category} onChange={(event) => setCategory(event.target.value as SupportCategory)} disabled={busy}>
              {(Object.keys(SUPPORT_CATEGORY_LABEL) as SupportCategory[]).map((key) => (
                <option key={key} value={key}>{SUPPORT_CATEGORY_LABEL[key]}</option>
              ))}
            </SelectInput>
          </Field>
        </div>
        <Field
          label="What happened?"
          error={errors.body}
          hint="Say whether you were on the website or the Android app. Don't include passwords or card numbers."
        >
          <Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={5} maxLength={SUPPORT_MAX_LENGTH} disabled={busy} />
        </Field>
        {errors.form ? <FormError>{errors.form}</FormError> : null}
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>{busy ? "Sending…" : "Send to support"}</Button>
        </div>
      </form>
    </Card>
  );
}

function SupportTicketView({ id }: { id: number }) {
  const [ticket, setTicket] = useState<SupportTicketDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = useCallback((next: SupportTicketDetail) => {
    setTicket(next);
    const last = next.messages.at(-1);
    // Only replies up to what is on screen count as read.
    if (last) void api.post(`/support/tickets/${next.id}/read`, { upTo: last.id }).catch(() => undefined);
  }, []);

  useEffect(() => {
    api.get<SupportTicketDetail>(`/support/tickets/${id}`).then(
      (res) => show(res.data),
      (err: unknown) => setError(getErrorMessage(err)),
    );
  }, [id, show]);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link to="/support" className="tap-inline link-action text-sm">← All requests</Link>
      {error ? (
        <p role="alert" className="text-sm text-tone-danger">{error}</p>
      ) : !ticket ? (
        <Card className="space-y-4 p-5">
          <SkeletonLine className="h-6 w-48 max-w-full" />
          <LoadingRows label="Loading your support request…" />
          <div className="skeleton h-20 rounded-xl" aria-hidden />
        </Card>
      ) : (
        <Card className="space-y-5 p-5">
          <div>
            <h1 className="text-xl font-bold text-ink-900">{ticket.subject}</h1>
            <p className="text-sm text-ink-500">
              {SUPPORT_CATEGORY_LABEL[ticket.category]} · {ticket.status === "RESOLVED" ? "Resolved. Reply to open it again." : "Open"}
            </p>
          </div>
          <SupportMessages messages={ticket.messages} viewer="owner" />
          <SupportReply
            onSend={async (body) => {
              const res = await api.post<SupportTicketDetail>(`/support/tickets/${ticket.id}/messages`, { body });
              show(res.data);
            }}
          />
        </Card>
      )}
    </div>
  );
}
