import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { List } from "lucide-react";
import { useAiChat } from "../context/AiChatContext";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { api } from "../lib/api";
import { periodKey, periodLabel, periodParams } from "../lib/reportingPeriod";
import { queryServerState } from "../lib/serverStateCache";
import { useFocusTrap } from "../lib/hooks";
import { FIELD_LIMITS } from "../lib/fieldLimits";
import { IconArrowUp, IconPlus } from "./icons";
import { ChatHistoryOverlay } from "./aiChat/ChatHistoryOverlay";
import { ChatMessages, MODULE_COPY } from "./aiChat/ChatMessages";
import { FinAvatar } from "./aiChat/FinAvatar";
import type { InteractionModule } from "../lib/types";

/** Screens whose chat figures follow the page's period selector; mirrors PAGE_PERIOD_MODULES in the backend's aiContext. */
const PAGE_PERIOD_MODULES = new Set<InteractionModule>(["Dashboard", "Expense Insights"]);

/** How long the welcome cards wait for data-picked starters before settling on the fixed set. */
const STARTER_DEADLINE_MS = 800;

/** Roughly seven lines of the composer's 20px line height, plus its padding. */
const COMPOSER_MAX_PX = 164;

/**
 * Ask FinSight, as a narrow right-side drawer over whatever page you are on.
 *
 * It holds NO conversation state. Everything it draws — the thread, the
 * history list, the composer's contents — comes from AiChatContext, which sits
 * in the authenticated layout and outlives both this component's open flag and
 * every route change under it. That is the whole point: the first version of
 * this drawer refetched on open and dropped its thread on close, and pressing
 * Escape cost an owner their line of enquiry.
 *
 * Rendered via a portal straight into <body>, NOT in place in the page's own
 * JSX tree. Every page renders inside <main>, and <main> carries
 * `animate-fade-up` (tailwind.config.js) — a `transform`-based entrance
 * animation with `fill-mode: both`, which never gets removed. An element that
 * is the target of a transform animation establishes a new containing block for
 * its `position: fixed` descendants for as long as that animation is in effect
 * — including the held end state under `both`/`forwards` fill mode, regardless
 * of the actual resolved transform value. Left in place, this "fixed, full
 * viewport height" panel gets trapped inside <main>'s own box instead of the
 * real viewport: it stops covering the topbar (a sibling of <main>, sitting
 * above it) and stretches to <main>'s content length instead of 100vh — which
 * is exactly the "long and awkward" panel this was built to fix. Portalling to
 * <body> sidesteps the whole category of bug: nothing this renders inside can
 * ever again depend on what CSS an ancestor happens to apply.
 *
 * Mounted once, by AuthenticatedLayout, beside AppShell rather than by each
 * page — four instances would be four open flags, and the pages that trigger it
 * would each need to remember to render it.
 */
export function AskFinSightDrawer() {
  const chat = useAiChat();
  const {
    open,
    closeChat,
    seedModule,
    active,
    conversations,
    listLoading,
    listError,
    listNextCursor,
    listLoadingMore,
    reloadConversations,
    loadOlderConversations,
    activeId,
    messages,
    messagesLoading,
    messagesLoadingOlder,
    messagesNextCursor,
    reloadMessages,
    loadOlderMessages,
    input,
    setInput,
    sending,
    error,
    unavailable,
    detectedAmount,
    pendingQuestion,
    recoveryMessage,
    checkingSend,
    canRetrySend,
    checkSendStatus,
    retrySend,
    newChat,
    selectConversation,
    send,
    rename,
    remove,
    rate,
    regeneratingId,
    answerNotice,
    regenerate,
    checkRegenerate,
    switchVersion,
    freshAnswerId,
    finishReveal,
  } = chat;
  /** An answer is being written, either a new one or another version of the latest. */
  const busy = sending || regeneratingId !== null;

  /**
   * Purely a view flag, and deliberately the ONLY state this component owns.
   * It reaches nothing that fetches, so putting history up and taking it down
   * again cannot start, clear or reload a conversation.
   */
  const [historyOpen, setHistoryOpen] = useState(false);

  const inputRef = useRef<HTMLTextAreaElement>(null);

  /**
   * The composer grows with the question. A single-line box scrolled the start
   * of a long question out of sight, so an owner writing three sentences could
   * not re-read what they had typed before sending it.
   *
   * Height is measured from the content on every change, which keeps a pasted
   * question and a typed one the same size. Past COMPOSER_MAX_PX the textarea
   * scrolls instead of growing, so the composer can never push the
   * conversation off the screen.
   */
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_PX)}px`;
  }, [input, open]);

  // A conversation's own origin governs its welcome copy; a blank panel uses
  // whatever screen the owner opened it from.
  const starterModule = active?.originModule ?? seedModule;
  const copy = MODULE_COPY[starterModule];

  /*
   * Starters picked from the owner's own data for this screen and its period.
   *
   * ONE LIST PER OPENING. Placeholders show until the request settles or
   * STARTER_DEADLINE_MS passes, whichever is first; then the list is fixed
   * until the drawer closes, so a question never changes under a tap. Late
   * or failed requests leave the fixed set. The read is cached per session
   * and cleared by record writes (lib/api's mutation invalidation).
   */
  const { selected } = useBusinessProfiles();
  const businessProfileId = selected?.id ?? null;
  const { seedContext } = chat;
  const starterPeriod = active ? null : seedContext.period;
  const starterFindingId = active ? null : seedContext.findingId;
  const starterKey = `${businessProfileId}:${starterModule}:${starterPeriod ? periodKey(starterPeriod) : ""}:${starterFindingId ?? ""}`;
  const [settledStarters, setSettledStarters] = useState<{ key: string; starters: string[] | null } | null>(null);
  useEffect(() => {
    if (!open || businessProfileId === null) {
      setSettledStarters(null);
      return;
    }
    const key = starterKey;
    const controller = new AbortController();
    let settled = false;
    const settle = (starters: string[] | null) => {
      if (settled) return;
      settled = true;
      setSettledStarters({ key, starters });
    };
    const deadline = window.setTimeout(() => settle(null), STARTER_DEADLINE_MS);
    const params = {
      businessProfileId,
      module: starterModule,
      ...(starterPeriod ? periodParams(starterPeriod) : {}),
      ...(starterFindingId ? { findingId: starterFindingId } : {}),
    };
    queryServerState(
      { resource: "/ai/starters", businessProfileId, params, tags: ["financial"] },
      async (signal) => (await api.get<{ starters?: { text?: unknown }[] }>("/ai/starters", { params, signal })).data,
      { signal: controller.signal },
    )
      .then((data) => {
        const texts = Array.isArray(data?.starters)
          ? data.starters.map((s) => s?.text).filter((t): t is string => typeof t === "string" && t.length > 0)
          : [];
        settle(texts.length > 0 ? texts : null);
      })
      .catch(() => settle(null));
    return () => {
      // Settled first, so the abort's rejection cannot publish a list for an opening that has ended.
      settled = true;
      window.clearTimeout(deadline);
      controller.abort();
    };
  }, [open, starterKey, businessProfileId, starterModule, starterPeriod, starterFindingId]);
  const startersReady = settledStarters?.key === starterKey;

  // Said before sending, not discovered in the answer: which window a typed question will cover.
  const pagePeriodNote = starterPeriod && PAGE_PERIOD_MODULES.has(starterModule)
    ? `Questions cover ${starterPeriod.kind === "week" ? "this week" : starterPeriod.kind === "all" ? "all time" : periodLabel(starterPeriod)} unless you name another period.`
    : null;
  const starters = startersReady && settledStarters.starters ? settledStarters.starters : copy.starters;

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // History is a mode, not a preference: a drawer reopened later should show
  // the conversation, not the list it was last browsing.
  useEffect(() => {
    if (!open) setHistoryOpen(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // Escape peels one layer at a time. Closing the whole drawer from inside
      // the history list would be one keypress too many — the owner asked to
      // leave the list, not the conversation.
      if (historyOpen) setHistoryOpen(false);
      else closeChat();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, historyOpen, closeChat]);

  const trapRef = useFocusTrap<HTMLElement>(open);

  function chooseConversation(id: number) {
    selectConversation(id);
    // The list has done its job; the width goes back to the messages.
    setHistoryOpen(false);
  }

  function startNewChat() {
    newChat();
    setHistoryOpen(false);
    inputRef.current?.focus();
  }

  /*
   * One row of suggested questions above the composer once a thread exists:
   * the newest reply's follow-ups, or this screen's starters when that reply
   * offered none. Tapping one asks it, the same as a welcome card.
   */
  const latestReply = messages.at(-1)?.role === "assistant" ? messages.at(-1) : undefined;
  const followUps = latestReply?.metadata?.followUps ?? [];
  const suggestions = followUps.length > 0 ? followUps : startersReady ? starters : [];
  // Held back while an answer reveals, so follow-ups arrive with the rest of its extras.
  const showSuggestions = suggestions.length > 0 && messages.length > 0 && !busy && freshAnswerId === null && pendingQuestion === null && !historyOpen;

  return createPortal(
    <>
      <div
        aria-hidden
        onClick={closeChat}
        className={`fixed inset-0 z-40 bg-ink-900/40 transition-opacity ${
          open ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      {/*
        The drawer stays mounted and slides out of view rather than unmounting,
        so the transition has something to animate. Two consequences had to be
        handled explicitly:

        `inert` when closed — otherwise every control in here (the question box,
        the send button, the suggestion chips) stayed in the tab order while
        parked off-screen, so Tab from the page walked into a panel nobody could
        see.

        A focus trap when open — it declares aria-modal="true", and a modal that
        lets Tab wander out into the page behind it is lying about being one.
      */}
      <aside
        ref={trapRef}
        inert={!open}
        role="dialog"
        aria-modal="true"
        aria-label="Ask FinSight"
        className={`fixed inset-0 z-50 flex flex-col bg-paper-50 transition-transform duration-[360ms] ease-out sm:inset-y-0 sm:left-auto sm:right-0 sm:w-full sm:max-w-md ${
          // Shadow only when open: a closed panel's shadow bled a strip onto the page's right edge.
          open ? "translate-x-0 shadow-lg" : "translate-x-full"
        }`}
      >
        {/*
          A light header led by Fin's face, so the panel reads as a person to
          ask rather than a dark slab of chrome over the page.
        */}
        <header className="border-b border-paper-200 bg-paper">
          <div className="flex items-center gap-3 py-3 pl-4 pr-2">
            <FinAvatar size="md" />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-sm font-semibold text-ink-900">{active ? active.title : copy.title}</h2>
              <p className="truncate text-xs text-ink-500">Fin · {selected?.name || "Your active business"}</p>
            </div>
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              aria-label="Chat history"
              aria-expanded={historyOpen}
              className={`tap h-11 w-11 shrink-0 rounded-xl transition ${historyOpen ? "bg-tint-brand text-tone-brand" : "text-ink-600 hover:bg-paper-100 hover:text-ink-900"}`}
            >
              <List aria-hidden size={18} className="mx-auto" />
            </button>
            <button
              type="button"
              onClick={startNewChat}
              aria-label="New chat"
              className="tap h-11 w-11 shrink-0 rounded-xl text-ink-600 transition hover:bg-paper-100 hover:text-ink-900"
            >
              <IconPlus className="mx-auto h-[18px] w-[18px]" />
            </button>
            <button
              type="button"
              onClick={closeChat}
              aria-label="Close Ask FinSight"
              className="tap h-11 w-11 shrink-0 rounded-xl text-xl leading-none text-ink-600 transition hover:bg-paper-100 hover:text-ink-900"
            >
              ×
            </button>
          </div>
        </header>
        {pendingQuestion || recoveryMessage ? (
          <div className="border-b border-paper-200 bg-paper-50 px-4 py-3">
            <p role="status" className="text-xs text-ink-700">{recoveryMessage ?? "Waiting for this answer to be confirmed."}</p>
            {pendingQuestion ? <p className="mt-1 line-clamp-3 break-words text-xs text-ink-500">{pendingQuestion}</p> : null}
            {pendingQuestion && !sending ? <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" disabled={checkingSend} onClick={checkSendStatus} className="tap rounded-lg border border-paper-200 px-3 text-xs font-semibold text-tone-brand hover:bg-tint-brand">{checkingSend ? "Checking answer…" : "Check answer status"}</button>
              {canRetrySend ? <button type="button" disabled={checkingSend} onClick={retrySend} className="tap rounded-lg border border-paper-200 px-3 text-xs font-semibold text-tone-brand hover:bg-tint-brand">Retry this question</button> : null}
            </div> : null}
          </div>
        ) : null}

        {/* The positioning context for the history overlay: it covers the
            messages and nothing else, so the composer stays put and the panel
            never appears to have swapped into a different screen. */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <ChatMessages
            originModule={starterModule}
            starters={startersReady ? starters : null}
            messages={messages}
            loading={messagesLoading}
            sending={sending}
            unavailable={unavailable}
            detectedAmount={detectedAmount}
            error={error}
            onStarter={send}
            onEdit={send}
            onRate={rate}
            onNavigate={closeChat}
            nextCursor={messagesNextCursor}
            loadingOlder={messagesLoadingOlder}
            onLoadOlder={loadOlderMessages}
            onReload={activeId !== null ? reloadMessages : undefined}
            regeneratingId={regeneratingId}
            regenerateBlocked={pendingQuestion !== null}
            onRegenerate={regenerate}
            onSwitchVersion={switchVersion}
            answerNotice={answerNotice}
            onCheckRegenerate={checkRegenerate}
            freshAnswerId={freshAnswerId}
            onRevealDone={finishReveal}
          />

          {historyOpen ? (
            <ChatHistoryOverlay
              conversations={conversations}
              activeId={activeId}
              loading={listLoading}
              error={listError}
              onSelect={chooseConversation}
              onRename={rename}
              onDelete={remove}
              onClose={() => setHistoryOpen(false)}
              nextCursor={listNextCursor}
              loadingMore={listLoadingMore}
              onReload={reloadConversations}
              onLoadMore={loadOlderConversations}
            />
          ) : null}
        </div>

        {/*
          One box, not a field beside a button. The composer is a single
          surface that the question and the way to send it both live inside, so
          the drawer ends in one shape rather than two competing round ones.
          The border belongs to the box and lights on `focus-within`, which is
          what keeps the focus ring honest now that the textarea itself has no
          edge of its own.
        */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
          className="flex flex-col gap-2.5 px-4 pb-3 pt-1"
        >
          {/*
            One row that scrolls sideways rather than wrapping, so suggestions
            never push the conversation up. Bled to the panel edges and faded
            on the right to show there is more. A plain mouse wheel only moves
            vertically, so it is turned into sideways movement here; that is
            what keeps the row reachable with the scrollbar hidden.
          */}
          {showSuggestions ? (
            <div
              aria-label="Suggested questions"
              onWheel={(e) => {
                if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
              }}
              className="scroll-none -mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 [mask-image:linear-gradient(90deg,#000_85%,transparent)]"
            >
              {suggestions.map((question) => (
                <button
                  key={question}
                  type="button"
                  onClick={() => send(question)}
                  className="min-h-tap shrink-0 animate-fade-up whitespace-nowrap rounded-[10px] border border-paper-200 bg-paper px-3 text-[13px] font-semibold text-ink-700 transition hover:border-brand-300 hover:bg-tint-brand"
                >
                  {question}
                </button>
              ))}
            </div>
          ) : null}
          {/*
            The focus indicator belongs to the BOX, not to the textarea inside
            it. index.css rings every :focus-visible element globally, which
            drew a hard rectangle around the textarea inside the rounded pill:
            two focus shapes, and the inner one the wrong shape entirely.
            `has-[:focus-visible]` moves the app's standard ring onto the pill,
            where it follows the rounded edge.

            What it gets instead is its own edge, drawn as border + a ring at
            offset 0 so the two sit flush and read as one 2px teal outline
            rather than a ring floating off a border. Browsers treat a text
            field as focus-visible even when it was CLICKED, so whatever is
            used here fires on click as well as on Tab: it has to be something
            that looks deliberate at every focus, not only at a keyboard one.
          */}
          <div className="flex items-end gap-2 rounded-2xl border border-control-edge bg-paper p-1.5 pl-4 shadow-sm transition-colors focus-within:border-focus focus-within:ring-1 focus-within:ring-focus focus-within:ring-offset-0">
            <label className="sr-only" htmlFor="ai-chat-question">
              Ask about your numbers
            </label>
            <textarea
              id="ai-chat-question"
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                // Enter sends, because that is what every chat does and the send
                // button is one tab away for anyone who wants it. Shift+Enter is
                // the escape hatch for a deliberate line break. `isComposing`
                // guards IME input, where Enter commits the candidate word and
                // must not also fire off a half-typed question.
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                send(input);
              }}
              placeholder="Ask about your numbers…"
              maxLength={FIELD_LIMITS.aiQuestion}
              aria-describedby={pagePeriodNote ? "ai-chat-question-hint ai-chat-period-note" : "ai-chat-question-hint"}
              className="scroll-none min-h-tap flex-1 resize-none overflow-y-auto border-0 bg-transparent px-0 py-3 text-sm leading-5 text-ink-900 outline-none placeholder:text-ink-400 focus:ring-0 focus-visible:ring-0 focus-visible:ring-offset-0"
            />
            <p id="ai-chat-question-hint" className="sr-only">
              Press Enter to send, Shift plus Enter for a new line.
            </p>
            {/*
              Off until there is something to send. An always-brand button in
              an empty composer promises an action that would do nothing, and
              `disabled` alone is invisible on a phone where there is no hover
              to discover it with. The colour IS the affordance here, so it
              carries a real contrast step rather than a dimmed brand fill:
              ink-200 on paper reads as "not yet", and the icon stays legible.

              Bottom-aligned rather than centred: at one line there is nothing
              to tell them apart, and at six the button belongs beside the last
              line being written, not floating halfway up the question.
            */}
            <button
              type="submit"
              disabled={busy || pendingQuestion !== null || !input.trim()}
              className="tap shrink-0 rounded-[10px] bg-control text-on-control transition-colors hover:bg-control-strong active:bg-control-strong disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-400 disabled:hover:bg-ink-200"
              aria-label="Send"
            >
              {/* Up, not right: the question travels up into the thread above it. */}
              <IconArrowUp className="h-5 w-5" />
            </button>
          </div>
          {pagePeriodNote ? <p id="ai-chat-period-note" className="text-center text-xs text-ink-600">{pagePeriodNote}</p> : null}
          <p className="text-center text-xs text-ink-500">Check important decisions against your records.</p>
        </form>
      </aside>
    </>,
    document.body,
  );
}
