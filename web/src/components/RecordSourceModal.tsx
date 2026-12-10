import { useEffect, useRef, useState } from "react";
import { Download, ExternalLink } from "lucide-react";
import { api } from "../lib/api";
import { formatCalendarDate } from "../lib/dates";
import { getErrorMessage } from "../lib/errors";
import type { RecordItem, RecordSourceDetails } from "../lib/types";
import { Button } from "./Button";
import { Modal } from "./Modal";
import { Money } from "./Money";
import { Callout } from "./ui";

type SourceSelection = Pick<RecordItem, "businessProfileId" | "id" | "type">;

export function RecordSourceAction({ record }: { record: SourceSelection }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>View source</Button>
      <RecordSourceModal record={open ? record : null} onClose={() => setOpen(false)} />
    </>
  );
}

export function RecordSourceModal({ record, onClose }: { record: SourceSelection | null; onClose: () => void }) {
  return (
    <Modal open={record !== null} onClose={onClose} title="Source details" size="wide">
      {record ? <SourceDetails key={`${record.businessProfileId}:${record.type}:${record.id}`} record={record} /> : null}
    </Modal>
  );
}

function SourceDetails({ record }: { record: SourceSelection }) {
  const [request, setRequest] = useState<{ cursor?: string }>({});
  const [source, setSource] = useState<RecordSourceDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const currentRow = useRef<HTMLTableRowElement>(null);
  const { id, type, businessProfileId } = record;

  useEffect(() => {
    const controller = new AbortController();
    api.get<RecordSourceDetails>("/records/source", {
      signal: controller.signal,
      params: { businessProfileId, recordType: type, recordId: id, cursor: request.cursor },
    }).then(({ data }) => {
      if (controller.signal.aborted) return;
      setSource((current) => request.cursor && current ? { ...data, records: [...current.records, ...data.records] } : data);
    }, (err: unknown) => {
      if (!controller.signal.aborted) setError(getErrorMessage(err));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [businessProfileId, id, type, request]);

  const loaded = source !== null;
  const nextCursor = source?.nextCursor;
  useEffect(() => {
    if (loaded) currentRow.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [loaded]);

  function load(cursor?: string) {
    setError(null);
    setLoading(true);
    setRequest({ cursor });
  }

  return (
    <div className="space-y-5">
      {source ? (
        <>
          <section aria-label="Records from this source">
            <p className="break-words text-sm font-semibold text-ink-900">{source.title}</p>
            <div className="relative mt-2 max-h-64 overflow-auto rounded-xl border border-paper-200 bg-paper" role="region" aria-label="Source records table" tabIndex={0}>
              <table className="w-full min-w-[19rem] text-left text-sm">
                <caption className="sr-only">Records from this source</caption>
                <thead className="sticky top-0 bg-paper-100 text-xs text-ink-600">
                  <tr>
                    <th scope="col" className="px-3 py-2">Record</th>
                    <th scope="col" className="px-3 py-2">Date</th>
                    <th scope="col" className="px-3 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-paper-200">
                  {[source.selectedRecord, ...source.records].map((row) => {
                    const selected = row.type === type && row.id === id;
                    return (
                      <tr
                        key={`${row.type}:${row.id}`}
                        ref={selected ? currentRow : undefined}
                        aria-current={selected ? "true" : undefined}
                        className={selected ? "bg-tint-brand" : undefined}
                      >
                        <th scope="row" className="px-3 py-2 font-semibold text-ink-900">
                          <span className="block [overflow-wrap:anywhere]">{row.description}</span>
                          <span className="block text-xs font-normal text-ink-600">
                            {row.type === "expense" ? "Expense" : "Sale"}{selected ? " · Selected record" : ""}
                          </span>
                        </th>
                        <td className="whitespace-nowrap px-3 py-2 text-ink-600">{formatCalendarDate(row.date)}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right text-ink-900">
                          <Money value={row.amount} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {nextCursor ? (
              <Button type="button" variant="secondary" size="sm" className="mt-2" disabled={loading} onClick={() => load(nextCursor)}>
                {loading ? "Loading…" : "Show more records"}
              </Button>
            ) : null}
          </section>
          <OriginalFiles kind={source.kind} files={source.files} />
        </>
      ) : loading ? (
        <p role="status" className="text-sm text-ink-600">Loading source details…</p>
      ) : null}
      {error ? (
        <Callout tone="warn">
          <p role="alert">{error}</p>
          <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={() => load(request.cursor)}>Try again</Button>
        </Callout>
      ) : null}
    </div>
  );
}

function OriginalFiles({ kind, files }: Pick<RecordSourceDetails, "kind" | "files">) {
  const receipt = kind === "receipt_scan";
  return (
    <section className="border-t border-paper-200 pt-4">
      <h3 className="text-base font-semibold text-ink-900">{receipt ? "Original receipt" : "Original CSV"}</h3>
      {files.length > 0 ? (
        <ul className="mt-2 space-y-3">
          {files.map((file) => (
            <li key={file.label}>
              {receipt ? <ReceiptPreview key={file.url} url={file.url} label={file.label} /> : null}
              <a
                href={file.url}
                target="_blank"
                rel="noreferrer"
                download={!receipt || undefined}
                className="tap-inline inline-flex items-center gap-2 text-sm link-action"
              >
                {receipt ? <ExternalLink size={15} aria-hidden /> : <Download size={15} aria-hidden />}
                {receipt ? `Open ${file.label}` : "Download original CSV"}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-ink-600">The original file is unavailable.</p>
      )}
    </section>
  );
}

function ReceiptPreview({ url, label }: { url: string; label: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? <p className="text-sm text-ink-600">Preview unavailable.</p> : (
    <img
      src={url}
      alt={label}
      loading="lazy"
      onError={() => setFailed(true)}
      className="mx-auto max-h-80 max-w-full rounded-lg border border-paper-200 object-contain"
    />
  );
}
