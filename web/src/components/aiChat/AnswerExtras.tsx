import { useId, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Copy, ThumbsDown, ThumbsUp } from "lucide-react";
import { api } from "../../lib/api";
import { getErrorMessage } from "../../lib/errors";
import { basisSentence, CHAT_PAGE_ROUTES, recordHref, recordsFilterHref } from "../../lib/chatLinks";
import { useToast } from "../Toast";
import { useBusinessProfiles } from "../../context/BusinessProfileContext";
import { watchRecurringPattern } from "../../pages/expenseInsight/reviewRequests";
import { Button } from "../Button";
import { Money } from "../Money";
import { IconArrowRight, IconChevronDown } from "../icons";
import type { ChatAction, ChatAnswerMetadata, ChatAnswerTable } from "../../lib/types";

/**
 * Everything the server resolved alongside one of Fin's replies.
 *
 * None of it is the model's say-so. Record links are records the server put in
 * that message's context (so they are always this owner's), page links come
 * from a fixed catalogue mapped to routes in lib/chatLinks, and actions are
 * built by the server from the flag the chat was opened on. An action still
 * runs only when the owner presses it, through the same endpoint the review
 * queue's own buttons use.
 *
 * Actions are shown on the LATEST reply only: an older reply's suggestions
 * belong to a moment that has passed, and its flag may have been reviewed
 * since. Follow-up questions are not drawn here at all; the drawer shows the
 * latest reply's in one row above the composer.
 */

interface Props {
  metadata: ChatAnswerMetadata;
  /** The reply text, for Copy answer. */
  content: string;
  latest: boolean;
  feedback: "up" | "down" | null;
  onRate: (feedback: "up" | "down" | null) => void;
  /** Leaving the drawer for a page closes it, so the page is not under a dialog. */
  onNavigate: () => void;
  /** The latest answer's version switcher and "Try another answer", beside Copy. */
  controls?: ReactNode;
}

const linkCardClass =
  "flex min-h-tap items-center gap-3 rounded-xl border border-paper-200 bg-paper px-3 py-2 text-left text-sm transition hover:border-brand-200 hover:bg-tint-brand";

export function AnswerExtras({ metadata, content, latest, feedback, onRate, onNavigate, controls }: Props) {
  const { references, pages, actions, period, amountCheck, table, basis, trace } = metadata;
  const toast = useToast();
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const traceId = useId();
  const recordCount = `${references.length} ${references.length === 1 ? "record" : "records"}`;

  async function copyAnswer() {
    try {
      await navigator.clipboard.writeText(content);
      toast("Answer copied");
    } catch {
      toast("Couldn't copy the answer. Select the text and copy it instead.");
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {table ? <AnswerTableView table={table} /> : null}
      {basis ? <p className="text-xs text-ink-500">{basisSentence(basis)}</p> : null}

      {/*
        Where the answer came from, collapsed to one line. The records are the
        ones the server put in this message's context, so opening the list is
        how an owner checks the answer against their own books.
      */}
      {references.length > 0 ? (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setSourcesOpen((open) => !open)}
            aria-expanded={sourcesOpen}
            className="tap flex items-center gap-1.5 self-start rounded-lg text-xs font-semibold text-ink-600 transition hover:text-ink-900"
          >
            Based on {recordCount}
            {period ? ` · ${period}` : null}
            <IconChevronDown className={`h-4 w-4 transition-transform ${sourcesOpen ? "rotate-180" : ""}`} />
          </button>
          {sourcesOpen ? (
            <div className="flex animate-pop-down flex-col gap-2">
              {references.map((reference) => (
                <Link
                  key={`${reference.recordType}-${reference.id}`}
                  to={recordHref(reference)}
                  onClick={onNavigate}
                  className={linkCardClass}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink-900">{reference.label}</span>
                    <span className="text-xs text-ink-500">
                      <Money value={reference.amount} decimals /> · {reference.date}
                    </span>
                  </span>
                  <IconArrowRight className="h-4 w-4 shrink-0 text-tone-brand" />
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      ) : period && !basis ? (
        <p className="text-xs text-ink-500">Based on your records for {period}.</p>
      ) : null}

      {amountCheck === "trimmed" ? (
        <p className="text-xs text-ink-500">
          Part of this answer was removed because it used a figure FinSight couldn't find in your records.
        </p>
      ) : null}

      {/*
        "How Fin got this": the steps the server ran for this answer (period
        and where it came from, database lookups, what-ifs, the figure check).
        Built server-side from what happened, so it can be trusted the way the
        record links can.
      */}
      {trace && trace.length > 0 ? (
        <div className="flex flex-col gap-1">
          <button
            type="button"
            onClick={() => setTraceOpen((open) => !open)}
            aria-expanded={traceOpen}
            aria-controls={traceId}
            className="tap flex items-center gap-1.5 self-start rounded-lg text-xs font-semibold text-ink-600 transition hover:text-ink-900"
          >
            How Fin got this
            <IconChevronDown className={`h-4 w-4 transition-transform ${traceOpen ? "rotate-180" : ""}`} />
          </button>
          {traceOpen ? (
            <ol id={traceId} className="animate-pop-down list-decimal space-y-1 pl-5 text-xs text-ink-600">
              {trace.map((step) => <li key={step}>{step}</li>)}
            </ol>
          ) : null}
        </div>
      ) : null}

      {pages.map((page) => (
        <Link key={page.key} to={CHAT_PAGE_ROUTES[page.key]} onClick={onNavigate} className={linkCardClass}>
          <span className="flex-1 font-medium text-ink-900">Open {page.label}</span>
          <IconArrowRight className="h-4 w-4 shrink-0 text-tone-brand" />
        </Link>
      ))}

      {latest && actions.length > 0 ? <ActionRow actions={actions} onNavigate={onNavigate} /> : null}

      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => void copyAnswer()}
          className="tap flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-ink-600 transition hover:bg-paper-100 hover:text-ink-800"
        >
          <Copy aria-hidden size={14} />
          Copy answer
        </button>
        {controls}
        <span className="flex-1" />
        <RateButton label="Helpful" active={feedback === "up"} onClick={() => onRate(feedback === "up" ? null : "up")}>
          <ThumbsUp aria-hidden size={16} fill={feedback === "up" ? "currentColor" : "none"} />
        </RateButton>
        <RateButton label="Not helpful" active={feedback === "down"} onClick={() => onRate(feedback === "down" ? null : "down")}>
          <ThumbsDown aria-hidden size={16} fill={feedback === "down" ? "currentColor" : "none"} />
        </RateButton>
      </div>
    </div>
  );
}


/**
 * The ranked list the server computed, drawn as rows with a bar each so the
 * order reads at a glance. Figures are the server's, never the reply's text.
 */
function AnswerTableView({ table }: { table: ChatAnswerTable }) {
  const largest = Math.max(...table.rows.map((row) => row.amount), 0);
  const captionId = useId();
  return (
    <figure aria-labelledby={captionId} className="rounded-xl border border-paper-200 bg-paper p-3">
      <figcaption id={captionId} className="mb-2 text-xs font-semibold text-ink-700">{table.title}</figcaption>
      <ol className="flex flex-col gap-1.5">
        {table.rows.map((row) => (
          <li key={row.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm">
            <span className="truncate text-ink-800">
              {row.label}
              {row.note ? <span className="ml-1.5 text-xs text-ink-500">({row.note})</span> : null}
            </span>
            <span className="text-right text-ink-900">
              <Money value={row.amount} decimals />
            </span>
            <span aria-hidden className="col-span-2 h-1.5 overflow-hidden rounded-full bg-paper-100">
              <span
                className="block h-full rounded-full bg-brand-500"
                style={{ width: `${largest > 0 ? Math.max(2, (row.amount / largest) * 100) : 0}%` }}
              />
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-2 flex justify-between border-t border-paper-200 pt-2 text-xs font-semibold text-ink-700">
        <span>Total</span>
        <Money value={table.total} decimals />
      </p>
    </figure>
  );
}

function RateButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`tap flex h-8 w-8 items-center justify-center rounded-md transition active:scale-90 ${
        active ? "text-tone-brand" : "text-ink-500 hover:text-ink-800"
      }`}
    >
      {children}
    </button>
  );
}

function ActionRow({ actions, onNavigate }: { actions: ChatAction[]; onNavigate: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { selected } = useBusinessProfiles();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: ChatAction) {
    if (action.kind === "open-spending-impact") {
      onNavigate();
      navigate(CHAT_PAGE_ROUTES["spending-impact"], { state: { plannedAmount: action.amount } });
      return;
    }
    if (action.kind === "prefill-record") {
      // Opens the normal form filled in; nothing is saved until the owner saves it there.
      onNavigate();
      const duplicateFrom =
        action.recordType === "sales"
          ? { description: action.description, amount: action.amount }
          : { description: action.description, vendor: "", amount: action.amount };
      navigate(CHAT_PAGE_ROUTES[action.recordType === "sales" ? "add-sales" : "add-expense"], { state: { duplicateFrom } });
      return;
    }
    if (action.kind === "open-records") {
      onNavigate();
      navigate(recordsFilterHref(action));
      return;
    }
    if (action.kind === "watch-recurring-pattern" && !selected) return;
    setBusy(action.label);
    setError(null);
    try {
      if (action.kind === "watch-recurring-pattern") {
        await watchRecurringPattern(selected!.id, action.patternId);
        setDone(`${action.label}. It is now on your Payment calendar.`);
      } else if (action.kind === "review-finding") {
        await api.patch(`/insights/findings/${action.findingId}/review`, {
          status: action.status,
          feedback: action.feedback,
        });
        setDone(`${action.label}. This flag has left your review queue.`);
      } else {
        return;
      }
      toast(`Noted — ${action.label.charAt(0).toLowerCase()}${action.label.slice(1)}`);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (done) {
    return <p className="text-xs text-tone-brand">Saved: {done}</p>;
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        {actions.map((action) => (
          <Button
            key={action.label}
            size="sm"
            variant="secondary"
            disabled={busy !== null}
            onClick={() => void run(action)}
          >
            {busy === action.label ? "Saving…" : action.label}
          </Button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-xs text-tone-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
