import { useState, type FormEvent } from "react";
import { Button } from "./Button";
import { Field, FormError, Textarea } from "./Field";
import { getErrorMessage } from "../lib/errors";
import { SUPPORT_MAX_LENGTH, formatSupportTime } from "../lib/support";
import type { SupportMessage } from "../lib/types";

/** The messages of one request, oldest first. Text only: nothing here is rendered as HTML. */
export function SupportMessages({ messages, viewer }: { messages: SupportMessage[]; viewer: "owner" | "admin" }) {
  return (
    <ol className="space-y-3">
      {messages.map((message) => {
        const mine = viewer === "admin" ? message.fromAdmin : !message.fromAdmin;
        return (
          <li key={message.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[85%] rounded-xl px-4 py-3 text-sm ${mine ? "bg-tint-brand text-ink-900" : "border border-paper-200 bg-paper text-ink-800"}`}>
              <p className="text-xs font-semibold text-ink-600">
                {message.fromAdmin ? "FinSight support" : viewer === "admin" ? "Owner" : "You"} · {formatSupportTime(message.createdAt)}
              </p>
              <p className="mt-1 whitespace-pre-wrap break-words">{message.body}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** A reply box that clears itself once the message is sent. */
export function SupportReply({ onSend, label = "Your reply" }: { onSend: (body: string) => Promise<void>; label?: string }) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!body.trim()) {
      setError("Write a message.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSend(body.trim());
      setBody("");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <Field label={label}>
        <Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={4} maxLength={SUPPORT_MAX_LENGTH} disabled={busy} />
      </Field>
      {error ? <FormError>{error}</FormError> : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={busy}>
          {busy ? "Sending…" : "Send"}
        </Button>
      </div>
    </form>
  );
}
