import { Link } from "react-router-dom";
import { Callout, FormPage } from "../../components/ui";
import { ButtonLink } from "../../components/Button";
import { Celebration } from "../../components/Confirmation";
import type { ImportResult } from "./types";
import { ResultDetails } from "../../components/ResultDetails";
import { UndoImportButton } from "../../components/UndoImportButton";
import { useBusinessProfiles } from "../../context/BusinessProfileContext";
import { useState } from "react";
import { CSV_IMPORT_HISTORY_PATH, csvBatchRecordsPath } from "../../lib/importHistory";

/**
 * The finished-import screen — stage 3 of the flow.
 *
 * Split out of the page component unchanged: this is purely a summary view
 * over a completed `ImportResult`, with no state of its own.
 */
export function ImportResultSummary({
  result,
  fromOnboarding,
}: {
  result: ImportResult;
  fromOnboarding: boolean;
}) {
  const hasReviewFlags = result.flagged > 0 || (result.largeExpenseFlagged ?? 0) > 0;
  // The COUNT, not the length of the list: a worker-run import caps the list
  // of skipped rows it persists, so `skipped.length` under-reports a large
  // file and "0 skipped" over a file that skipped 400 rows would be a lie.
  const skippedTotal = result.skippedCount ?? result.skipped.length;
  const failed = result.processingStatus === "FAILED";
  const hasSavedRecords = result.imported > 0;
  const clean = !failed && skippedTotal === 0 && !hasReviewFlags && result.duplicateOfBatchId === undefined;
  const { selected } = useBusinessProfiles();
  const [undone, setUndone] = useState(false);

  return (
    <FormPage eyebrow="Records" title={failed ? "Import stopped" : "Import complete"}>
      {failed ? (
        <div className="mb-4">
          <Callout tone="warn">
            {hasSavedRecords
              ? "Review the saved records, then import only the remaining rows."
              : "No records were saved. Check the source file, then import it again."}
          </Callout>
        </div>
      ) : null}
      {/*
        Confirmation.tsx names CSV import as one of the three moments that
        earns a designed ending — a lot of work landing at once — and it was
        the one that never got it. A clean import is a genuine payoff; an
        import with rows to review is not, so that case keeps the calm
        summary instead of being congratulated.
      */}
      {clean ? (
        <Celebration title={`${result.imported} record${result.imported === 1 ? "" : "s"} imported`}>
          {result.title}
        </Celebration>
      ) : null}

      {/*
        A clean import already got its Celebration above; the figures are for
        an import that left something to look at. The headline is what landed,
        and each count that needs attention carries its own way to it.
      */}
      {clean ? (
        <p className="mt-4 text-center text-sm text-ink-600">
          All {result.totalRows.toLocaleString()} rows imported. Nothing needs review.
        </p>
      ) : (
        <>
          <div className="summary-wash rounded-xl bg-paper-100 p-5">
            <p className="text-sm font-medium text-ink-600">{failed ? "Saved before it stopped" : "Imported"}</p>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
              <span className="figure text-4xl font-bold text-ink-900">{result.imported.toLocaleString()}</span>
              <span className="text-sm text-ink-600">of {result.totalRows.toLocaleString()} rows</span>
            </p>
            {/*
              Broken out only when the file actually held both. A single-type
              import already said what it was on the previous screen.
            */}
            {result.importedExpenses !== undefined &&
            result.importedSales !== undefined &&
            result.importedExpenses > 0 &&
            result.importedSales > 0 ? (
              <p className="figure mt-1 text-xs text-ink-600">
                {result.importedExpenses.toLocaleString()} expenses · {result.importedSales.toLocaleString()} sales
              </p>
            ) : null}
            {result.title ? <p className="mt-2 truncate text-xs text-ink-600" title={result.title}>{result.title}</p> : null}
          </div>

          {/*
            The flag counts used to be dead numbers. A count of things needing
            review, with no way to reach them, is worse than no count.
          */}
          <dl className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <ResultTile label="Skipped" value={skippedTotal} tone="danger" />
            <ResultTile label="Possible duplicates" value={result.flagged} tone="warn" reviewTo="/records/flagged" />
            <ResultTile label="Large expenses" value={result.largeExpenseFlagged ?? 0} tone="warn" reviewTo="/records/flagged" />
          </dl>
        </>
      )}

      {/*
        THE SAME FILE, IMPORTED TWICE.

        The server hashes the file's bytes and tells us when a previous
        COMPLETE import of this profile carried identical content. It is a
        warning and never a block — re-importing a corrected export is
        legitimate — but importing the same file twice by accident is the
        single most common way an owner doubles a month of records, and the
        only cheap moment to notice is now.

        The duplicate detector will also have flagged the rows individually;
        this says the thing those individual flags are all about.
      */}
      {result.duplicateOfBatchId !== undefined ? (
        <div className="mt-4">
          <Callout tone="warn">
            <b className="font-semibold">This file was imported before.</b>{" "}
            <Link
              to="/records/flagged"
              className="tap-inline font-semibold text-tone-accent underline underline-offset-2"
            >
              Review duplicates
            </Link>
          </Callout>
        </div>
      ) : null}

      {/*
        Said here rather than left to be discovered: these rows imported
        successfully, so nothing is wrong — but an expense with no category is
        missing from every category breakdown until it has one, and the owner
        would otherwise have no reason to go looking.
      */}
      {result.uncategorised ? (
        <div className="mt-4">
          <Callout tone="info">
            <b className="font-semibold">
              {result.uncategorised} uncategorised expense{result.uncategorised === 1 ? "" : "s"}.
            </b>{" "}
            <Link
              to="/records"
              className="tap-inline link"
            >
              Categorise
            </Link>
          </Callout>
        </div>
      ) : null}

      {skippedTotal > 0 ? (
        <div className="mt-4 rounded-lg bg-tint-danger p-3 text-xs text-tone-danger ring-1 ring-edge-danger">
          <p className="font-medium">
            {skippedTotal} row{skippedTotal === 1 ? "" : "s"} skipped
          </p>
          <ResultDetails label="Skipped CSV rows">
          <ul className="list-inside list-disc space-y-0.5">
            {result.skipped.map((s) => (
              <li key={s.row}>
                Row {s.row}: {s.reason}
              </li>
            ))}
          </ul>
          {/* A worker-run import caps the list it keeps. Saying so is the
              difference between "these are the skipped rows" and "these are
              some of them". */}
          {result.skipped.length < skippedTotal ? (
            <p className="mt-1.5 font-medium">
              Showing {result.skipped.length} of {skippedTotal} skipped rows.
            </p>
          ) : null}
          </ResultDetails>
        </div>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-3">
        {fromOnboarding && !failed ? (
          <ButtonLink to="/dashboard" variant={clean ? "primary" : "brand"}>
            Go to my dashboard
          </ButtonLink>
        ) : !failed || hasSavedRecords ? (
          /*
           * Straight to THIS import's records, not to all of them.
           *
           * It used to link to a bare /records, which dropped the owner into
           * every record they have ever had at the one moment they want to
           * look at the few hundred that just arrived — and left them to
           * rediscover the two filters (Source, then Which import) that
           * narrow it. The page already reads both from the URL, so the link
           * only has to say so.
           */
          <ButtonLink
            to={csvBatchRecordsPath(result.batchId)}
            variant={clean ? "primary" : "brand"}
          >
            {failed ? "Review saved records" : `See these ${result.imported} records`}
          </ButtonLink>
        ) : null}
        <ButtonLink
          to="/records/csv-imports/new"
          state={fromOnboarding ? { fromOnboarding: true } : undefined}
          variant={failed && !hasSavedRecords ? "primary" : "secondary"}
        >
          Import another file
        </ButtonLink>
        <ButtonLink to={CSV_IMPORT_HISTORY_PATH} variant="secondary">View past imports</ButtonLink>
      </div>
      {hasSavedRecords && selected && !undone ? (
        <div className="mt-4">
          <UndoImportButton batchId={result.batchId} businessProfileId={selected.id} onUndone={() => setUndone(true)} />
        </div>
      ) : null}
      {undone ? <p className="mt-4 text-sm text-ink-600">This import was undone.</p> : null}
    </FormPage>
  );
}

/** One count; a non-zero one is tinted by what it means and, where there is a queue, links to it. */
function ResultTile({
  label,
  value,
  tone,
  reviewTo,
}: {
  label: string;
  value: number;
  tone: "danger" | "warn";
  reviewTo?: string;
}) {
  const active = value > 0;
  const surface = !active
    ? "bg-paper ring-paper-200"
    : tone === "danger"
      ? "bg-tint-danger ring-edge-danger"
      : "bg-tint-accent ring-edge-accent";
  const ink = !active ? "text-ink-900" : tone === "danger" ? "text-tone-danger" : "text-tone-accent";
  return (
    <div className={`rounded-xl p-3 ring-1 ${surface}`}>
      <dt className={`text-xs font-medium ${active ? ink : "text-ink-500"}`}>{label}</dt>
      <dd className="mt-1 flex items-baseline justify-between gap-2">
        <span className={`figure text-2xl font-semibold ${ink}`}>{value.toLocaleString()}</span>
        {active && reviewTo ? (
          <Link to={reviewTo} className={`tap-inline text-xs font-semibold underline underline-offset-2 ${ink}`}>
            Review
          </Link>
        ) : null}
      </dd>
    </div>
  );
}
