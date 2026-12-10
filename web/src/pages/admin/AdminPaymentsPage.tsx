import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { X } from "lucide-react";
import { Button } from "../../components/Button";
import { DataTable, type Column } from "../../components/DataTable";
import { Checkbox, Field, TextInput, Textarea } from "../../components/Field";
import { useToast } from "../../components/Toast";
import { getErrorMessage } from "../../lib/errors";
import { pesos } from "../../lib/planLimit";
import type { PaymentStatus } from "../../lib/types";
import { AdminModal, AdminPageHeader, LoadState, StatusChip } from "./AdminPageParts";
import { AuditList } from "./AdminAuditPage";
import {
  adminApi,
  CHANNEL_LABEL,
  formatDay,
  formatWhen,
  fullName,
  PAYMENT_STATUS_LABEL,
  useAdminData,
  type AdminPayment,
  type AdminPaymentDetail,
  type ApprovalChecks,
} from "./adminApi";
import { verifyCode } from "./mfa";

function Amount({ payment }: { payment: AdminPayment }) {
  const differs = payment.amountCentavos !== payment.priceCentavos;
  return (
    <span className={`figure ${differs ? "font-semibold text-tone-danger" : "text-ink-900"}`}>
      {pesos(payment.amountCentavos)}
      {differs ? <span className="block text-xs font-normal">Plus was {pesos(payment.priceCentavos)}</span> : null}
    </span>
  );
}

export function AdminPaymentsPage() {
  const [params, setParams] = useSearchParams();
  const status = (params.get("status") as PaymentStatus | null) ?? "PENDING";
  const { data, loading, error, reload } = useAdminData(() => adminApi.payments({ status }), status);
  const [more, setMore] = useState<{ key: string; payments: AdminPayment[]; nextCursor: number | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const extra = more?.key === status ? more : null;
  const payments = [...(data?.payments ?? []), ...(extra?.payments ?? [])];
  const nextCursor = extra ? extra.nextCursor : (data?.nextCursor ?? null);

  async function loadMore() {
    if (nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    const key = status;
    try {
      const page = await adminApi.payments({ status, cursor: nextCursor });
      setMore((prev) => ({ key, payments: [...(prev?.key === key ? prev.payments : []), ...page.payments], nextCursor: page.nextCursor }));
    } catch (err) {
      setMoreError(getErrorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  }

  const columns: Column<AdminPayment>[] = [
    {
      key: "owner",
      header: "Owner",
      width: "grow",
      cell: (payment) => (
        <button type="button" onClick={() => setOpenId(payment.id)} className="min-h-tap text-left font-semibold text-brand-700 hover:underline">
          {fullName(payment.user)}
          <span className="block break-all text-xs font-normal text-ink-500">{payment.user.email}</span>
        </button>
      ),
    },
    { key: "channel", header: "Channel", cell: (payment) => CHANNEL_LABEL[payment.channel] },
    { key: "reference", header: "Reference", cell: (payment) => <span className="figure break-all">{payment.reference}</span> },
    { key: "amount", header: "Amount", align: "right", cell: (payment) => <Amount payment={payment} /> },
    { key: "paid", header: "Paid on", cell: (payment) => formatDay(payment.paidOn) },
    { key: "sent", header: "Sent", cell: (payment) => <span className="text-ink-500">{formatWhen(payment.createdAt)}</span> },
  ];

  return (
    <>
      <AdminPageHeader title="Payments">
        Review GoTyme and Maya payment proofs for Plus. The oldest waiting payment appears first.
      </AdminPageHeader>
      <div className="admin-toolbar">
        <label htmlFor="payment-status" className="font-semibold">Payment status</label>
        <select
          id="payment-status"
          value={status}
          onChange={(event) => {
            const next = new URLSearchParams(params);
            next.set("status", event.target.value);
            setParams(next, { replace: true });
          }}
          className="min-h-tap rounded-lg border border-control-edge bg-paper px-3 text-sm text-ink-800"
        >
          <option value="PENDING">Waiting for review</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Rejected</option>
        </select>
      </div>
      <LoadState loading={false} error={error} onRetry={reload} />
      {!error ? (
        <DataTable
          rows={payments}
          columns={columns}
          getRowKey={(payment) => String(payment.id)}
          loading={loading && !data}
          caption="Plus payments"
          paginate={false}
          empty={<p className="py-8 text-center text-sm text-ink-500">{status === "PENDING" ? "No payments are waiting." : "No payments with this status."}</p>}
          mobileRow={(payment) => (
            <button type="button" onClick={() => setOpenId(payment.id)} className="flex w-full items-start justify-between gap-3 py-1 text-left">
              <span className="min-w-0">
                <span className="block font-semibold text-ink-900">{fullName(payment.user)}</span>
                <span className="block break-words text-sm text-ink-500">
                  {CHANNEL_LABEL[payment.channel]} · {payment.reference}
                </span>
              </span>
              <Amount payment={payment} />
            </button>
          )}
        />
      ) : null}
      {moreError ? <p role="alert" className="mt-2 text-sm text-tone-danger">{moreError}</p> : null}
      {nextCursor !== null && data ? (
        <div className="mt-3 flex justify-center">
          <Button type="button" variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Show more payments"}
          </Button>
        </div>
      ) : null}
      <PaymentDrawer
        paymentId={openId}
        onClose={() => setOpenId(null)}
        onDecided={() => {
          setMore(null);
          reload();
        }}
      />
    </>
  );
}

const NO_CHECKS: ApprovalChecks = { reference: false, amount: false, recipient: false, date: false };

function PaymentDrawer({ paymentId, onClose, onDecided }: { paymentId: number | null; onClose: () => void; onDecided: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { data, loading, error, reload } = useAdminData(
    () => (paymentId === null ? Promise.resolve(null) : adminApi.payment(paymentId)),
    String(paymentId),
  );
  const [fresh, setFresh] = useState<AdminPaymentDetail | null>(null);
  const payment = fresh?.id === paymentId ? fresh : data;
  const [proof, setProof] = useState<{ id: number; url: string } | null>(null);
  const [proofError, setProofError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [checks, setChecks] = useState<ApprovalChecks>(NO_CHECKS);
  const [deciding, setDeciding] = useState<"approve" | "reject" | null>(null);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (paymentId !== null && !node.open) {
      setFresh(null);
      setProof(null);
      setProofError(null);
      setChecks(NO_CHECKS);
      node.showModal();
    }
    if (paymentId === null && node.open) node.close();
  }, [paymentId]);

  async function openProof() {
    if (!payment || opening) return;
    setOpening(true);
    setProofError(null);
    try {
      setProof({ id: payment.id, url: await adminApi.proofUrl(payment.id) });
    } catch (err) {
      setProofError(getErrorMessage(err));
    } finally {
      setOpening(false);
    }
  }

  const shownProof = proof?.id === payment?.id ? proof : null;
  const allChecked = Object.values(checks).every(Boolean);

  return (
    <dialog
      ref={dialog}
      aria-label="Payment"
      onCancel={(event) => {
        event.preventDefault();
        if (!deciding) onClose();
      }}
      className="m-0 ml-auto h-full max-h-none w-full max-w-2xl bg-paper-50 p-0 text-ink-900 shadow-lg backdrop:bg-ink-900/40 admin-drawer"
    >
      <header className="flex items-center justify-between gap-2 border-b border-paper-200 bg-paper px-5 py-3">
        <h2 className="min-w-0 truncate text-lg font-bold">{payment ? `Payment from ${fullName(payment.user)}` : "Payment"}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="grid h-11 w-11 place-items-center rounded-lg text-ink-500 hover:bg-paper-100">
          <X aria-hidden className="h-5 w-5" />
        </button>
      </header>
      <div className="space-y-5 px-5 py-4">
        <LoadState loading={loading && !payment} error={error} onRetry={reload} />
        {payment ? (
          <>
            <dl className="admin-definition">
              <dt className="font-semibold text-ink-500">Status</dt>
              <dd><StatusChip status={payment.status} label={PAYMENT_STATUS_LABEL[payment.status]} /></dd>
              <dt className="font-semibold text-ink-500">Owner</dt>
              <dd className="break-all">{fullName(payment.user)} · {payment.user.email}</dd>
              <dt className="font-semibold text-ink-500">Channel</dt>
              <dd>{CHANNEL_LABEL[payment.channel]}</dd>
              <dt className="font-semibold text-ink-500">Reference</dt>
              <dd className="figure break-all">{payment.reference}</dd>
              <dt className="font-semibold text-ink-500">Amount</dt>
              <dd><Amount payment={payment} /></dd>
              <dt className="font-semibold text-ink-500">Paid on</dt>
              <dd>{formatDay(payment.paidOn)}</dd>
              <dt className="font-semibold text-ink-500">Sent</dt>
              <dd>{formatWhen(payment.createdAt)}</dd>
              <dt className="font-semibold text-ink-500">Plan now</dt>
              <dd>
                {payment.ownerPlan.plan === "PLUS" && payment.ownerPlan.endsAt
                  ? `Plus until ${formatDay(payment.ownerPlan.endsAt)}`
                  : "Free"}
              </dd>
              {payment.decidedAt ? (
                <>
                  <dt className="font-semibold text-ink-500">Decided</dt>
                  <dd>
                    {formatWhen(payment.decidedAt)}
                    {payment.reviewer ? ` by ${fullName(payment.reviewer)}` : ""}
                  </dd>
                </>
              ) : null}
              {payment.rejectReason ? (
                <>
                  <dt className="font-semibold text-ink-500">Reason</dt>
                  <dd>{payment.rejectReason}</dd>
                </>
              ) : null}
            </dl>

            <section aria-label="Proof" className="admin-panel p-4">
              <h3 className="text-base font-bold">Proof</h3>
              {!payment.hasProof ? (
                <p className="mt-1 text-sm text-ink-700">
                  Removed{payment.proofPurgedAt ? ` on ${formatDay(payment.proofPurgedAt)}` : ""}, a year after the decision.
                </p>
              ) : shownProof ? (
                <>
                  <img src={shownProof.url} alt={`Payment proof sent by ${fullName(payment.user)}`} className="mt-3 max-h-[28rem] max-w-full w-auto rounded-lg border border-paper-200" />
                  <p className="mt-2 text-xs text-ink-500">This link stops working after five minutes.</p>
                </>
              ) : (
                <>
                  <p className="mt-1 text-sm text-ink-700">Opening the proof is written to the audit log.</p>
                  <Button type="button" variant="secondary" className="mt-3" onClick={() => void openProof()} disabled={opening}>
                    {opening ? "Opening…" : "Open proof"}
                  </Button>
                </>
              )}
              {proofError ? <p role="alert" className="mt-2 text-sm text-tone-danger">{proofError}</p> : null}
            </section>

            {payment.status === "PENDING" ? (
              <section aria-label="Decision" className="admin-panel p-4">
                <fieldset className="min-w-0">
                  <legend className="mb-2 text-base font-bold">Check against the proof</legend>
                  <Checkbox label={`The reference on the proof is ${payment.reference}`} checked={checks.reference} onChange={(value) => setChecks({ ...checks, reference: value })} />
                  <Checkbox
                    label={`The amount on the proof is ${pesos(payment.amountCentavos)}`}
                    hint={payment.amountCentavos !== payment.priceCentavos ? `Plus was ${pesos(payment.priceCentavos)} when this was sent.` : undefined}
                    checked={checks.amount}
                    onChange={(value) => setChecks({ ...checks, amount: value })}
                  />
                  <Checkbox label={`It was paid to FinSight's ${CHANNEL_LABEL[payment.channel]} account`} checked={checks.recipient} onChange={(value) => setChecks({ ...checks, recipient: value })} />
                  <Checkbox label={`The date on the proof is ${formatDay(payment.paidOn)}`} checked={checks.date} onChange={(value) => setChecks({ ...checks, date: value })} />
                </fieldset>
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                  <Button type="button" variant="danger" onClick={() => setDeciding("reject")}>Reject</Button>
                  <Button type="button" onClick={() => setDeciding("approve")} disabled={!allChecked}>
                    Approve
                  </Button>
                </div>
                {!allChecked ? <p className="mt-2 text-right text-xs text-ink-500">Tick all four checks to approve.</p> : null}
              </section>
            ) : null}

            <section aria-label="History">
              <h3 className="mb-1 text-base font-bold">History</h3>
              <AuditList entries={payment.history} empty="No administrator has acted on this payment." showTarget={false} />
            </section>

            {deciding ? (
              <DecisionDialog
                payment={payment}
                mode={deciding}
                checks={checks}
                onClose={() => setDeciding(null)}
                onDone={(updated) => {
                  setFresh(updated);
                  setDeciding(null);
                  onDecided();
                }}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </dialog>
  );
}

function DecisionDialog({
  payment,
  mode,
  checks,
  onClose,
  onDone,
}: {
  payment: AdminPaymentDetail;
  mode: "approve" | "reject";
  checks: ApprovalChecks;
  onClose: () => void;
  onDone: (payment: AdminPaymentDetail) => void;
}) {
  const approving = mode === "approve";
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ code?: string; reason?: string; form?: string }>({});
  const toast = useToast();
  const owner = fullName(payment.user);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const digits = code.replace(/\s/g, "");
    const next = approving
      ? { code: digits.length !== 6 ? "Enter the 6-digit code from your authenticator." : undefined }
      : { reason: reason.trim().length < 5 ? "Give a reason of at least 5 characters. The owner sees it." : undefined };
    setErrors(next);
    if (next.code || next.reason) return;
    setBusy(true);
    let verifying = approving;
    try {
      if (approving) {
        await verifyCode(digits);
        verifying = false;
        const updated = await adminApi.approve(payment.id, checks);
        toast(`${owner} is on Plus until ${updated.ownerPlan.endsAt ? formatDay(updated.ownerPlan.endsAt) : "the new end date"}.`);
        onDone(updated);
      } else {
        const updated = await adminApi.reject(payment.id, reason.trim());
        toast(`Payment from ${owner} rejected. They can see your reason.`);
        onDone(updated);
      }
    } catch (err) {
      setErrors(verifying ? { code: getErrorMessage(err) } : { form: getErrorMessage(err) });
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminModal open onClose={onClose} busy={busy} title={approving ? `Approve ${owner}'s payment?` : `Reject ${owner}'s payment?`}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-ink-600">
          {approving
            ? `Plus starts now, or is extended from its current end, for ${payment.periodDays} days.`
            : "The owner sees your reason and can send the payment again."}
        </p>
        {approving ? (
          <Field label="Authenticator code" htmlFor="payment-code" error={errors.code} hint="Confirms it's you approving this payment.">
            <TextInput
              id="payment-code"
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              disabled={busy}
              inputMode="numeric"
              autoComplete="one-time-code"
              className="max-w-[10rem] tracking-[0.3em]"
            />
          </Field>
        ) : (
          <Field label="Reason" htmlFor="payment-reason" error={errors.reason} hint="Shown to the owner and kept in the audit log.">
            <Textarea id="payment-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} rows={3} disabled={busy} />
          </Field>
        )}
        {errors.form ? <p role="alert" className="text-sm text-tone-danger">{errors.form}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant={approving ? "brand" : "danger"} disabled={busy}>
            {busy ? "Saving…" : approving ? "Approve payment" : "Reject payment"}
          </Button>
        </div>
      </form>
    </AdminModal>
  );
}
