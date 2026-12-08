import { useEffect, useId, useState } from "react";
import { InfoTip } from "../components/InfoTip";
import { ReviewChecksGuide } from "../lib/figureGuides";
import { Link } from "react-router-dom";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { api } from "../lib/api";
import { cachedApiGet, peekCachedApiData } from "../lib/serverStateApi";
import { apiPage } from "../lib/apiPage";
import { getErrorMessage } from "../lib/errors";
import type {
  ChatFocus,
  AnomalyFindingPage,
  BusinessProfile,
  FlaggedRecordCounts,
  FlaggedRecordPage,
  ImportBatchSummary,
  RecordItem,
} from "../lib/types";
import {
  CATEGORY_LABELS,
  REVIEW_CATEGORIES,
  buildReviewQueue,
  feedbackActions,
  filterQueue,
  type DuplicateGroup,
  type FeedbackAction,
  type ReviewFilter,
  type ReviewItem,
} from "../lib/findingPresentation";
import { SIGNAL_COPY } from "../lib/confidenceBands";
import { flaggedCountRequest } from "./records/filters";
import { Callout, Card, PageHead, Pill } from "../components/ui";
import { Alert } from "../components/Alert";
import { DuplicateReviewModal } from "../components/DuplicateReviewModal";
import { useAskFinSight } from "../components/AskFinSightButton";
import { Button } from "../components/Button";
import { AutoLoadMore } from "../components/AutoLoadMore";
import { EmptyState } from "../components/EmptyState";
import { FormError } from "../components/Field";
import { Money } from "../components/Money";
import { LargeExpenseReason } from "../components/LargeExpenseReason";
import { SkeletonRows } from "../components/Skeleton";
import { formatCalendarDate, toLocalIsoDate } from "../lib/dates";
import { useConfirm } from "../components/ConfirmDialog";
import { useToast } from "../components/Toast";

/** How many findings one page of the queue asks for. */
const FINDINGS_PAGE_SIZE = 25;

/**
 * How many flagged records one page asks for — the server's ceiling.
 *
 * This request used to send no bound at all and take whatever came back. A
 * business that re-imported one spreadsheet flags every row it re-adds, so
 * "whatever came back" was tens of thousands of records and megabytes of JSON.
 * The server now caps an unbounded request at 200 and says so in an
 * X-Next-Cursor header, which means the old code silently stopped showing the
 * 201st flagged record onwards. Asking by page is how the rest become
 * reachable at all.
 */
const FLAGGED_PAGE_SIZE = 100;

/**
 * How many record ids one bulk-resolve request may carry.
 *
 * A duplicate group IS the unbounded case — the whole point of the group card
 * is settling hundreds of re-imported rows in one decision — and the server
 * rejects more than 1000 ids per side outright. Chunking below that keeps a
 * 3,000-row group a sequence of accepted requests instead of one 400.
 */
const BULK_RESOLVE_CHUNK = 500;

/** `list` split into chunks of at most `size`; `[]` stays `[]`. */
function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** How sure FinSight is, as words. Never a raw score — see ADR-4. */
/** GET /records/large-expenses/held: the exact records "Confirm all" would confirm. */
interface HeldLargeExpenses {
  count: number;
  total: number;
  ids: number[];
  sample: { id: number; date: string; description: string; amount: number }[];
}

/**
 * Large expenses saved while size still held a record for review. They stay out
 * of every total until confirmed, and one decision is what an owner with a
 * whole imported year of them needs. Refetched whenever the queue reloads.
 */
function HeldLargeExpensesBanner({
  businessProfileId,
  refreshKey,
  onConfirmed,
}: {
  businessProfileId: number;
  refreshKey: unknown;
  onConfirmed: () => Promise<void>;
}) {
  const confirm = useConfirm();
  const toast = useToast();
  const [held, setHeld] = useState<HeldLargeExpenses | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<HeldLargeExpenses>("/records/large-expenses/held", { signal: controller.signal, params: { businessProfileId } })
      .then(({ data }) => setHeld(data))
      .catch(() => undefined);
    return () => controller.abort();
  }, [businessProfileId, refreshKey]);

  if (!held || held.count === 0) return null;
  const { count, total, ids, sample } = held;
  const plural = count === 1 ? "" : "s";

  async function confirmAll() {
    const ok = await confirm({
      title: `Confirm ${count} large expense${plural}?`,
      body: (
        <>
          <ul className="space-y-1">
            {sample.map((r) => (
              <li key={r.id} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">{r.description} · {formatCalendarDate(r.date)}</span>
                <Money value={r.amount} />
              </li>
            ))}
          </ul>
          {count > sample.length ? <p className="mt-1">and {count - sample.length} more.</p> : null}
          <p className="mt-2">
            Together <Money value={total} />. They will count in your totals. Any that now look like a
            duplicate stay here for you to decide.
          </p>
        </>
      ),
      confirmLabel: `Confirm ${count}`,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      let confirmed = 0;
      for (const part of chunk(ids, BULK_RESOLVE_CHUNK)) {
        const res = await api.post<{ confirmed: number }>("/records/large-expenses/confirm", {
          businessProfileId,
          expenseIds: part,
        });
        confirmed += res.data.confirmed;
      }
      await onConfirmed();
      toast(`Confirmed ${confirmed} large expense${confirmed === 1 ? "" : "s"}`);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-4">
      <Callout tone="warn">
        <p className="font-semibold text-ink-900">
          {count} large expense{plural} {count === 1 ? "isn't" : "aren't"} counted yet
        </p>
        <p className="mt-1 text-sm">
          {count === 1 ? "It was" : "They were"} held because of {count === 1 ? "its" : "their"} size, together{" "}
          <Money value={total} />. Large expenses now count straight away.
        </p>
        {error ? <div className="mt-2"><FormError>{error}</FormError></div> : null}
        <Button type="button" variant="secondary" size="sm" className="mt-2" disabled={busy} onClick={() => void confirmAll()}>
          Confirm all {count} large expense{plural}
        </Button>
      </Callout>
    </div>
  );
}

function SignalBadge({ signal }: { signal: ReviewItem["signal"] }) {
  const copy = SIGNAL_COPY[signal];
  const tone = copy.tone === "info" ? "info" : copy.tone === "warn" ? "warn" : "danger";
  return (
    <span title={copy.detail}>
      <Pill tone={tone}>{copy.label}</Pill>
    </span>
  );
}

/**
 * "Why FinSight flagged this" — the technical account, one click away.
 *
 * Everything in here is real and worth keeping (a support conversation about a
 * bad flag is unanswerable without the detector version), and none of it
 * belongs on the primary card: ADR-4's rule is that "Isolation Forest",
 * contamination and raw scores are never the owner-facing explanation. So the
 * card says what happened in the owner's numbers and this says what produced
 * it.
 */
function AuditSection({ item }: { item: ReviewItem }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const audit = item.audit;
  if (!audit) return null;

  const entries = Object.entries(audit.metadata ?? {}).filter(([, v]) => v !== null && v !== undefined);

  return (
    <div className="mt-3 border-t border-paper-200 pt-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        className="tap-inline text-xs link-action"
      >
        {open ? "Hide why FinSight flagged this" : "Why FinSight flagged this"}
      </button>
      <div id={panelId} hidden={!open}>
        <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[10rem_1fr]">
          <dt className="text-ink-500">Detector</dt>
          <dd className="text-ink-800">{audit.method ?? "—"}</dd>
          <dt className="text-ink-500">Detector version</dt>
          <dd className="figure text-ink-800">{audit.detectorVersion ?? "—"}</dd>
          <dt className="text-ink-500">Finding type</dt>
          <dd className="text-ink-800">{audit.type}</dd>
          <dt className="text-ink-500">Internal score</dt>
          <dd className="figure text-ink-800">{audit.score === null ? "not scored" : audit.score}</dd>
          <dt className="text-ink-500">Finding ID</dt>
          <dd className="figure text-ink-800">#{audit.findingId}</dd>
          {entries.map(([key, value]) => (
            <div key={key} className="contents">
              <dt className="text-ink-500">{key}</dt>
              <dd className="figure break-words text-ink-800">{String(value)}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-xs leading-relaxed text-ink-500">
          A comparison with this business's own history, not a claim that anything is wrong.
        </p>
      </div>
    </div>
  );
}

export function FlaggedRecords() {
  const { selected } = useBusinessProfiles();
  /*
   * The record count the dashboard and the Records button show. The chips below
   * count cards instead (a duplicate group is one card; a missing payment has
   * no record), so the page names the shared number before the chips.
   */
  const [flaggedRecordCount, setFlaggedRecordCount] = useState<number | null>(null);
  useEffect(() => {
    setFlaggedRecordCount(null);
    if (!selected) return;
    const controller = new AbortController();
    const { url, params, scope } = flaggedCountRequest(selected.id);
    cachedApiGet<FlaggedRecordCounts>(url, { signal: controller.signal, params }, scope)
      .then(({ data }) => setFlaggedRecordCount(data.total))
      .catch(() => undefined);
    return () => controller.abort();
  }, [selected]);
  const confirm = useConfirm();
  const toast = useToast();
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [findings, setFindings] = useState<AnomalyFindingPage["items"]>([]);
  const [findingsCursor, setFindingsCursor] = useState<number | null>(null);
  const [flaggedCursor, setFlaggedCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [batches, setBatches] = useState<ImportBatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [supplementErrors, setSupplementErrors] = useState({ findings: false, batches: false });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [comparing, setComparing] = useState<RecordItem | null>(null);
  const [filter, setFilter] = useState<ReviewFilter>("all");
  /*
   * "Explain this flag" opens the Ask FinSight drawer with a question built
   * from the card they are looking at. This screen has no floating trigger of
   * its own — the entry point is the per-finding action, which is the only
   * place the question can be made specific.
   */
  const askFinSight = useAskFinSight("Records Review");
  const queueId = useId();

  async function load(signal?: AbortSignal) {
    /*
     * No business — an owner who chose "Skip for now". Settles rather than
     * bails: `loading` starts true, so returning silently held the queue under
     * its skeleton forever. An empty queue is the honest answer.
     */
    if (!selected) {
      setRecords([]);
      setFindings([]);
      setBatches([]);
      setFlaggedCursor(null);
      setFindingsCursor(null);
      setError(null);
      setSupplementErrors({ findings: false, batches: false });
      setLoading(false);
      return;
    }
    /*
     * The first page of each queue comes through the shared read cache, keyed
     * and tagged like the Expense Insights flagged panel, so a ledger change
     * or a finding decision anywhere clears it (lib/api.ts). A return visit
     * shows the queue it left at once and refreshes behind it.
     */
    const flaggedRequest = {
      url: "/records/flagged",
      params: { businessProfileId: selected.id, limit: FLAGGED_PAGE_SIZE },
      scope: {
        businessProfileId: selected.id,
        filters: { flagged: true, type: "all" },
        pagination: { cursor: null, limit: FLAGGED_PAGE_SIZE },
        tags: ["records", "financial"],
      },
    };
    const findingsRequest = {
      url: "/insights/findings",
      params: { businessProfileId: selected.id, status: "OPEN", take: FINDINGS_PAGE_SIZE },
      scope: {
        businessProfileId: selected.id,
        filters: { status: "OPEN" },
        pagination: { cursor: null, limit: FINDINGS_PAGE_SIZE },
        tags: ["insights-findings", "financial"],
      },
    };
    const cachedFlagged = peekCachedApiData<FlaggedRecordPage>(
      flaggedRequest.url,
      { params: flaggedRequest.params },
      flaggedRequest.scope,
    );
    const cachedFindings = peekCachedApiData<AnomalyFindingPage>(
      findingsRequest.url,
      { params: findingsRequest.params },
      findingsRequest.scope,
    );
    // Only the two together: the queue's "Nothing needs review" verdict reads
    // both, and a saved flag list beside findings still unknown would say it.
    const savedQueue = cachedFlagged && cachedFindings;
    if (savedQueue) {
      setRecords(cachedFlagged.data.items);
      setFlaggedCursor(cachedFlagged.data.nextCursor);
      setFindings(cachedFindings.data.items);
      setFindingsCursor(cachedFindings.data.nextCursor);
    }
    setLoading(!savedQueue);
    setError(null);
    try {
      /*
       * Together rather than in sequence, and each supplement degrades on its
       * own. The legacy column flags are the core read — losing them is worth
       * an error banner. The detector findings and the batch titles are not:
       * a queue that shows every duplicate but cannot name the import it came
       * from is still the screen the owner opened.
       */
      const [flagged, findingPage, importBatches] = await Promise.all([
        cachedApiGet<FlaggedRecordPage>(
          flaggedRequest.url,
          { signal, params: flaggedRequest.params },
          flaggedRequest.scope,
        ),
        cachedApiGet<AnomalyFindingPage>(
          findingsRequest.url,
          { signal, params: findingsRequest.params },
          findingsRequest.scope,
        )
          .then((response) => ({ ...response, failed: false }))
          .catch(() => ({ data: { items: [], nextCursor: null } as AnomalyFindingPage, failed: true })),
        api
          .get<{ items: ImportBatchSummary[]; nextCursor: string | null } | ImportBatchSummary[]>("/records/csv-imports/batches", {
            signal,
            params: { businessProfileId: selected.id, pageSize: 50 },
          })
          .then((response) => ({ data: apiPage(response.data).items, failed: false }))
          .catch(() => ({ data: [] as ImportBatchSummary[], failed: true })),
      ]);
      /*
       * The two supplements swallow their own rejection, so an abort reaches
       * here as an empty page rather than a throw. Checked before ANY write:
       * a superseded queue settling would put the previous business profile's
       * flagged records — or a spurious empty queue — under the new one.
       */
      if (signal?.aborted) return;
      setRecords(flagged.data.items);
      setFlaggedCursor(flagged.data.nextCursor);
      setFindings(findingPage.data.items);
      setFindingsCursor(findingPage.data.nextCursor);
      setBatches(importBatches.data);
      setSupplementErrors({ findings: findingPage.failed, batches: importBatches.failed });
    } catch (err) {
      if (signal?.aborted) return;
      setError(getErrorMessage(err));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  /**
   * The next page of the queue, appended rather than replacing what's on
   * screen.
   *
   * One button for two paginated sources, because the queue the owner sees is
   * one list: flagged records and detector findings are merged and grouped
   * before anything is rendered, so "there is more" is true when EITHER has
   * another page, and pressing it should advance whichever still can. The two
   * requests go together so a second page costs one round trip, and each
   * cursor only moves if its own request came back.
   */
  async function loadMore() {
    if (!selected) return;
    if (findingsCursor === null && flaggedCursor === null) return;
    setLoadingMore(true);
    setError(null);
    try {
      const [findingPage, flaggedPage] = await Promise.all([
        findingsCursor === null
          ? null
          : api.get<AnomalyFindingPage>("/insights/findings", {
              params: {
                businessProfileId: selected.id,
                status: "OPEN",
                take: FINDINGS_PAGE_SIZE,
                cursorId: findingsCursor,
              },
            }),
        flaggedCursor === null
          ? null
          : api.get<FlaggedRecordPage>("/records/flagged", {
              params: {
                businessProfileId: selected.id,
                limit: FLAGGED_PAGE_SIZE,
                cursor: flaggedCursor,
              },
            }),
      ]);
      if (findingPage) {
        setFindings((prev) => [...prev, ...findingPage.data.items]);
        setFindingsCursor(findingPage.data.nextCursor);
      }
      if (flaggedPage) {
        setRecords((prev) => [...prev, ...flaggedPage.data.items]);
        setFlaggedCursor(flaggedPage.data.nextCursor);
      }
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  }

  function path(record: RecordItem) {
    return record.type === "expense" ? `/records/expenses/${record.id}` : `/records/sales/${record.id}`;
  }

  function editPath(record: RecordItem) {
    return record.type === "expense"
      ? `/records/expenses/${record.id}/edit`
      : `/records/sales/${record.id}/edit`;
  }

  /**
   * `intent` changes only the wording, not the request — the API has one way to
   * resolve a column flag. It is worth distinguishing anyway: "Keep" means "yes,
   * that happened", and "this is normal" means "your rule is wrong about my
   * business", and echoing back which one the owner said is what makes the
   * second feel heard rather than ignored.
   */
  async function handleKeep(item: ReviewItem, intent: "keep" | "normal" = "keep") {
    const record = item.record;
    if (!record) return;
    setBusyKey(item.key);
    try {
      await api.patch(path(record), {
        duplicateStatus: "Not a Duplicate",
        reviewStatus: "Reviewed",
        // Answers the large-expense advice too, so the record leaves the queue.
        ...(record.type === "expense" && record.largeExpenseFlag ? { largeExpenseFlag: false } : {}),
      });
      await load();
      toast(
        intent === "normal"
          ? `Noted — "${record.description}" is normal for your business`
          : `Kept "${record.description}"`,
      );
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDiscard(item: ReviewItem) {
    const record = item.record;
    if (!record) return;
    const ok = await confirm({
      title: `Discard "${record.description}"?`,
      body: <>The record is deleted and leaves every figure.</>,
      confirmLabel: "Discard record",
      tone: "danger",
    });
    if (!ok) return;

    setBusyKey(item.key);
    try {
      await api.delete(path(record), {
        serverStateScope: { businessProfileId: record.businessProfileId },
      });
      await load();
      toast(`Discarded "${record.description}"`);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  /** One of the five feedback values, sent against a detector finding. */
  async function handleFeedback(item: ReviewItem, action: FeedbackAction) {
    if (!item.finding || !selected) return;
    setBusyKey(item.key);
    try {
      await api.patch(
        `/insights/findings/${item.finding.id}/review`,
        {
          status: action.status,
          feedback: action.feedback,
        },
        { serverStateScope: { businessProfileId: selected.id } },
      );
      await load();
      toast(action.toast);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  /**
   * One decision applied to a whole group.
   *
   * The confirm states the count and says what survives. "Discard 40 records"
   * on its own reads as though it might take the owner's real purchases with
   * it — naming the originals as safe is the difference between a button
   * someone can press and one they abandon.
   */
  async function handleGroup(group: DuplicateGroup, action: "keep" | "discard") {
    if (!selected) return;
    const count = group.records.length;

    if (action === "discard") {
      const ok = await confirm({
        title: `Discard ${count} record${count === 1 ? "" : "s"}?`,
        body: (
          <>
            This deletes {count === 1 ? "this copy" : `these ${count} copies`} for good. The original
            record{count === 1 ? "" : "s"} they duplicate {count === 1 ? "is" : "are"} not flagged and{" "}
            {count === 1 ? "stays" : "stay"} exactly as {count === 1 ? "it is" : "they are"}.
          </>
        ),
        confirmLabel: `Discard ${count} record${count === 1 ? "" : "s"}`,
        tone: "danger",
      });
      if (!ok) return;
    }

    setBusyKey(group.key);
    try {
      /*
       * Sent in chunks, and sequentially. A group is exactly where an
       * unbounded id list comes from, and the server refuses more than 1000
       * per side — so a genuinely large re-import would fail outright as one
       * request. Sequential rather than parallel for the same reason the
       * server resolves its two halves in order: these requests delete
       * records that can share an import batch, and the batch cleanup counts
       * what is left.
       */
      const expenseChunks = chunk(
        group.records.filter((r) => r.type === "expense").map((r) => r.id),
        BULK_RESOLVE_CHUNK,
      );
      const salesChunks = chunk(
        group.records.filter((r) => r.type === "sales").map((r) => r.id),
        BULK_RESOLVE_CHUNK,
      );
      let resolved = 0;
      for (let i = 0; i < Math.max(expenseChunks.length, salesChunks.length); i += 1) {
        const res = await api.post<{ resolved: number }>("/records/duplicates/resolve", {
          businessProfileId: selected.id,
          action,
          expenseIds: expenseChunks[i] ?? [],
          salesIds: salesChunks[i] ?? [],
        });
        resolved += res.data.resolved;
      }
      await load();
      // The server's count, not the group's — it excludes anything already
      // resolved in another tab, and saying "40" when 38 were left would be a
      // small lie about the owner's own books.
      toast(
        action === "keep"
          ? `Kept ${resolved} record${resolved === 1 ? "" : "s"}`
          : `Discarded ${resolved} record${resolved === 1 ? "" : "s"}`,
      );
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  /*
   * The card's finding (or, for a legacy flag, its record) travels with the
   * question by id, so the answer is about THIS card rather than whichever
   * open finding the model picked from the queue.
   */
  function explain(item: ReviewItem) {
    const focus: ChatFocus | undefined = item.finding
      ? { kind: "finding", findingId: item.finding.id }
      : item.record
        ? { kind: "record", recordType: item.record.type, recordId: item.record.id }
        : undefined;
    askFinSight(item.explainQuestion, undefined, focus);
  }

  /*
   * Read-only queue, so no business means an empty queue rather than a gate
   * card — "nothing needs review" is exactly true of an app with no records.
   * `selected` is narrowed by the `!selected ||` test below, which is why the
   * cards that need the profile can still be handed it.
   */

  const queue = buildReviewQueue({ findings, records, batches });
  const visible = filterQueue(queue, filter);
  const nothingAtAll = queue.counts.all === 0;

  return (
    <div>
      <PageHead
        eyebrow="Records management"
        title="Needs review"
        info={
          <InfoTip title="How FinSight checks your records" label="How FinSight checks your records">
            <ReviewChecksGuide />
          </InfoTip>
        }
        subtitle={
          flaggedRecordCount === null
            ? "Duplicates, unusual spending and unclear scans."
            : `${flaggedRecordCount} flagged record${flaggedRecordCount === 1 ? "" : "s"}, plus spending patterns and missing payments FinSight noticed. Duplicates from one import share a card.`
        }
      />

      {error ? (
        <div className="mb-4">
          <FormError>{error}</FormError>
        </div>
      ) : null}

      {supplementErrors.findings || supplementErrors.batches ? (
        <div className="mb-4"><Callout tone="warn">
          <p role="status">{supplementErrors.findings ? "Some spending checks couldn't load. Available record flags are still shown." : "Import names couldn't load. Available review items are still shown."}</p>
          <Button type="button" variant="secondary" size="sm" disabled={loading} className="mt-2" onClick={() => void load()}>Retry review checks</Button>
        </Callout></div>
      ) : null}

      {!loading && selected ? (
        <HeldLargeExpensesBanner businessProfileId={selected.id} refreshKey={records} onConfirmed={() => load()} />
      ) : null}

      {/*
        The chips are toggle buttons, not tabs: they filter one list in place
        rather than swapping panels, and `aria-pressed` says which one is on
        without claiming a tablist that doesn't exist. Each names its own count,
        so choosing a filter is an informed choice rather than a gamble about
        what it hides.
      */}
      {loading || !selected || nothingAtAll ? null : (
        <div role="group" aria-label="Filter the review queue" className="mb-4 flex flex-wrap gap-2">
          {(["all", ...REVIEW_CATEGORIES] as ReviewFilter[]).map((chip) => {
            const active = filter === chip;
            return (
              <button
                key={chip}
                type="button"
                aria-pressed={active}
                aria-controls={queueId}
                onClick={() => setFilter(chip)}
                className={`min-h-tap rounded-full px-4 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "bg-control text-on-control"
                    : "border border-control-edge bg-paper text-ink-700 hover:bg-paper-100"
                }`}
              >
                {CATEGORY_LABELS[chip]}
                <span className={`figure ml-1.5 text-xs ${active ? "opacity-80" : "text-ink-500"}`}>
                  {queue.counts[chip]}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {loading ? (
        <Card>
          <SkeletonRows rows={4} />
        </Card>
      ) : !selected || nothingAtAll ? (
        error || supplementErrors.findings ? (
          <EmptyState title="Review checks are incomplete" icon="!">
            Retry the checks to see what needs your attention.
            {error ? <Button type="button" variant="secondary" className="mt-3" onClick={() => void load()}>Retry review checks</Button> : null}
          </EmptyState>
        ) : <EmptyState title="Nothing needs review" icon="✓" />
      ) : (
        <div id={queueId} className="space-y-3">
          {/* Said once for every group below rather than repeated on each card. */}
          {visible.groups.length > 0 ? (
            <Alert kind="duplicate">
              Each duplicate has the same date, amount and description as a record you already had, often from
              importing a file twice. Discarding a duplicate leaves the original untouched.
            </Alert>
          ) : null}
          {visible.groups.map((group) => (
            <GroupCard
              key={group.key}
              group={group}
              busy={busyKey === group.key}
              onKeep={() => handleGroup(group, "keep")}
              onDiscard={() => handleGroup(group, "discard")}
              onCompare={setComparing}
              editPath={editPath}
            />
          ))}

          {visible.items.map((item) => (
            <ReviewCard
              key={item.key}
              item={item}
              profile={selected}
              busy={busyKey === item.key}
              editPath={editPath}
              onFeedback={(action) => handleFeedback(item, action)}
              onKeep={(intent) => handleKeep(item, intent)}
              onDiscard={() => handleDiscard(item)}
              onExplain={() => explain(item)}
            />
          ))}

          {visible.groups.length === 0 && visible.items.length === 0 ? (
            <EmptyState compact title={`Nothing under "${CATEGORY_LABELS[filter]}"`} icon="✓">
              Other filters have items.
            </EmptyState>
          ) : null}

          {/* One loader for the merged queue: it advances whichever source still has a page left. */}
          {findingsCursor !== null || flaggedCursor !== null ? (
            <AutoLoadMore
              onLoadMore={() => void loadMore()}
              loading={loadingMore}
              paused={Boolean(error)}
              label="Show more"
            />
          ) : null}
        </div>
      )}

      <DuplicateReviewModal
        recordId={comparing?.id ?? null}
        recordType={comparing?.type ?? "expense"}
        open={comparing !== null}
        onClose={() => setComparing(null)}
        onResolved={() => void load()}
      />
    </div>
  );
}

/** A timestamp as the business's own calendar day, so an evening detection in Manila isn't dated tomorrow. */
function instantDate(iso: string, timeZone?: string): string {
  return formatCalendarDate(toLocalIsoDate(new Date(iso), timeZone));
}

/**
 * One thing to review.
 *
 * The card's order IS the ADR-4 contract, top to bottom: plain-language title,
 * the record it is about, the confidence band as words, one to three reasons,
 * the comparison baseline, where and when it came from, then the actions, then
 * the audit expander. Nothing technical appears above the fold.
 */
function ReviewCard({
  item,
  profile,
  busy,
  editPath,
  onFeedback,
  onKeep,
  onDiscard,
  onExplain,
}: {
  item: ReviewItem;
  profile: BusinessProfile;
  busy: boolean;
  editPath: (r: RecordItem) => string;
  onFeedback: (action: FeedbackAction) => void;
  onKeep: (intent: "keep" | "normal") => void;
  onDiscard: () => void;
  onExplain: () => void;
}) {
  const record = item.record;
  // A finding about an expense that isn't itself flagged still says which expense it is.
  const expense = record ? null : item.finding?.expense ?? null;
  const expenseId = item.finding?.expenseRecordId ?? null;
  const actions = feedbackActions(item.category);

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-ink-900">{item.title}</h2>
          {record ? (
            <p className="mt-0.5 text-sm text-ink-700">
              <Money value={record.amount} decimals /> · {formatCalendarDate(record.date)} ·{" "}
              <span className="capitalize">{record.type}</span>
            </p>
          ) : expense ? (
            <p className="mt-0.5 text-sm text-ink-700">
              <Money value={expense.amount} decimals /> · {formatCalendarDate(expense.date)} · {expense.description}
            </p>
          ) : null}
          <p className="mt-0.5 text-xs text-ink-500">
            {item.source}
            {item.detectedAt ? ` · noticed ${instantDate(item.detectedAt, profile.timezone)}` : null}
          </p>
        </div>
        <SignalBadge signal={item.signal} />
      </div>

      {/* Plain text, not an alert box: with a long queue, a tinted box on every card made every card look urgent. */}
      <div className="mt-3 space-y-1 text-sm text-ink-800">
        {item.reasons.map((reason, i) =>
          reason.kind === "large-expense-threshold" && record ? (
            <p key={`threshold-${i}`}>
              <LargeExpenseReason record={record} profile={profile} />
            </p>
          ) : (
            <p key={`${reason.text}-${i}`}>{reason.text}</p>
          ),
        )}
        {item.baseline ? <p className="text-ink-500">{item.baseline}</p> : null}
        {item.evidence.map((line) => <p key={line} className="text-ink-500">{line}</p>)}
        {record || (expense && expenseId !== null) ? (
          <Link
            to={record ? editPath(record) : `/records/expenses/${expenseId}/edit`}
            className="tap-inline inline-block text-sm link-action"
          >
            Open this record
          </Link>
        ) : null}
      </div>

      <div className="mt-2 space-y-2">

        {/*
          The legacy column flag as a SECONDARY line on the detector's card,
          never as a second card. Both surfaces were telling the owner about
          the same record, and answering one used to leave the other sitting
          there looking unanswered.
        */}
        {item.finding && item.legacy.largeExpense && record ? (
          <p className="text-xs leading-relaxed text-ink-500">
            <span className="font-medium text-ink-700">Also flagged as a large expense.</span>{" "}
            <LargeExpenseReason record={record} profile={profile} />
          </p>
        ) : null}
        {item.finding && item.legacy.duplicate ? (
          <p className="text-xs text-ink-500">
            <span className="font-medium text-ink-700">Also flagged as a possible duplicate</span> when it
            was saved.
          </p>
        ) : null}
      </div>

      <div className="mt-4 flex flex-wrap gap-2 border-t border-paper-200 pt-3">
        {item.finding ? (
          actions.map((action, i) => (
            <Button
              key={action.feedback}
              size="sm"
              // The two likeliest answers lead; the rest stay one tap away without competing.
              variant={i < 2 ? "secondary" : "ghost"}
              disabled={busy}
              onClick={() => onFeedback(action)}
            >
              {action.label}
            </Button>
          ))
        ) : (
          <>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onKeep("keep")}>
              Keep
            </Button>
            {item.legacy.largeExpense ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onKeep("normal")}>
                This is normal for my business
              </Button>
            ) : null}
            <Button size="sm" variant="danger" disabled={busy} onClick={onDiscard}>
              Discard
            </Button>
          </>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onExplain}>
          Explain this flag
        </Button>
      </div>

      <AuditSection item={item} />
    </Card>
  );
}

/**
 * One group of duplicates and the single decision that settles it.
 *
 * HOW THIS PAGE GROUPS DUPLICATES, AND WHY IT GROUPS THEM AT ALL. A flat list
 * asks the owner one question per flagged record. That is fine for three and
 * unusable for three hundred — and three hundred is not a strange case, it is
 * what re-importing one spreadsheet produces. The answer the owner gives to
 * the first row is almost always the answer they would give to every row, so
 * the screen asks once. See findingPresentation.ts for the grouping rule and
 * for why every flagged record belongs to exactly one group.
 *
 * The member list is collapsed behind a count. Expanded by default would put
 * the page back where it started — a wall of individual records.
 */
function GroupCard({
  group,
  busy,
  onKeep,
  onDiscard,
  onCompare,
  editPath,
}: {
  group: DuplicateGroup;
  busy: boolean;
  onKeep: () => void;
  onDiscard: () => void;
  /** Settles one record against the one it copies, for when the group is not all one answer. */
  onCompare: (r: RecordItem) => void;
  editPath: (r: RecordItem) => string;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const count = group.records.length;
  const first = group.records[0]!;
  const total = group.records.reduce((sum, r) => sum + r.amount, 0);

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {group.batch ? (
            <>
              <h2 className="text-base font-semibold text-ink-900">{group.batch.title}</h2>
              <p className="mt-0.5 text-sm text-ink-700">
                Imported {instantDate(group.batch.uploadDate)} · {count} possible
                duplicate{count === 1 ? "" : "s"} · <Money value={total} />
              </p>
            </>
          ) : (
            <>
              <h2 className="text-base font-semibold text-ink-900">{first.description}</h2>
              <p className="mt-0.5 text-sm text-ink-700">
                {formatCalendarDate(first.date)} · <Money value={first.amount} /> · {count} cop
                {count === 1 ? "y" : "ies"}
              </p>
            </>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={onKeep}>
            Keep {count === 1 ? "it" : `all ${count}`}
          </Button>
          <Button size="sm" variant="danger" disabled={busy} onClick={onDiscard}>
            Discard {count === 1 ? "it" : `all ${count}`}
          </Button>
        </div>
      </div>


      {/*
        Detector findings about records already in this group, folded in as a
        line rather than escaping as their own cards. Two surfaces for one
        record would let it be discarded from one and kept from the other, and
        whichever was clicked second would act on a record that no longer
        exists.
      */}
      {group.findings.length > 0 ? (
        <p className="mt-2 text-xs text-ink-500">
          <span className="font-medium text-ink-700">
            FinSight's duplicate check flagged {group.findings.length} of these separately.
          </span>{" "}
          Settling the group answers all of them.
        </p>
      ) : null}

      <div className="mt-3 border-t border-paper-200 pt-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={listId}
          className="tap-inline text-xs link-action"
        >
          {open ? "Hide these records" : `Show ${count === 1 ? "this record" : `these ${count} records`}`}
        </button>
        <ul id={listId} hidden={!open} className="scroll-slim mt-2 max-h-64 space-y-1 overflow-y-auto">
          {group.records.map((r) => (
            <li key={`${r.type}-${r.id}`} className="flex items-center justify-between gap-3 text-sm">
              <Link
                to={editPath(r)}
                className="min-w-0 truncate py-3 link-action"
              >
                {r.description}
                <span className="ml-1.5 whitespace-nowrap text-xs text-ink-500">{formatCalendarDate(r.date)}</span>
              </Link>
              <span className="flex shrink-0 items-center gap-3">
                <span className="text-ink-800">
                  <Money value={r.amount} decimals />
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={`Compare ${r.description} with the record it copies`}
                  onClick={() => onCompare(r)}
                >
                  Compare
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}
