import { useEffect, useState } from "react";
import { Download, ExternalLink, FileSpreadsheet, ReceiptText } from "lucide-react";
import { api } from "../lib/api";
import { formatCalendarDate } from "../lib/dates";
import { getErrorMessage } from "../lib/errors";
import type { SourceKind, SourceSelection } from "../lib/recordSource";
import type { RecordSourceDetails } from "../lib/types";
import { Button } from "./Button";
import { CsvSourceDetails } from "./CsvSourceDetails";
import { Money } from "./Money";
import { ReceiptSourceDetails } from "./ReceiptSourceDetails";
import { RecordSourceSkeleton } from "./RecordSourceSkeleton";
import { LoadingRows } from "./Skeleton";
import { Callout, Tag } from "./ui";

export function SourceDetails({ record, expanded = false, kindHint }: { record: SourceSelection; expanded?: boolean; kindHint?: SourceKind }) {
  const [request, setRequest] = useState<{ cursor?: string }>({});
  const [source, setSource] = useState<RecordSourceDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { id, type, businessProfileId } = record;

  useEffect(() => {
    const controller = new AbortController();
    api.get<RecordSourceDetails>("/records/source", {
      signal: controller.signal,
      params: {
        businessProfileId, recordType: type, recordId: id, cursor: request.cursor,
        csvReview: expanded ? "true" : undefined,
        csvSort: expanded ? "date_desc" : undefined,
      },
    }).then(({ data }) => {
      if (controller.signal.aborted) return;
      setSource((current) => request.cursor && current ? { ...data, records: [...current.records, ...data.records] } : data);
    }, (err: unknown) => {
      if (!controller.signal.aborted) setError(getErrorMessage(err));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [businessProfileId, id, type, expanded, request]);

  const nextCursor = source?.nextCursor;
  const receipt = source?.kind === "receipt_scan";
  const csvReview = expanded && !receipt;
  const SourceIcon = receipt ? ReceiptText : FileSpreadsheet;

  function load(cursor?: string) {
    setError(null);
    setLoading(true);
    setRequest({ cursor });
  }

  if (expanded && !source && loading) {
    return <RecordSourceSkeleton kind={kindHint} />;
  }

  if (expanded && source?.kind === "receipt_scan") {
    return <ReceiptSourceDetails key={source.sourceId} record={record} source={source} />;
  }

  if (expanded && source?.kind === "csv_import" && source.csvSummary) {
    return <CsvSourceDetails key={source.sourceId} record={record} source={source} summary={source.csvSummary} />;
  }

  return (
    <div className={expanded ? "min-w-0 space-y-5 rounded-2xl border border-paper-200 bg-paper p-4 sm:p-6" : "space-y-5"}>
      {source ? (
        <>
          <header className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b border-paper-200 pb-4">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-sm font-medium text-ink-600">
                <SourceIcon size={17} aria-hidden />
                {receipt ? "Receipt scan" : "CSV upload"}
              </p>
              <h2 className="mt-1 text-xl font-bold text-ink-900 [overflow-wrap:anywhere]">{source.title}</h2>
            </div>
            {csvReview && source.files[0] ? (
              <a href={source.files[0].url} target="_blank" rel="noreferrer" download className="link inline-flex min-h-tap items-center gap-2 text-sm">
                <Download size={16} aria-hidden />
                Download original CSV
              </a>
            ) : null}
          </header>
          <div className="space-y-5">
            <section className="min-w-0" aria-label="Records from this source">
              <h3 className="text-lg font-semibold text-ink-900">{csvReview ? "Imported rows" : "Records from this source"}</h3>
              {csvReview && source.files.length === 0 ? (
                <p className="mt-1 text-sm text-ink-600">The original file is unavailable.</p>
              ) : null}
              <div className={`scroll-slim relative mt-3 overflow-auto rounded-xl border border-paper-200 bg-paper ${expanded ? "max-h-[65vh]" : "max-h-64"}`} role="region" aria-label="Source records table" tabIndex={0}>
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">Records from this source</caption>
                  <thead className="sticky top-0 bg-paper-100 text-xs text-ink-600">
                    <tr>
                      {csvReview ? (
                        <>
                          <th scope="col" className="hidden px-3 py-2 sm:table-cell">Type</th>
                          <th scope="col" className="hidden px-3 py-2 sm:table-cell">Date</th>
                        </>
                      ) : null}
                      <th scope="col" className="px-3 py-2">{csvReview ? "Description" : "Record"}</th>
                      {!csvReview ? <th scope="col" className="hidden px-3 py-2 sm:table-cell">Date</th> : null}
                      {csvReview ? <th scope="col" className="w-1/5 px-3 py-2">Category</th> : null}
                      <th scope="col" className="px-3 py-2 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-paper-200">
                    {[source.selectedRecord, ...source.records].map((row) => {
                      const selected = row.type === type && row.id === id;
                      return (
                        <tr
                          key={`${row.type}:${row.id}`}
                          aria-current={selected ? "true" : undefined}
                          className={selected ? "bg-tint-brand" : undefined}
                        >
                          {csvReview ? (
                            <>
                              <td className="hidden px-3 py-2 sm:table-cell"><Tag kind={row.type} /></td>
                              <td className="hidden whitespace-nowrap px-3 py-2 text-ink-600 sm:table-cell">{formatCalendarDate(row.date)}</td>
                            </>
                          ) : null}
                          <th scope="row" className={`px-3 py-2 text-ink-900 ${selected ? "font-semibold" : "font-medium"}`}>
                            <span className="block [overflow-wrap:anywhere]">{row.description}</span>
                            <span className={`block text-xs font-normal text-ink-600 ${csvReview ? "sm:hidden" : ""}`}>{row.type === "expense" ? "Expense" : "Sale"}</span>
                            {selected ? <span className="block text-xs font-semibold text-tone-brand">Selected record</span> : null}
                            <span className="block text-xs font-normal text-ink-600 sm:hidden">{formatCalendarDate(row.date)}</span>
                          </th>
                          {!csvReview ? <td className="hidden whitespace-nowrap px-3 py-2 text-ink-600 sm:table-cell">{formatCalendarDate(row.date)}</td> : null}
                          {csvReview ? <td className="px-3 py-2 text-ink-600 [overflow-wrap:anywhere]">{row.categoryName || "—"}</td> : null}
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
            {!expanded ? <OriginalFiles kind={source.kind} files={source.files} /> : null}
          </div>
        </>
      ) : loading ? (
        <LoadingRows label="Loading source details…" />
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
    <section className="min-w-0 border-t border-paper-200 pt-4">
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
                className="link inline-flex min-h-tap items-center gap-2 text-sm"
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
