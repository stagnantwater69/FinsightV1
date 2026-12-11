import { useRef, useState } from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import type { SubscriptionSummary } from "../lib/types";
import { Button } from "./Button";
import { useConfirm } from "./ConfirmDialog";

export function CancelSubscriptionButton({ summary, onCancelled }: {
  summary: SubscriptionSummary;
  onCancelled: (summary: SubscriptionSummary) => void;
}) {
  const confirm = useConfirm();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { endsAt, isSimulated } = summary;
  if (summary.plan !== "PLUS" || !endsAt) return null;

  async function cancelSubscription() {
    if (pending.current) return;
    pending.current = true;
    setError(null);
    try {
      const confirmed = await confirm({
        title: isSimulated ? "Cancel simulated Plus?" : "Cancel Plus?",
        body: isSimulated
          ? "Your plan will switch to Free immediately, and its allowances will apply to your current usage."
          : "Your plan will switch to Free immediately. You’ll give up any Plus time left in this period.",
        cancelLabel: "Keep Plus",
        confirmLabel: "Cancel Plus",
        tone: "danger",
      });
      if (!confirmed) return;
      setBusy(true);
      const { data } = await api.post<SubscriptionSummary>("/subscription/cancel", { endsAt, isSimulated });
      onCancelled(data);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <div>
      <Button type="button" variant="danger" onClick={() => void cancelSubscription()} disabled={busy}>
        {busy ? "Cancelling subscription…" : "Cancel subscription"}
      </Button>
      {error && <p className="mt-2 text-sm text-tone-danger" role="alert">{error}</p>}
    </div>
  );
}
