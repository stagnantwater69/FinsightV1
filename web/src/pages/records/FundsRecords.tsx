import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/Button";
import { Field, FormError, MoneyInput } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { Money, formatMoney } from "../../components/Money";
import { Pagination } from "../../components/Pagination";
import { useToast } from "../../components/Toast";
import { api } from "../../lib/api";
import { formatCalendarDate } from "../../lib/dates";
import { getErrorMessage } from "../../lib/errors";
import { captureServerStateAccount } from "../../lib/serverStateCache";
import { randomId } from "../../lib/uuid";

type Deposit = { id: number; amount: number; date: string; createdAt: string };
type FundsPage = { items: Deposit[]; totalCount: number };
const pageSize = 10;

function FundsList({ businessProfileId }: { businessProfileId: number }) {
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<FundsPage | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api.get<FundsPage>("/records/funds", { params: { businessProfileId, page, pageSize }, signal })
      .then(response => { if (!signal.aborted) setData(response.data); })
      .catch(reason => { if (!signal.aborted) setError(getErrorMessage(reason)); });
    return () => controller.abort();
  }, [businessProfileId, page, attempt]);

  if (error) return (
    <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
      <p role="alert" className="text-tone-danger">Couldn't load funds. {error}</p>
      <Button size="sm" variant="secondary" onClick={() => { setError(""); setAttempt(n => n + 1); }}>Try again</Button>
    </div>
  );
  if (!data) return <p role="status" className="pb-3 text-ink-600">Loading funds…</p>;
  if (!data.items.length) return <p className="pb-3 text-ink-600">You haven't added funds yet.</p>;
  return (
    <>
      <ul aria-label="Funds added" className="divide-y divide-paper-200 border-t border-paper-200">
        {data.items.map(item => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <time dateTime={item.date} className="text-ink-700">{formatCalendarDate(item.date)}</time>
            <Money value={item.amount} signed className="font-semibold text-tone-brand" />
          </li>
        ))}
      </ul>
      {data.totalCount > pageSize && (
        <Pagination page={page} pageSize={pageSize} totalItems={data.totalCount} itemNoun="deposits"
          onPageChange={next => { if (next !== page) { setData(null); setPage(next); } }} />
      )}
    </>
  );
}

export function FundsRecords({ businessProfileId, open, onClose }: {
  businessProfileId: number;
  open: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  const [revision, setRevision] = useState(0);
  const [input, setInput] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ amount: number; clientRequestId: string } | null>(null);
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function close() {
    setInput("");
    setInvalid(false);
    setError("");
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    const amount = Number(input);
    if (!/^\d*(?:\.\d{1,2})?$/.test(input) || amount <= 0 || amount > 9999999999.99) {
      setInvalid(true);
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      if (pending.current?.amount !== amount) pending.current = { amount, clientRequestId: randomId() };
      await api.post<Deposit>("/records/funds", { businessProfileId, ...pending.current }, {
        manualCreateAccount: captureServerStateAccount(),
      });
      if (!mounted.current) return;
      pending.current = null;
      setRevision(n => n + 1);
      setExpanded(true);
      close();
      toast(`${formatMoney(amount)} added to business funds`);
    } catch (reason) {
      if (mounted.current) setError(getErrorMessage(reason));
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <section className="mb-4 rounded-xl border border-paper-200 bg-paper px-4 text-sm">
      <button type="button" className="tap w-full justify-between gap-2 font-semibold text-ink-800"
        aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        Funds added
        <ChevronDown aria-hidden size={16} className={`text-ink-600 ${expanded ? "rotate-180" : ""}`} />
      </button>
      {expanded && <FundsList key={revision} businessProfileId={businessProfileId} />}
      <Modal open={open} onClose={close} title="Add funds" busy={busy}>
        {open && <form noValidate onSubmit={submit} className="space-y-4">
          <p className="leading-relaxed text-ink-700">
            Available funds are the money you set aside for your business. Adding funds increases your balance without changing your sales or recovery target.
          </p>
          <Field label="Amount" required error={invalid ? "Enter ₱0.01 to ₱9,999,999,999.99 with up to two decimal places." : null}>
            <MoneyInput value={input} min="0.01" max="9999999999.99" placeholder="0.00" disabled={busy}
              onChange={e => { setInput(e.target.value); setInvalid(false); setError(""); }} />
          </Field>
          {error && <FormError>{error}</FormError>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={close}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Adding…" : "Add funds"}</Button>
          </div>
        </form>}
      </Modal>
    </section>
  );
}
