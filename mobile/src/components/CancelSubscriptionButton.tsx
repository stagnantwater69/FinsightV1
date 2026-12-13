import { useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { SubscriptionSummary } from "../lib/types";
import { Button, ConfirmSheet } from "./ui";

export function CancelSubscriptionButton({ summary, onCancelled }: {
  summary: SubscriptionSummary;
  onCancelled: (summary: SubscriptionSummary) => void;
}) {
  const pending = useRef(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { endsAt, isSimulated } = summary;
  if (summary.plan !== "PLUS" || !endsAt) return null;

  async function cancelSubscription() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await api.post<SubscriptionSummary>("/subscription/cancel", { endsAt, isSimulated });
      setOpen(false);
      onCancelled(next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <Button title="Cancel subscription" variant="danger" onPress={() => {
        setError(null);
        setOpen(true);
      }} />
      <ConfirmSheet
        visible={open}
        title={isSimulated ? "Cancel simulated Plus?" : "Cancel Plus?"}
        body={isSimulated
          ? "Your plan will switch to Free immediately, and its allowances will apply to your current usage."
          : "Your plan will switch to Free immediately. You’ll give up any Plus time left in this period."}
        cancelLabel="Keep Plus"
        confirmLabel="Cancel Plus"
        confirmVariant="danger"
        busy={busy}
        error={error}
        onCancel={() => setOpen(false)}
        onConfirm={() => void cancelSubscription()}
      />
    </>
  );
}
