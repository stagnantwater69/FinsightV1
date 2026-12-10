import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { getErrorMessage } from "../lib/errors";
import { formatMoney } from "../lib/money";
import type { OwnerPayment, PaymentChannel, SubscriptionSummary } from "../lib/types";
import { Button } from "./Button";
import { Field, FileInput, FormError, MoneyInput, SelectInput, TextInput } from "./Field";
import { Card, Pill } from "./ui";

const CHANNEL_LABEL: Record<PaymentChannel, string> = { GOTYME: "GoTyme", MAYA: "Maya" };
const PROOF_MAX_BYTES = 5 * 1024 * 1024;

function manilaToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
}

function longDate(iso: string) {
  return new Date(iso.length === 10 ? `${iso}T00:00:00+08:00` : iso).toLocaleDateString("en-PH", {
    timeZone: "Asia/Manila",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function PaymentStatusLine({ payment }: { payment: OwnerPayment }) {
  const what = `${formatMoney(payment.amountCentavos / 100)} by ${CHANNEL_LABEL[payment.channel]}, reference ${payment.reference}, paid ${longDate(payment.paidOn)}`;
  if (payment.status === "PENDING") {
    return (
      <div className="space-y-2">
        <Pill tone="warn">Waiting for review</Pill>
        <p className="text-sm text-ink-700">
          {what}. An administrator checks it against your screenshot, and Plus starts when they approve it.
        </p>
      </div>
    );
  }
  if (payment.status === "REJECTED") {
    return (
      <div className="space-y-2">
        <Pill tone="danger">Not approved</Pill>
        <p className="text-sm text-ink-700">{what}.</p>
        {payment.rejectReason ? <p className="text-sm text-ink-900">Reason: {payment.rejectReason}</p> : null}
        <p className="text-sm text-ink-700">If you did pay, send it again below with the details from your receipt.</p>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Pill tone="ok">Approved</Pill>
      <p className="text-sm text-ink-700">{what}.</p>
    </div>
  );
}

/**
 * Paying for Plus by GoTyme or Maya: where to send the money, the form for the
 * proof, and where the latest payment stands. Nothing here charges anyone; an
 * administrator approves each payment by hand.
 */
export function PlusPayment({ summary, onSent }: { summary: SubscriptionSummary; onSent: () => void }) {
  const accounts = summary.paymentAccounts;
  const channels = (Object.keys(accounts) as PaymentChannel[]).filter((channel) => accounts[channel] !== null);
  const latest = summary.payments[0] ?? null;
  const pending = latest?.status === "PENDING";
  const price = summary.catalogue.plus.priceCentavos;

  const [channel, setChannel] = useState<PaymentChannel>(channels[0] ?? "GOTYME");
  const [reference, setReference] = useState("");
  const [amount, setAmount] = useState(String(price / 100));
  const [paidOn, setPaidOn] = useState(manilaToday());
  const [proof, setProof] = useState<File | null>(null);
  const [errors, setErrors] = useState<{ reference?: string; amount?: string; proof?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const next = {
      reference: reference.trim().length < 6 ? "Enter the reference number from your receipt." : undefined,
      amount: !(Number(amount) > 0) ? "Enter the amount you sent." : undefined,
      proof: proof ? undefined : "Attach the screenshot of your payment.",
    };
    setErrors(next);
    if (next.reference || next.amount || next.proof) return;
    const form = new FormData();
    form.append("channel", channel);
    form.append("reference", reference.trim());
    form.append("amount", Number(amount).toFixed(2));
    form.append("paidOn", paidOn);
    form.append("proof", proof!);
    setBusy(true);
    try {
      await api.post("/subscription/payments", form);
      setReference("");
      setProof(null);
      onSent();
    } catch (err) {
      setErrors({ form: getErrorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <h2 className="text-lg font-bold text-ink-900">{summary.plan === "PLUS" ? "Renew Plus" : "Pay for Plus"}</h2>
      {latest ? (
        <div className="mt-3 rounded-lg bg-paper-100 p-4">
          <PaymentStatusLine payment={latest} />
        </div>
      ) : null}

      {pending ? null : channels.length === 0 ? (
        <p className="mt-3 text-sm text-ink-700">
          Payment accounts aren't set up yet, so Plus can't be paid for right now.
        </p>
      ) : (
        <>
          <p className="mt-3 text-sm text-ink-700">
            Send <span className="figure font-semibold text-ink-900">{formatMoney(price / 100)}</span> to one of these accounts, then tell us about
            the payment below. Plus runs {summary.catalogue.plus.periodDays} days from approval, or from the end of your current
            Plus if it is still running.
          </p>
          <dl className="mt-3 grid gap-2 sm:grid-cols-2">
            {channels.map((key) => (
              <div key={key} className="rounded-lg border border-paper-200 p-3 text-sm">
                <dt className="font-semibold text-ink-900">{CHANNEL_LABEL[key]}</dt>
                <dd className="text-ink-700">{accounts[key]!.name}</dd>
                <dd className="figure text-ink-900">{accounts[key]!.number}</dd>
                {summary.paymentQr[key] ? (
                  <dd className="mt-2">
                    <img src={summary.paymentQr[key]!} alt={`${CHANNEL_LABEL[key]} QR code for ${accounts[key]!.name}`} className="h-36 w-36 rounded-md border border-paper-200 bg-white object-contain" />
                  </dd>
                ) : null}
              </div>
            ))}
          </dl>
          <form onSubmit={submit} className="mt-4 space-y-4" noValidate>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Sent to" hint="Send from GCash, Maya or any bank app through InstaPay.">
                <SelectInput value={channel} onChange={(event) => setChannel(event.target.value as PaymentChannel)} disabled={busy}>
                  {channels.map((key) => (
                    <option key={key} value={key}>
                      {CHANNEL_LABEL[key]}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              <Field label="Reference number" error={errors.reference} hint="As shown on your transfer receipt.">
                <TextInput value={reference} onChange={(event) => setReference(event.target.value)} maxLength={40} autoComplete="off" disabled={busy} />
              </Field>
              <Field label="Amount sent" error={errors.amount}>
                <MoneyInput value={amount} onChange={(event) => setAmount(event.target.value)} min="0" disabled={busy} />
              </Field>
              <Field label="Date paid">
                <TextInput type="date" value={paidOn} max={manilaToday()} onChange={(event) => setPaidOn(event.target.value)} disabled={busy} />
              </Field>
            </div>
            <Field label="Screenshot of the payment" error={errors.proof} hint="Only FinSight's administrators see it. It is deleted a year after they decide.">
              <FileInput
                accept="image/jpeg,image/png,image/webp"
                maxBytes={PROOF_MAX_BYTES}
                file={proof}
                onSelect={setProof}
                hintText="JPEG, PNG or WebP, up to 5MB"
                disabled={busy}
                chooseLabel="Choose the screenshot"
              />
            </Field>
            {errors.form ? <FormError>{errors.form}</FormError> : null}
            <div className="flex justify-end">
              <Button type="submit" disabled={busy}>
                {busy ? "Sending…" : "Send for review"}
              </Button>
            </div>
          </form>
        </>
      )}

      {summary.payments.length > 1 ? (
        <details className="mt-4 text-sm">
          <summary className="min-h-tap cursor-pointer font-semibold text-ink-700">Earlier payments</summary>
          <ul className="mt-2 divide-y divide-paper-200">
            {summary.payments.slice(1).map((payment) => (
              <li key={payment.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <span className="text-ink-700">
                  {longDate(payment.paidOn)} · {CHANNEL_LABEL[payment.channel]} · {payment.reference}
                </span>
                <span className="figure text-ink-900">
                  {formatMoney(payment.amountCentavos / 100)} · {payment.status === "APPROVED" ? "Approved" : payment.status === "REJECTED" ? "Not approved" : "Waiting"}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  );
}
