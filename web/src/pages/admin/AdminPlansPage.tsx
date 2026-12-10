import { useState, type FormEvent } from "react";
import { Button } from "../../components/Button";
import { Field, TextInput } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { getErrorMessage } from "../../lib/errors";
import { pesos } from "../../lib/planLimit";
import type { LimitedFeature, PaymentChannel } from "../../lib/types";
import { AdminPageHeader, LoadState } from "./AdminApp";
import { adminApi, CHANNEL_LABEL, formatWhen, useAdminData, type AdminSettings } from "./adminApi";
import { verifyCode } from "./mfa";

const ROWS: { feature: LimitedFeature; label: string }[] = [
  { feature: "RECEIPT_SCAN", label: "Receipt scans a month" },
  { feature: "AI_CREDIT", label: "AI credits a month" },
  { feature: "CSV_IMPORT", label: "CSV imports a month" },
  { feature: "BUSINESS_PROFILES", label: "Business profiles in total" },
];

function Provisional({ provisional }: { provisional: boolean }) {
  return provisional ? (
    <p className="mb-4 rounded-lg bg-tint-accent px-3 py-2 text-sm text-tone-accent ring-1 ring-edge-accent">
      Provisional: the price and allowances are not final. They are set in the server's environment, not here.
    </p>
  ) : null;
}

/** Read-only: plans change in the server configuration, never from this page. */
export function AdminPlansPage() {
  const { data, loading, error, reload } = useAdminData(adminApi.plans, "plans");
  return (
    <>
      <AdminPageHeader title="Plans">What each plan allows. Monthly allowances reset on the 1st, Asia/Manila time.</AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <div className="max-w-2xl">
          <Provisional provisional={data.provisional} />
          <div className="overflow-x-auto rounded-xl border border-paper-200 bg-paper">
            <table className="w-full min-w-[22rem] text-sm">
              <caption className="sr-only">Free and Plus allowances</caption>
              <thead>
                <tr className="border-b border-paper-200 text-left text-ink-500">
                  <th scope="col" className="px-4 py-2 font-semibold">Allowance</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Free</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Plus</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-200">
                {ROWS.map((row) => (
                  <tr key={row.feature}>
                    <th scope="row" className="px-4 py-2 text-left font-normal text-ink-700">{row.label}</th>
                    <td className="figure px-4 py-2 text-right">{data.limits.FREE[row.feature]}</td>
                    <td className="figure px-4 py-2 text-right">{data.limits.PLUS[row.feature]}</td>
                  </tr>
                ))}
                <tr>
                  <th scope="row" className="px-4 py-2 text-left font-normal text-ink-700">Price</th>
                  <td className="px-4 py-2 text-right">Free</td>
                  <td className="figure px-4 py-2 text-right">
                    {pesos(data.plus.priceCentavos)} / {data.plus.periodDays} days
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Read-only view of the payment and review settings the server runs with. */
export function AdminSettingsPage() {
  const { data, loading, error, reload } = useAdminData(adminApi.settings, "settings");
  return (
    <>
      <AdminPageHeader title="Settings">How payments are collected and reviewed. Only the QR codes can be changed here; the rest comes from the server's configuration.</AdminPageHeader>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data ? (
        <dl className="grid max-w-2xl grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-3 rounded-xl border border-paper-200 bg-paper p-4 text-sm">
          {(["GOTYME", "MAYA"] as const).map((channel) => {
            const account = data.paymentAccounts[channel];
            return (
              <div key={channel} className="contents">
                <dt className="font-semibold text-ink-500">{CHANNEL_LABEL[channel]} account</dt>
                <dd>{account ? <>{account.name} · <span className="figure">{account.number}</span></> : <span className="text-tone-danger">Not configured. Owners can't pay by {CHANNEL_LABEL[channel]}.</span>}</dd>
              </div>
            );
          })}
          <dt className="font-semibold text-ink-500">Proof images kept</dt>
          <dd>{data.proofRetentionDays} days after the decision, then deleted</dd>
          <dt className="font-semibold text-ink-500">Proof links last</dt>
          <dd>{data.proofLinkMinutes} minutes</dd>
          <dt className="font-semibold text-ink-500">Authenticator code needed</dt>
          <dd>For approving a payment, changing a Plus end date and changing a QR code, if the last code was over {data.stepUpMinutes} minutes ago</dd>
          <dt className="font-semibold text-ink-500">Renewal reminders</dt>
          <dd>{data.reminderDays.join(" and ")} days before Plus ends, shown in the owner's app</dd>
        </dl>
      ) : null}
      {data ? <PaymentQrSettings qr={data.paymentQr} onChanged={reload} /> : null}
    </>
  );
}

type QrChange = { channel: PaymentChannel; file: File | null };

function PaymentQrSettings({ qr, onChanged }: { qr: AdminSettings["paymentQr"]; onChanged: () => void }) {
  const [change, setChange] = useState<QrChange | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  function choose(channel: PaymentChannel, file: File | undefined) {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return setFileError("Choose a JPEG, PNG or WebP image.");
    if (file.size > 300 * 1024) return setFileError("The QR image must be 300 KB or smaller.");
    setFileError(null);
    setChange({ channel, file });
  }

  return (
    <section className="mt-6 max-w-2xl">
      <h2 className="font-semibold text-ink-900">Payment QR codes</h2>
      <p className="mt-0.5 text-sm text-ink-500">Owners see each code beside its account on the Plus payment form, so they can scan it instead of typing the number.</p>
      {fileError ? <p role="alert" className="mt-2 text-sm text-tone-danger">{fileError}</p> : null}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {(["GOTYME", "MAYA"] as const).map((channel) => {
          const current = qr[channel];
          const inputId = `qr-${channel}`;
          return (
            <div key={channel} className="rounded-xl border border-paper-200 bg-paper p-4 text-sm">
              <h3 className="font-semibold text-ink-900">{CHANNEL_LABEL[channel]}</h3>
              {current ? (
                <>
                  <img src={current.image} alt={`${CHANNEL_LABEL[channel]} QR code`} className="mt-2 h-40 w-40 rounded-lg border border-paper-200 object-contain" />
                  <p className="mt-1 text-xs text-ink-500">Changed {formatWhen(current.updatedAt)}</p>
                </>
              ) : (
                <p className="mt-1 text-ink-500">No QR code. Owners see the name and number only.</p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <label htmlFor={inputId} className="inline-flex cursor-pointer items-center rounded-lg border border-paper-200 px-3 py-1.5 font-semibold text-ink-800 hover:bg-paper-100 focus-within:ring-2 focus-within:ring-brand-600">
                  {current ? "Replace" : "Upload QR code"}
                  <input
                    id={inputId}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    onChange={(event) => {
                      choose(channel, event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                </label>
                {current ? (
                  <Button type="button" variant="secondary" size="sm" onClick={() => setChange({ channel, file: null })}>
                    Remove
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      {change ? (
        <QrChangeDialog
          change={change}
          onClose={() => setChange(null)}
          onDone={() => {
            setChange(null);
            onChanged();
          }}
        />
      ) : null}
    </section>
  );
}

function QrChangeDialog({ change, onClose, onDone }: { change: QrChange; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ code?: string; form?: string }>({});
  const toast = useToast();
  const label = CHANNEL_LABEL[change.channel];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const digits = code.replace(/\s/g, "");
    if (digits.length !== 6) return setErrors({ code: "Enter the 6-digit code from your authenticator." });
    setErrors({});
    setBusy(true);
    try {
      await verifyCode(digits);
      if (change.file) await adminApi.setPaymentQr(change.channel, change.file);
      else await adminApi.removePaymentQr(change.channel);
      toast(change.file ? `${label} QR code saved. Owners see it now.` : `${label} QR code removed.`);
      onDone();
    } catch (err) {
      setErrors({ form: getErrorMessage(err) });
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} busy={busy} title={change.file ? `Save the ${label} QR code?` : `Remove the ${label} QR code?`}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-ink-600">
          {change.file ? `Owners will scan this to pay into the ${label} account. Check it opens that account first.` : "Owners will see the name and number only."}
        </p>
        <Field label="Authenticator code" htmlFor="qr-code" error={errors.code} hint="Confirms it's you changing where owners pay.">
          <TextInput
            id="qr-code"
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
          <Button type="submit" variant={change.file ? "brand" : "danger"} disabled={busy}>
            {busy ? "Saving…" : change.file ? "Save QR code" : "Remove QR code"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
