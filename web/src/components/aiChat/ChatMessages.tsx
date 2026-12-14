import { useEffect, useRef, useState } from "react";
import { formatMoney } from "../Money";
import { ChatMarkdown, RevealingAnswer } from "./ChatMarkdown";
import { Button } from "../Button";
import { InlineLoading } from "../InlineLoading";
import { SkeletonLine } from "../Skeleton";
import { AnswerExtras } from "./AnswerExtras";
import { FinAvatar } from "./FinAvatar";
import { ThinkingBubble } from "./ThinkingBubble";
import { AnswerVersionControls, VERSION_CAP } from "./AnswerVersions";
import { IconArrowUp, IconChevronDown, IconEdit } from "../icons";
import type { ChatMessage, InteractionModule } from "../../lib/types";

/**
 * The scrolling half of the chat: welcome state, the thread, and the banners.
 * Suggested follow-ups are not here; they live in one row above the composer
 * (see AskFinSightDrawer), so they sit where the next question is typed.
 */

interface ModuleCopy {
  title: string;
  greeting: string;
  starters: string[];
}

/**
 * The per-module copy.
 *
 * It is product writing, not scaffolding: each starter set was written
 * against what that screen's server-side context actually contains. It keys
 * off the ORIGIN module, where the question started, and governs the welcome
 * state and the fallback suggestions.
 */
export const MODULE_COPY: Record<InteractionModule, ModuleCopy> = {
  Dashboard: {
    title: "Ask FinSight about your dashboard",
    greeting:
      "I can explain what's on your dashboard right now — your expenses, sales, alerts, and recovery pace. What would you like to know?",
    starters: ["Summarise this month for me", "What needs my attention?", "How can I reduce my expenses?"],
  },
  "Expense Insights": {
    title: "Ask FinSight about your expenses",
    starters: ["Why did my expenses increase?", "Which category is highest?", "How can I reduce my expenses?"],
    greeting: "I can help you understand your expense behaviour. What would you like to know?",
  },
  "Spending Impact": {
    title: "Ask FinSight about spending",
    starters: ["What if I spend ₱11,000.00 on a fridge?", "How much of my funds would that use?", "Is this a large expense for me?"],
    greeting:
      'Describe a planned expense in your own words and I\'ll run the real numbers. For example: "What if I spend ₱11,000.00 on a fridge?"',
  },
  /*
    The review queue's "Explain this flag" entry point. The starters are
    questions about FinSight's own reasoning rather than about the money —
    this is opened from a card the owner is already looking at, and what
    they want is why it is there. The server's context for this module is the
    open findings and flagged counts, so every answer is phrasing evidence
    that already exists rather than judging a record.
  */
  "Records Review": {
    title: "Ask FinSight about this flag",
    starters: [
      "Why was this flagged?",
      "What does FinSight compare against?",
      "How do I stop this being flagged again?",
    ],
    greeting:
      "I can explain why something is in your review queue and what FinSight compared it against. What would you like to know?",
  },
  "Budget Target": {
    title: "Ask FinSight about your budget",
    starters: ["Am I within my budget?", "Which category should I cut first?", "What should my budget be next month?"],
    greeting:
      "I can compare this month's spending with your budget, category by category, and point out where to cut. What would you like to check?",
  },
};

/** How far above the newest message the owner must be before "Jump to latest" shows. */
const AWAY_FROM_LATEST_PX = 240;

interface Props {
  /** Governs the welcome copy only — the origin module, not a binding. */
  originModule: InteractionModule;
  /** The welcome cards; defaults to the module's fixed set. Null = still picking, so placeholders show. */
  starters?: string[] | null;
  messages: ChatMessage[];
  /** A conversation's messages are in flight. */
  loading: boolean;
  /** An answer is in flight. */
  sending: boolean;
  /** Both providers failed on the last send. */
  unavailable: boolean;
  /** The amount the server parsed out of the last question, if any. */
  detectedAmount: number | null;
  error: string | null;
  /** A welcome card was pressed. The drawer sends it straight away. */
  onStarter: (question: string) => void;
  /** The newest question was edited in place and sent again. */
  onEdit?: (question: string) => void;
  onRate?: (messageId: number, feedback: "up" | "down" | null) => void;
  /** A link under a reply is leaving for another page. */
  onNavigate?: () => void;
  nextCursor?: string | null;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  onReload?: () => void;
  /** The answer being rewritten in place. */
  regeneratingId?: number | null;
  /** Another question is waiting on recovery, so no new answer may start. */
  regenerateBlocked?: boolean;
  onRegenerate?: (messageId: number) => void;
  onSwitchVersion?: (versionId: number) => void;
  /** An inline problem with the latest answer's regenerate or switch. */
  answerNotice?: { text: string; canCheck: boolean } | null;
  onCheckRegenerate?: () => void;
  /** The answer that just arrived; only it reveals word by word. */
  freshAnswerId?: number | null;
  onRevealDone?: () => void;
}

export function ChatMessages({
  originModule,
  starters,
  messages,
  loading,
  sending,
  unavailable,
  detectedAmount,
  error,
  onStarter,
  onEdit,
  onRate = () => undefined,
  onNavigate = () => undefined,
  nextCursor,
  loadingOlder = false,
  onLoadOlder,
  onReload,
  regeneratingId = null,
  regenerateBlocked = false,
  onRegenerate,
  onSwitchVersion,
  answerNotice = null,
  onCheckRegenerate,
  freshAnswerId = null,
  onRevealDone = () => undefined,
}: Props) {
  const copy = MODULE_COPY[originModule];
  const bodyRef = useRef<HTMLDivElement>(null);
  const olderScrollRef = useRef<{ height: number; top: number } | null>(null);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);

  /*
   * Only the reply that arrived while the drawer was watching reveals (the
   * context's `freshAnswerId`); a reopened conversation is history, not news.
   * `settledId` lets that reply's extras fade in once its text is done, and
   * `swapId` crossfades a version the owner switched to.
   */
  const [settledId, setSettledId] = useState<number | null>(null);
  const [swapId, setSwapId] = useState<number | null>(null);
  const [announced, setAnnounced] = useState("");
  useEffect(() => {
    const fresh = freshAnswerId === null ? undefined : messages.find((m) => m.id === freshAnswerId);
    // The whole answer, once, for screen readers; the visible text is still revealing.
    if (fresh) setAnnounced(`Fin answered: ${fresh.content}`);
  }, [freshAnswerId, messages]);

  useEffect(() => {
    const node = bodyRef.current;
    if (!node) return;
    const previous = olderScrollRef.current;
    if (previous) {
      node.scrollTo({ top: node.scrollHeight - previous.height + previous.top });
      olderScrollRef.current = null;
    } else node.scrollTo({ top: node.scrollHeight });
  }, [messages, sending, regeneratingId]);
  useEffect(() => { if (!loadingOlder) olderScrollRef.current = null; }, [loadingOlder]);

  const welcome = messages.length === 0 && !loading;
  const lastUserId = messages.findLast((m) => m.role === "user")?.id;

  return (
    <>
      <div
        ref={bodyRef}
        onScroll={(e) => {
          const node = e.currentTarget;
          setAwayFromLatest(node.scrollHeight - node.scrollTop - node.clientHeight > AWAY_FROM_LATEST_PX);
        }}
        className="scroll-slim min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
          {nextCursor && onLoadOlder ? <Button type="button" variant="secondary" disabled={loadingOlder || loading} onClick={() => {
            const node = bodyRef.current;
            if (node) olderScrollRef.current = { height: node.scrollHeight, top: node.scrollTop };
            onLoadOlder();
          }}>{loadingOlder ? "Loading older messages…" : "Older messages"}</Button> : null}

          {/* Fin at full size once, for the "ready to listen" moment; every reply after carries the small badge. */}
          {welcome ? (
            <div className="flex flex-col">
              <div className="surface-ai-glow flex flex-col items-center rounded-3xl px-2 pb-2 pt-6 text-center">
                <FinAvatar size="lg" />
                <h3 className="mt-5 font-display text-2xl font-bold tracking-tight text-ink-900">Make sense of your numbers.</h3>
                <p className="mt-2 max-w-sm text-sm leading-relaxed text-ink-600">{copy.greeting}</p>
              </div>

              <p className="mb-2 mt-6 px-1 text-xs font-semibold text-ink-500">Tap a question and Fin answers it</p>
              <div className="flex flex-col gap-2" aria-busy={starters === null}>
                {/* Not buttons: nothing can be tapped until the list is settled for this opening. */}
                {starters === null ? [0, 1, 2].map((i) => (
                  <div key={i} aria-hidden className="skeleton min-h-tap rounded-2xl bg-ink-100" />
                )) : null}
                {(starters === null ? [] : starters ?? copy.starters).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => onStarter(s)}
                    className="group flex min-h-tap items-center gap-3 rounded-xl border border-paper-200 bg-paper px-4 py-3 text-left text-sm font-medium text-ink-900 transition hover:border-ink-400 hover:bg-paper-50"
                  >
                    <span className="flex-1">{s}</span>
                    {/* An up arrow, the composer's own send mark: pressing this asks it. */}
                    <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center text-ink-500 transition-colors group-hover:text-ink-900">
                      <IconArrowUp className="h-4 w-4" />
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {loading && messages.length === 0 ? (
            <div role="status" className="space-y-3">
              <span className="sr-only">Loading this conversation…</span>
              <div aria-hidden className="ml-auto w-2/3 space-y-2 rounded-2xl border border-paper-200 bg-paper-100 p-3">
                <SkeletonLine className="w-full" />
                <SkeletonLine className="w-1/2" />
              </div>
              <div aria-hidden className="w-4/5 space-y-2 rounded-2xl border border-paper-200 bg-paper p-3">
                <SkeletonLine className="w-full" />
                <SkeletonLine className="w-3/4" />
                <SkeletonLine className="w-2/3" />
              </div>
            </div>
          ) : loading ? <InlineLoading>Loading this conversation…</InlineLoading> : null}

          {messages.map((m, index) => {
            if (m.role === "user") {
              const editable = onEdit && m.id === lastUserId && !sending;
              if (editable && editing?.id === m.id) {
                const draft = editing.text.trim();
                const submitEdit = () => {
                  if (!draft) return;
                  setEditing(null);
                  onEdit(draft);
                };
                return (
                  <form
                    key={m.id}
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitEdit();
                    }}
                    className="ml-auto flex w-full max-w-[85%] flex-col gap-2 rounded-2xl border border-paper-200 bg-paper p-3 shadow-sm"
                  >
                    <textarea
                      autoFocus
                      aria-label="Edit your question"
                      rows={3}
                      value={editing.text}
                      onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                      onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setEditing(null);
                        else if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          submitEdit();
                        }
                      }}
                      className="w-full resize-none bg-transparent px-1 text-[15px] leading-6 text-ink-900 outline-none focus-visible:ring-0"
                    />
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                      <Button type="submit" size="sm" disabled={!draft} aria-label="Send edited question">
                        Send
                      </Button>
                    </div>
                  </form>
                );
              }
              return (
                <div key={m.id} className="flex items-center justify-end gap-1">
                  {editable ? (
                    <button
                      type="button"
                      onClick={() => setEditing({ id: m.id, text: m.content })}
                      aria-label="Edit this question"
                      className="tap flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-500 transition hover:bg-paper-100 hover:text-ink-800"
                    >
                      <IconEdit className="h-4 w-4" />
                    </button>
                  ) : null}
                  <p className="max-w-[85%] whitespace-pre-wrap rounded-[22px] rounded-br-md bg-brand-800 px-4 py-3 text-[15px] leading-6 text-white shadow-md">
                    {m.content}
                  </p>
                </div>
              );
            }
            // The newest reply, while nothing newer is being written, is the
            // one whose actions are still current.
            const latest = index === messages.length - 1 && !sending;
            const rewriting = m.id === regeneratingId;
            const revealing = m.id === freshAnswerId && !rewriting;
            const current = latest && regeneratingId === null;
            const versionCount = m.versions && m.versions.length > 1 ? m.versions.length : 1;
            const controls = current && onRegenerate && onSwitchVersion ? (
              <AnswerVersionControls
                message={m}
                canRegenerate={!regenerateBlocked}
                onRegenerate={() => onRegenerate(m.id)}
                onSwitch={(versionId) => {
                  setSwapId(versionId);
                  onSwitchVersion(versionId);
                }}
              />
            ) : null;
            return (
              // Keyed by the question it answers, so a new version replaces the answer in place.
              <div key={`answer-${m.replyToId ?? m.id}`} className="flex items-start gap-3">
                <FinAvatar thinking={rewriting} />
                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  <p className="text-sm font-semibold leading-8 text-ink-900">Fin</p>
                  {rewriting ? (
                    <div className="-mt-2 flex"><ThinkingBubble /></div>
                  ) : (
                    <div key={m.id} className={`-mt-2 text-[15px] leading-7 text-ink-700 ${m.id === swapId ? "motion-safe:animate-fade-in" : ""}`}>
                      {revealing ? (
                        <RevealingAnswer text={m.content} onDone={() => { setSettledId(m.id); onRevealDone(); }} />
                      ) : (
                        <ChatMarkdown text={m.content} />
                      )}
                    </div>
                  )}
                  {rewriting || revealing ? null : (
                    <div className={`flex flex-col gap-2 ${m.id === settledId ? "motion-safe:animate-fade-up" : ""}`}>
                      {/* Shown because the figure drives a real calculation: a misread "11,000" should be visible before the owner trusts the answer. */}
                      {latest && detectedAmount !== null ? (
                        <p className="text-xs text-ink-500">
                          FinSight read <span className="figure text-ink-700">{formatMoney(detectedAmount)}</span> from your question and used it in this calculation.
                        </p>
                      ) : null}
                      {m.metadata ? (
                        <AnswerExtras
                          metadata={m.metadata}
                          content={m.content}
                          latest={latest}
                          feedback={m.feedback ?? null}
                          onRate={(value) => onRate(m.id, value)}
                          onNavigate={onNavigate}
                          controls={controls}
                        />
                      ) : controls ? (
                        <div className="flex items-center gap-1">{controls}</div>
                      ) : null}
                      {current && versionCount >= VERSION_CAP ? (
                        <p className="text-xs text-ink-500">Up to {VERSION_CAP} answers per question</p>
                      ) : null}
                    </div>
                  )}
                  {latest && answerNotice ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <p role="alert" className="text-xs text-tone-danger">{answerNotice.text}</p>
                      {answerNotice.canCheck && onCheckRegenerate && !rewriting ? (
                        <button type="button" onClick={onCheckRegenerate} className="tap rounded-lg px-2 text-xs font-semibold text-tone-brand hover:bg-tint-brand">
                          Check again
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}

          {sending ? (
            <div aria-hidden className="flex animate-fade-up items-center gap-3">
              <FinAvatar thinking />
              <ThinkingBubble />
            </div>
          ) : null}
          <p role="status" aria-live="polite" className="sr-only">
            {sending ? "FinSight is preparing an answer." : regeneratingId !== null ? "Fin is writing another answer." : announced}
          </p>

          {/*
            Both providers failed. The backend still returns a placeholder answer
            with a 2xx, so this says so out loud rather than letting it read like
            a real, considered response.
          */}
          {unavailable ? (
            <p className="rounded-xl bg-tint-danger p-3 text-xs text-tone-danger">
              FinSight's AI assistant is unreachable right now, so the message above is a placeholder rather than a real
              answer. Your numbers on the rest of the app are unaffected — they're calculated by FinSight, not by AI.
            </p>
          ) : null}

          {error ? (
            <div className="rounded-xl bg-tint-danger p-3">
              <p role="alert" className="text-xs text-tone-danger">{error}</p>
              {onReload ? <Button type="button" variant="secondary" size="sm" className="mt-2" disabled={loading || loadingOlder} onClick={onReload}>Reload conversation</Button> : null}
            </div>
          ) : null}
        </div>
      </div>

      {awayFromLatest ? (
        <button
          type="button"
          onClick={() => bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: "smooth" })}
          className="tap absolute bottom-3 left-1/2 flex -translate-x-1/2 animate-fade-up items-center gap-1.5 rounded-full border border-paper-200 bg-paper px-4 text-xs font-semibold text-ink-700 shadow-md transition hover:text-ink-900"
        >
          <IconChevronDown className="h-4 w-4" />
          Jump to latest
        </button>
      ) : null}
    </>
  );
}
