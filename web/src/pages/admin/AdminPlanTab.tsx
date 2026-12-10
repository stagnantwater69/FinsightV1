import { useState, type FormEvent } from "react";
import { Button } from "../../components/Button";
import { Field, TextInput } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { getErrorMessage } from "../../lib/errors";
import { FEATURE_LABEL, pesos, resetDay } from "../../lib/planLimit";
import { LoadState, StatusChip } from "./AdminApp";
import { adminApi, CHANNEL_LABEL, formatDay, PAYMENT_STATUS_LABEL, useAdminData, type AdminPlanUsage } from "./adminApi";
import { verifyCode } from "./mfa";

/** Counts and payments only: the owner's records never reach this tab. */
export function AdminPlanTab({ userId, name }: { userId: number; name: string }) {
  const { data, loading, error, reload } = useAdminData(() => adminApi.userPlan(userId), `plan-${userId}`);
  const [fresh, setFresh] = useState<AdminPlanUsage | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const plan = fresh ?? data;

  return (
    <>
      <LoadState loading={loading && !plan} error={error} onRetry={reload} />
      {plan ? (
        <>
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-5 gap-y-2 text-sm">
            <dt className="font-semibold text-ink-500">Plan</dt>
            <dd>
              {plan.plan === "PLUS" ? `Plus until ${formatDay(plan.endsAt!)}` : "Free"}
              {plan.lapsedAt ? <span className="text-ink-500"> (Plus ended {formatDay(plan.lapsedAt)})</span> : null}
            </dd>
            {plan.features.map((row) => (
              <div key={row.feature} className="contents">
                <dt className="font-semibold text-ink-500">{FEATURE_LABEL[row.feature as keyof typeof FEATURE_LABEL] ?? row.feature}</dt>
                <dd className="figure">{row.used} of {row.limit}{row.used >= row.limit ? <span className="ml-2 font-sans text-tone-danger">At the limit</span> : null}</dd>
              </div>
            ))}
            <dt className="font-semibold text-ink-500">{FEATURE_LABEL.BUSINESS_PROFILES}</dt>
            <dd className="figure">{plan.businessProfiles.used} of {plan.businessProfiles.limit}</dd>
          </dl>
          <p className="mt-2 text-xs text-ink-500">Monthly counts reset on {resetDay(plan.cycle.resetsAt)}.</p>
          <div className="mt-4 flex justify-end">
            <Button type="button" variant="secondary" onClick={() => setAdjusting(true)}>Change Plus end date</Button>
          </div>
          <h3 className="mb-2 mt-5 text-sm font-bold text-ink-900">Payments</h3>
          {plan.payments.length === 0 ? (
            <p className="text-sm text-ink-500">No payments sent.</p>
          ) : (
            <ul className="divide-y divide-paper-200 text-sm">
              {plan.payments.map((payment) => (
                <li key={payment.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    {CHANNEL_LABEL[payment.channel]} <span className="figure">{payment.reference}</span> ·{" "}
                    <span className="figure">{pesos(payment.amountCentavos)}</span> · paid {formatDay(payment.paidOn)}
                  </span>
                  <StatusChip status={payment.status} label={PAYMENT_STATUS_LABEL[payment.status]} />
                </li>
              ))}
            </ul>
          )}
          {adjusting ? (
            <AdjustDialog
              userId={userId}
              name={name}
              endsAt={plan.endsAt}
              onClose={() => setAdjusting(false)}
              onDone={(updated) => {
                setFresh(updated);
                setAdjusting(false);
              }}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}

function AdjustDialog({ userId, name, endsAt, onClose, onDone }: {
  userId: number;
  name: string;
  endsAt: string | null;
  onClose: () => void;
  onDone: (plan: AdminPlanUsage) => void;
}) {
  const [day, setDay] = useState(endsAt ? new Date(endsAt).toLocaleDateString("en-CA", { timeZone: "Asia/Manila" }) : "");
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ day?: string; reason?: string; code?: string; form?: string }>({});
  const toast = useToast();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const digits = code.replace(/\s/g, "");
    const next = {
      day: /^\d{4}-\d{2}-\d{2}$/.test(day) ? undefined : "Pick the day Plus should end.",
      reason: reason.trim().length < 5 ? "Give a reason of at least 5 characters. It is kept in the audit log." : undefined,
      code: digits.length !== 6 ? "Enter the 6-digit code from your authenticator." : undefined,
    };
    setErrors(next);
    if (next.day || next.reason || next.code) return;
    setBusy(true);
    try {
      await verifyCode(digits);
      // The end of that day in Manila, where owners live.
      const updated = await adminApi.adjustPlus(userId, `${day}T23:59:59+08:00`, reason.trim());
      toast(updated.plan === "PLUS" ? `${name} has Plus until ${formatDay(updated.endsAt!)}.` : `${name} is on Free.`);
      onDone(updated);
    } catch (err) {
      setErrors({ form: getErrorMessage(err) });
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} busy={busy} title={`Change ${name}'s Plus end date`}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-ink-600">
          For corrections, such as a payment approved for the wrong account. Pick today to end Plus tonight.
        </p>
        <Field label="Plus ends on" htmlFor="adjust-day" error={errors.day} hint="Plus lasts until the end of this day, Manila time.">
          <TextInput id="adjust-day" type="date" value={day} onChange={(event) => setDay(event.target.value)} className="max-w-[12rem]" />
        </Field>
        <Field label="Reason" htmlFor="adjust-reason" error={errors.reason} hint="Kept in the audit log.">
          <textarea
            id="adjust-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            rows={3}
            className="w-full rounded-lg border border-control-edge bg-paper px-3 py-2 text-base text-ink-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          />
        </Field>
        <Field label="Authenticator code" htmlFor="adjust-code" error={errors.code} hint="Confirms it's you making this change.">
          <TextInput
            id="adjust-code"
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            disabled={busy}
            inputMode="numeric"
            autoComplete="one-time-code"
            className="max-w-[10rem] tracking-[0.3em]"
          />
        </Field>
        {errors.form ? <p role="alert" className="text-sm text-tone-danger">{errors.form}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="brand" disabled={busy}>{busy ? "Saving…" : "Save end date"}</Button>
        </div>
      </form>
    </Modal>
  );
}
