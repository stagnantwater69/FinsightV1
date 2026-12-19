import { useState } from "react";
import { Button } from "../../components/Button";
import { formatMoney } from "../../components/Money";
import { api } from "../../lib/api";
import { formatCalendarDate } from "../../lib/dates";
import type { DetailExpenseOverview } from "../../lib/expenseOverview";

export function ExpenseCheck({ businessProfileId, check, refresh }: {
  businessProfileId: number;
  check: NonNullable<DetailExpenseOverview["expenseCheck"]>;
  refresh: () => void;
}) {
  const [state, setState] = useState<"ready" | "saving" | "saved" | "error" | "stale">("ready");

  async function answer(value: "normal" | "unusual") {
    setState("saving");
    try {
      await api.post("/insights/expense-check", {
        businessProfileId, id: check.id, version: check.version, answer: value,
      });
      setState("saved");
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      setState(status === 409 || status === 404 ? "stale" : "error");
    }
  }

  return (
    <section aria-labelledby="expense-check-title" className="card rounded-2xl bg-paper px-5 py-4 text-sm">
      <h3 id="expense-check-title" className="font-semibold text-ink-900">Was this expense expected?</h3>
      <p className="mt-2 break-words text-ink-800">
        <span className="figure font-semibold">{formatMoney(check.amount)}</span> for {check.description} on {formatCalendarDate(check.date)}
      </p>
      <p className="mt-1 break-words text-ink-600">{check.detail}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {state === "saved" ? (
          <p role="status" className="text-ink-700">Answer saved. Your expense stays the same.</p>
        ) : state === "stale" ? (
          <>
            <p role="alert">This check has changed.</p>
            <Button variant="secondary" size="sm" onClick={refresh}>Refresh expenses</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" size="sm" disabled={state === "saving"} onClick={() => void answer("normal")}>
              Normal for my business
            </Button>
            <Button variant="secondary" size="sm" disabled={state === "saving"} onClick={() => void answer("unusual")}>
              Unusual for me
            </Button>
            {state === "error" ? <p role="alert">Couldn’t save your answer. Please try again.</p> : null}
          </>
        )}
      </div>
    </section>
  );
}
