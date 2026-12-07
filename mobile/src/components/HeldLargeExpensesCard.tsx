import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button, Card, ConfirmSheet, ErrorNote, T } from "./ui";
import { useTheme } from "../context/ThemeContext";
import { api } from "../lib/api";
import { describeActionFailure, toLoadFailure } from "../lib/connectionState";
import { setFlash } from "../lib/flash";
import * as haptics from "../lib/haptics";
import { formatMoney } from "../lib/money";
import { font, space, typeScale } from "../theme/tokens";

/** GET /records/large-expenses/held: the exact records "Confirm all" would confirm. */
interface HeldLargeExpenses {
  count: number;
  total: number;
  ids: number[];
  sample: { id: number; date: string; description: string; amount: number }[];
}

/** The server takes at most 1000 ids a request. */
const CONFIRM_CHUNK = 500;

/**
 * Large expenses saved while size still held a record for review. They stay
 * out of every total until confirmed; one decision clears them all. Mirrors
 * the web review page's banner. Refetched whenever `refreshKey` changes.
 */
export function HeldLargeExpensesCard({
  businessProfileId,
  refreshKey,
  onChanged,
}: {
  businessProfileId: number;
  refreshKey: unknown;
  onChanged: () => Promise<unknown> | void;
}) {
  const t = useTheme();
  const [held, setHeld] = useState<HeldLargeExpenses | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.get<HeldLargeExpenses>("/records/large-expenses/held", { businessProfileId })
      .then((data) => { if (!cancelled) setHeld(data); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [businessProfileId, refreshKey]);

  if (!held || held.count === 0) return null;
  const { count, total, ids, sample } = held;
  const plural = count === 1 ? "" : "s";

  async function confirmAll() {
    setBusy(true);
    setError(null);
    try {
      let confirmed = 0;
      for (let i = 0; i < ids.length; i += CONFIRM_CHUNK) {
        const res = await api.post<{ confirmed: number }>("/records/large-expenses/confirm", {
          businessProfileId,
          expenseIds: ids.slice(i, i + CONFIRM_CHUNK),
        });
        confirmed += res.confirmed;
      }
      haptics.succeeded();
      setFlash(`Confirmed ${confirmed} large expense${confirmed === 1 ? "" : "s"}`);
      setAsking(false);
      setHeld(null);
      await onChanged();
    } catch (err) {
      haptics.failed();
      setError(describeActionFailure(toLoadFailure(err), "These expenses are still waiting for review."));
    } finally {
      setBusy(false);
    }
  }

  const listed = sample.map((r) => `${r.description}, ${formatMoney(r.amount)}`).join("\n");
  const more = count > sample.length ? `\nand ${count - sample.length} more.` : "";
  return (
    <Card style={{ gap: space.sm }}>
      <T accessibilityRole="header" style={{ fontSize: typeScale.body, fontFamily: font.sansSemibold, color: t.textPrimary }}>
        {`${count} large expense${plural} ${count === 1 ? "isn't" : "aren't"} counted yet`}
      </T>
      <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>
        {`${count === 1 ? "It was" : "They were"} held because of ${count === 1 ? "its" : "their"} size, together `}
        <T style={{ fontSize: typeScale.bodySm, fontFamily: font.monoSemibold, color: t.textPrimary }}>{formatMoney(total)}</T>
        . Large expenses now count straight away.
      </T>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      <View style={{ marginTop: space.xs }}>
        <Button title={`Confirm all ${count}`} variant="secondary" disabled={busy} onPress={() => setAsking(true)} />
      </View>
      <ConfirmSheet
        visible={asking}
        title={`Confirm ${count} large expense${plural}?`}
        body={`${listed}${more}\n\nTogether ${formatMoney(total)}. They will count in your totals. Any that now look like a duplicate stay for you to decide.`}
        confirmLabel={`Confirm ${count}`}
        busy={busy}
        onConfirm={() => void confirmAll()}
        onCancel={() => setAsking(false)}
      />
    </Card>
  );
}
