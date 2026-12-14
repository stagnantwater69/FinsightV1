import { useState } from "react";
import { ConfirmSheet } from "../../../components/ui";
import { formatDateLabel } from "../../../components/DateField";
import { api, errorMessage } from "../../../lib/api";
import { businessToday } from "../../../lib/businessDate";
import { newIdempotencyKey } from "../../../lib/csvImport";
import { formatMoney } from "../../../lib/money";
import type { ImportReviewPair, ImportReviewRecord } from "../../../lib/types";

type Pending = { kind: "copies"; pairs: ImportReviewPair[] } | { kind: "scan"; scan: { id: number; label: string } };

export const recordLine = (record: ImportReviewRecord) =>
  `${record.description} · ${formatDateLabel(record.date, businessToday(undefined))} · ${formatMoney(record.amount)}`;

/**
 * Deletes what the owner confirmed. Copies go through the duplicate resolver,
 * which removes only records still flagged as a copy, so the original each
 * matched is never touched. An unconfirmed scan never wrote to the books.
 */
export function useDuplicateDeletion(businessProfileId: number, onDeleted: (message: string) => void) {
  const [pending, setPending] = useState<(Pending & { done?: () => void }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      let message: string;
      if (pending.kind === "copies") {
        const { pairs } = pending;
        const data = await api.post<{ resolved: number }>("/records/duplicates/resolve", {
          businessProfileId,
          action: "discard",
          expenseIds: pairs.filter(({ record }) => record.type === "expense").map(({ record }) => record.id),
          salesIds: pairs.filter(({ record }) => record.type === "sales").map(({ record }) => record.id),
        }, { cacheScope: { businessProfileId } });
        const kept = pairs.length - data.resolved;
        message = kept > 0
          ? `Deleted ${data.resolved}. ${kept} ${kept === 1 ? "was" : "were"} no longer flagged and stayed.`
          : data.resolved === 1 ? "Deleted the duplicate." : `Deleted ${data.resolved} duplicates.`;
      } else {
        await api.delete(`/records/receipts/${pending.scan.id}`, undefined, { "Idempotency-Key": newIdempotencyKey() });
        message = "Deleted the duplicate scan.";
      }
      pending.done?.();
      setPending(null);
      onDeleted(message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const body = !pending ? undefined : pending.kind === "copies"
    ? `Deleted:\n${pending.pairs.map(({ record }) => recordLine(record)).join("\n")}\n\nKept:\n${pending.pairs
      .map(({ match }) => (match ? recordLine(match) : "The earlier record (already removed)")).join("\n")}`
    : `This discards the unconfirmed scan of ${pending.scan.label} and its photos. Nothing was saved from it, so your records stay the same, including the receipt it matches.`;

  const sheet = (
    <ConfirmSheet
      visible={pending !== null}
      title={pending?.kind === "scan" ? "Delete this scan?" : pending?.pairs.length === 1 ? "Delete this duplicate?" : `Delete these ${pending?.pairs.length ?? 0} duplicates?`}
      body={body}
      confirmLabel={pending?.kind === "scan" ? "Delete scan" : pending?.pairs.length === 1 ? "Delete duplicate" : "Delete duplicates"}
      confirmVariant="danger"
      busy={busy}
      error={error}
      onConfirm={() => void run()}
      onCancel={() => { setPending(null); setError(null); }}
    />
  );

  return {
    busy,
    sheet,
    deleteCopies: (pairs: ImportReviewPair[], done?: () => void) => setPending({ kind: "copies", pairs, done }),
    deleteScan: (scan: { id: number; label: string }, done?: () => void) => setPending({ kind: "scan", scan, done }),
  };
}
