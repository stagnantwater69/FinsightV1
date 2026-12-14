import { useState } from "react";
import { useConfirm } from "../../components/ConfirmDialog";
import { formatMoney } from "../../components/Money";
import { useToast } from "../../components/Toast";
import { api } from "../../lib/api";
import { formatCalendarDate } from "../../lib/dates";
import { getErrorMessage } from "../../lib/errors";
import type { ImportReviewPair, ImportReviewRecord } from "../../lib/types";

/** What the owner confirmed as a duplicate on one History row, this session. */
export interface ConfirmedDuplicates {
  /** Saved copies; only these are deleted, never the record each matched. */
  pairs: ImportReviewPair[];
  /** An unconfirmed scan that repeats a receipt the owner already has. */
  scan?: { id: number; label: string };
  /** The whole import repeats this earlier import of the same file. */
  earlierImport?: { id: number; title: string };
}

export function recordLine(record: ImportReviewRecord) {
  return `${record.description} · ${formatCalendarDate(record.date)} · ${formatMoney(record.amount, { decimals: true })}`;
}

/**
 * Deletes what the owner confirmed: flagged copies through the duplicate
 * resolver, which removes only records still flagged as a copy, so the
 * original each one matched is never touched; or an unconfirmed scan,
 * which never wrote anything to the books.
 */
export function useDuplicateDeletion(businessProfileId: number, onDeleted: () => void) {
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function deleteCopies(pairs: ImportReviewPair[]) {
    if (busy || pairs.length === 0) return;
    const copies = pairs.length === 1 ? "this duplicate" : `these ${pairs.length} duplicates`;
    const ok = await confirm({
      title: `Delete ${copies}?`,
      body: (
        <div className="space-y-3">
          <div>
            <p className="font-semibold text-ink-900">Deleted</p>
            <ul className="mt-1 space-y-0.5">{pairs.map(({ record }) => <li key={`${record.type}-${record.id}`} className="break-words">{recordLine(record)}</li>)}</ul>
          </div>
          <div>
            <p className="font-semibold text-ink-900">Kept</p>
            <ul className="mt-1 space-y-0.5">
              {pairs.map(({ record, match }) => (
                <li key={`${record.type}-${record.id}`} className="break-words">{match ? recordLine(match) : "The earlier record (already removed)"}</li>
              ))}
            </ul>
          </div>
        </div>
      ),
      confirmLabel: pairs.length === 1 ? "Delete duplicate" : "Delete duplicates",
      tone: "danger",
    });
    if (!ok) return false;
    setBusy(true);
    setError(null);
    try {
      const { data } = await api.post<{ resolved: number }>("/records/duplicates/resolve", {
        businessProfileId,
        action: "discard",
        expenseIds: pairs.filter(({ record }) => record.type === "expense").map(({ record }) => record.id),
        salesIds: pairs.filter(({ record }) => record.type === "sales").map(({ record }) => record.id),
      }, { serverStateScope: { businessProfileId } });
      const kept = pairs.length - data.resolved;
      toast(kept > 0
        ? `Deleted ${data.resolved}. ${kept} ${kept === 1 ? "was" : "were"} no longer flagged and stayed.`
        : data.resolved === 1 ? "Deleted the duplicate" : `Deleted ${data.resolved} duplicates`);
      onDeleted();
      return true;
    } catch (err) {
      setError(getErrorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function deleteScan(scan: { id: number; label: string }) {
    if (busy) return false;
    const ok = await confirm({
      title: "Delete this scan?",
      body: (
        <p>
          This discards the unfinished scan of <span className="font-semibold text-ink-900">{scan.label}</span> and its photos.
        </p>
      ),
      confirmLabel: "Delete scan",
      tone: "danger",
    });
    if (!ok) return false;
    setBusy(true);
    setError(null);
    try {
      await api.delete(`/records/receipts/${scan.id}`, { headers: { "Idempotency-Key": crypto.randomUUID() } });
      toast("Scan deletion requested");
      onDeleted();
      return true;
    } catch (err) {
      setError(getErrorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function deleteReceipt(receipt: { id: number; label: string }) {
    if (busy) return false;
    const ok = await confirm({
      title: "Delete this receipt?",
      body: (
        <p>
          This deletes all expenses saved from <span className="font-semibold text-ink-900">{receipt.label}</span> and schedules its receipt photos for removal.
        </p>
      ),
      confirmLabel: "Delete receipt",
      tone: "danger",
    });
    if (!ok) return false;
    setBusy(true);
    setError(null);
    try {
      await api.delete(`/records/receipts/${receipt.id}/records`, { params: { businessProfileId }, serverStateScope: { businessProfileId } });
      toast("Receipt deletion requested");
      onDeleted();
      return true;
    } catch (err) {
      setError(getErrorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, deleteCopies, deleteScan, deleteReceipt };
}
