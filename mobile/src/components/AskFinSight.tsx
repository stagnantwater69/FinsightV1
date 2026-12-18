import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  Animated,
  Dimensions,
  Easing,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/**
 * How much of the screen the sheet covers.
 *
 * Tall enough for a real conversation, short enough that the dimmed strip
 * above it still reads as "the screen you came from" — which is what makes a
 * sheet feel dismissible rather than like a new page.
 */
const SHEET_HEIGHT = Math.round(Dimensions.get("window").height * 0.88);
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, ErrorNote, RowIcon, T } from "./ui";
import { cardSurface, listCard } from "../theme/card";
import { TAP_FLOOR } from "./touchTarget";
import { ChatHistoryPanel } from "./ChatHistoryPanel";
import { TealPanel } from "./CoachKit";
import { useHero } from "../theme/hero";
import { AnswerBubble, MessageMenu, ThinkingDots } from "./ChatAnswer";
import { useMessageMenu } from "../lib/useMessageMenu";
import { copyText, messageTime } from "../lib/clipboard";
import { FinAvatar } from "./FinAvatar";
import { useAiChat } from "../context/AiChatContext";
import { api } from "../lib/api";
import { fetchServerState } from "../lib/serverStateCache";
import { periodKey, periodLabel, periodParams } from "../lib/reportingPeriod";
import { useReportingPeriod } from "../context/ReportingPeriodContext";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import * as haptics from "../lib/haptics";
import { SETTLE } from "../lib/motion";
import { useReducedMotion } from "../lib/useReducedMotion";
import { font, radius, space, typeScale } from "../theme/tokens";
import { shadowStyle } from "../theme/shadow";
import { useTheme } from "../context/ThemeContext";
import type { ChatMessage, InteractionModule } from "../lib/types";
import { FIELD_LIMITS } from "../lib/fieldLimits";

/**
 * Ask FinSight — a full-screen modal per module.
 *
 * The web app uses a side drawer, which is a desktop pattern that makes no
 * sense on a phone: a 420px panel over a 375px screen is just a worse
 * full-screen view. This presents as a modal sheet instead, which is the native
 * idiom and gets the keyboard handling right.
 *
 * WHAT THE SHEET NO LONGER OWNS. It used to hold the messages in its own
 * `useState` and refetch `/ai/history` on every open, so the thread was tied to
 * the sheet being on screen and to the screen it was opened from. Conversations
 * now live in context/AiChatContext (see lib/chatStore for the reasoning), and
 * this file is a view over them: opening and closing it, and moving between
 * screens, cannot start a new conversation or reset the current one.
 *
 * CHAT HISTORY IS A MODE OF THIS SHEET, not a screen and not a second modal —
 * see ChatHistoryPanel for why.
 *
 * Everything else is still identical to web: same endpoints, same lazy
 * creation, and no client-side context — the server rebuilds it from fresh data
 * on every message, which is what lets a follow-up see a record added seconds
 * ago.
 */

/** Screens whose chat figures follow the screen's period selector; mirrors PAGE_PERIOD_MODULES in the backend's aiContext. */
const PAGE_PERIOD_MODULES = new Set<InteractionModule>(["Dashboard", "Expense Insights"]);

/** How long the welcome cards wait for data-picked starters before settling on the fixed set. */
const STARTER_DEADLINE_MS = 800;

/** Local fallbacks for slow or unavailable starters. */
const STATIC_STARTERS: Record<InteractionModule, string[]> = {
  "Recovery Target": ["How did you calculate my recovery target?", "Which monthly bills count toward my recovery target?", "How close am I to breaking even?"],
  Dashboard: ["Summarise this month for me", "What needs my attention?", "How are my business funds calculated?"],
  "Expense Insights": ["Why did my expenses increase?", "Which category is highest?", "Which of my expenses look unusual?"],
  "Spending Impact": ["What if I spend ₱11,000.00 on a fridge?", "How much of my funds would that use?", "Is this a large expense for me?"],
  "Records Review": ["Why was this flagged?", "What does FinSight compare against?", "How do I stop this being flagged again?"],
  "Budget Target": ["Am I within my budget?", "How much is left for everyday expenses?", "What should my budget be next month?"],
};

const MODULE_ICON: Record<InteractionModule, keyof typeof Ionicons.glyphMap> = {
  "Recovery Target": "flag-outline",
  Dashboard: "analytics-outline",
  "Expense Insights": "grid-outline",
  "Spending Impact": "calculator-outline",
  "Records Review": "flag-outline",
  "Budget Target": "pie-chart-outline",
};

interface SendAttempt {
  question: string;
  businessId: number;
  conversationId: number | null;
  draft: string | null;
  generation: number;
}

export function AskFinSight({
  visible,
  onClose,
  module,
}: {
  visible: boolean;
  onClose: () => void;
  /**
   * The screen the sheet was opened from. It seeds the origin of the NEXT new
   * conversation and chooses the greeting copy — an existing thread keeps the
   * `originModule` it was created with, so it stays readable from anywhere.
   */
  module: InteractionModule;
}) {
  const t = useTheme();
  const HERO = useHero();
  const { ink, paper } = t;
  const chat = useAiChat();
  const { selected } = useBusinessProfiles();
  const active = chat.conversations.find((c) => c.id === chat.activeId) ?? null;
  const currentModule = active?.originModule ?? module;
  const businessId = selected?.id ?? null;

  /*
   * Starters picked from the owner's data for this screen and the period it
   * is showing (the sheet sits inside the screen's period scope).
   *
   * ONE LIST PER OPENING. Placeholders show until the request settles or
   * STARTER_DEADLINE_MS passes, whichever is first; then the list is fixed
   * until the sheet closes, so a question never changes under a tap. Late
   * or failed requests leave the fixed set. The read is cached per session
   * and cleared by record writes (lib/serverStateCache).
   */
  const pagePeriod = useReportingPeriod(true)?.selection ?? null;
  const starterPeriod = active || !PAGE_PERIOD_MODULES.has(module) ? null : pagePeriod;
  // The flag a finding screen queued for the next message, so its questions come first.
  const starterFindingId = !active && chat.pendingFocus?.kind === "finding" ? chat.pendingFocus.findingId : null;
  const recordFocus = !active && module === "Records Review" && chat.pendingFocus?.kind === "record" ? chat.pendingFocus : null;
  const starterKey = `${businessId}:${module}:${starterPeriod ? periodKey(starterPeriod) : ""}:${starterFindingId ?? ""}`;
  const [settledStarters, setSettledStarters] = useState<{ key: string; starters: { id: string; text: string }[] | null } | null>(null);
  useEffect(() => {
    if (!visible || businessId === null) {
      setSettledStarters(null);
      return;
    }
    if (recordFocus) {
      setSettledStarters({ key: starterKey, starters: [
        { id: "record-review", text: "Does this record need review?" },
        { id: "record-duplicate", text: "What did the duplicate check find?" },
      ] });
      return;
    }
    const key = starterKey;
    let settled = false;
    const settle = (starters: { id: string; text: string }[] | null) => {
      if (settled) return;
      settled = true;
      setSettledStarters({ key, starters });
    };
    const deadline = setTimeout(() => settle(null), STARTER_DEADLINE_MS);
    const query = {
      businessProfileId: businessId,
      module,
      ...(starterPeriod ? periodParams(starterPeriod) : {}),
      ...(starterFindingId ? { findingId: starterFindingId } : {}),
    };
    fetchServerState({
      path: "/ai/starters",
      query,
      fetcher: () => api.get<{ starters?: { id?: unknown; text?: unknown }[] }>("/ai/starters", query),
    })
      .then(({ data }) => {
        const picked = Array.isArray(data?.starters)
          ? data.starters.flatMap((s) => (typeof s?.text === "string" && s.text.length > 0 ? [{ id: String(s.id ?? "static"), text: s.text }] : []))
          : [];
        const contextual = picked.filter(s => s.text !== "How can I reduce my expenses?");
        settle(contextual.length > 0 ? contextual : null);
      })
      .catch(() => settle(null));
    return () => {
      settled = true;
      clearTimeout(deadline);
    };
  }, [visible, starterKey, businessId, module, starterPeriod, starterFindingId, recordFocus]);

  /*
   * The sheet's own animation.
   *
   * Driven by the JS Animated API rather than a library: translateY and
   * opacity are both native-driver properties, so the slide runs off the JS
   * thread and stays smooth while history is being fetched — the exact moment
   * the JS thread is busy and a non-native animation would jank.
   *
   * Reanimated + a bottom-sheet library would give the same result and a much
   * larger native dependency, for one sheet.
   */
  const insets = useSafeAreaInsets();
  const translateY = useRef(new Animated.Value(SHEET_HEIGHT)).current;
  const backdrop = useRef(new Animated.Value(0)).current;

  /*
   * Reduced motion, read through a ref rather than used directly.
   *
   * WHY THE REF: the PanResponder below is built once inside a useRef and
   * keeps the handlers it was given for the life of the sheet. Anything those
   * handlers close over is frozen at first render — and the first render is
   * always before the asynchronous reduce-motion read comes back, so reading
   * the state value there would pin the drag path to "motion is fine" forever.
   * Keeping `animateTo` free of the state value also keeps its identity
   * stable, which is what lets the pan responder hold onto it safely.
   */
  const reduceMotion = useReducedMotion();
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;

  const animateTo = useCallback(
    (to: "open" | "closed", onDone?: () => void) => {
      const settled = to === "open" ? 0 : SHEET_HEIGHT;
      const dimmed = to === "open" ? 0.45 : 0;

      /*
       * Reduced motion: go straight to the end state.
       *
       * `onDone` is not decoration — on the closing path it IS `onClose`, the
       * only thing that flips `visible` to false and takes the sheet down.
       * Skipping the animation without calling it would leave a sheet that
       * cannot be dismissed by the close button, the backdrop, or a drag. So
       * the callback fires here exactly as the completion handler fires below,
       * and only the travel between the two states is dropped.
       */
      if (reduceMotionRef.current) {
        translateY.setValue(settled);
        backdrop.setValue(dimmed);
        onDone?.();
        return;
      }

      Animated.parallel([
        Animated.timing(translateY, {
          toValue: settled,
          duration: to === "open" ? 260 : 200,
          // Opening settles; closing accelerates away, since the owner already decided.
          easing: to === "open" ? SETTLE : Easing.in(Easing.cubic),
          useNativeDriver: Platform.OS !== "web",
        }),
        Animated.timing(backdrop, {
          toValue: dimmed,
          duration: to === "open" ? 260 : 200,
          useNativeDriver: Platform.OS !== "web",
        }),
      ]).start(({ finished }) => {
        if (finished) onDone?.();
      });
    },
    [translateY, backdrop],
  );

  /**
   * Slides out first, THEN unmounts — closing instantly would look like a
   * crash. Under reduced motion it goes straight down, which is the trade the
   * owner asked for; `animateTo` still calls back either way.
   */
  const close = useCallback(() => {
    animateTo("closed", onClose);
  }, [animateTo, onClose]);

  useEffect(() => {
    if (visible) {
      translateY.setValue(SHEET_HEIGHT);
      animateTo("open");
    }
  }, [visible, animateTo, translateY]);

  /*
   * Drag-to-dismiss, attached to the handle only.
   *
   * Downward drags follow the finger; upward ones are ignored rather than
   * letting the sheet be pulled above its own top edge. Released past a third
   * of the height, or thrown down fast, it closes — otherwise it springs back,
   * so a half-hearted drag is never destructive.
   */
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4,
      onPanResponderMove: (_, g) => {
        if (g.dy > 0) translateY.setValue(g.dy);
      },
      onPanResponderRelease: (_, g) => {
        const flung = g.vy > 0.8;
        if (g.dy > SHEET_HEIGHT / 3 || flung) {
          animateTo("closed", onClose);
        } else if (reduceMotionRef.current) {
          // Snap back with no bounce. The drag itself still tracked the
          // finger — that is direct manipulation, not animation — so all that
          // is removed here is the spring overshoot on release.
          translateY.setValue(0);
        } else {
          Animated.spring(translateY, { toValue: 0, useNativeDriver: Platform.OS !== "web", bounciness: 4 }).start();
        }
      },
    }),
  ).current;
  const dragHandlers = pan.panHandlers;
  const [inputFocused, setInputFocused] = useState(false);
  const composerInputId = `ask-finsight-input-${useId()}`;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const style = document.createElement("style");
    const selector = `textarea[id="${composerInputId}"]`;
    style.textContent = `${selector} { scrollbar-width: none; outline: none; } ${selector}::-webkit-scrollbar { display: none; }`;
    document.head.appendChild(style);
    return () => style.remove();
  }, [composerInputId]);
  /**
   * Whether the history list is over the messages.
   *
   * A VIEW FLAG AND NOTHING ELSE. It reaches nothing that fetches and nothing
   * that holds a conversation, which is what makes toggling it incapable of
   * starting, clearing or reloading a thread — the same separation the store
   * gives `visible`, one level down.
   */
  const [historyOpen, setHistoryOpen] = useState(false);
  const listRef = useRef<FlatList<ChatMessage>>(null);
  const composerRef = useRef<TextInputInstance>(null);
  const starterDraft = useRef<{ businessId: number | null; module: InteractionModule; draft: string } | null>(null);
  const attemptRef = useRef<SendAttempt | null>(null);
  const lifecycle = useRef({ businessId, generation: 0, mounted: true });
  if (lifecycle.current.businessId !== businessId) {
    lifecycle.current = { businessId, generation: lifecycle.current.generation + 1, mounted: lifecycle.current.mounted };
  }
  useEffect(() => {
    lifecycle.current.mounted = true;
    return () => {
      lifecycle.current.mounted = false;
      lifecycle.current.generation += 1;
    };
  }, []);
  const [failedSend, setFailedSend] = useState<SendAttempt | null>(null);
  const currentScope = useRef({ businessId, activeId: chat.activeId });
  if (currentScope.current.activeId !== chat.activeId && chat.sending) lifecycle.current.generation += 1;
  currentScope.current = { businessId, activeId: chat.activeId };

  useEffect(() => {
    setFailedSend(null);
  }, [businessId, chat.activeId]);
  useEffect(() => {
    attemptRef.current = null;
    starterDraft.current = null;
  }, [businessId]);

  /*
   * Opening the sheet does two things, and creating a conversation is not one
   * of them: it records which screen a NEW thread would start from, and it
   * asks for the history list, which the store fetches once per business and
   * then serves from memory. Reopening the sheet costs no request.
   */
  const { setSeedModule, setSeedPeriod, ensureList, getState } = chat;
  useEffect(() => {
    if (!visible) {
      // A view reset and nothing more: the sheet should reopen on the
      // conversation, not on the list somebody was browsing last time.
      setHistoryOpen(false);
      return;
    }
    const state = getState();
    const chosen = starterDraft.current;
    const preserveStarter = chosen && chosen.businessId === businessId && state.activeId === null && state.input.trim() && state.input === chosen.draft && !state.pendingFocus && !state.pendingReductionOpportunity;
    setSeedModule(preserveStarter ? chosen.module : module);
    // Typed questions in a new thread cover what this screen is showing (the server ignores it where figures don't follow it).
    setSeedPeriod(PAGE_PERIOD_MODULES.has(module) ? pagePeriod : null);
    ensureList();
    // The store's own methods are stable for its lifetime, so this effect runs
    // on open and on a module change — never on every state update, which
    // would re-ask for the list after a failed fetch in a loop.
  }, [visible, module, businessId, getState, setSeedModule, setSeedPeriod, pagePeriod, ensureList]);

  const messages = chat.messages;
  /*
   * The thread follows the newest text while the owner is at the bottom, so a
   * revealing answer stays in view. Once they scroll up it stays put, and the
   * "New answer" pill offers the way back.
   */
  const pinned = useRef(true);
  useEffect(() => {
    if (!visible) return;
    pinned.current = true;
    const timer = setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);
    return () => clearTimeout(timer);
  }, [visible, chat.activeId]);

  async function submit(text: string, retry = false) {
    const question = text.trim();
    if (!question || chat.getState().sending || attemptRef.current || businessId === null) return;
    const attempt: SendAttempt = {
      question,
      businessId,
      conversationId: chat.activeId,
      draft: retry && chat.input !== question ? chat.input : null,
      generation: lifecycle.current.generation,
    };
    attemptRef.current = attempt;
    setFailedSend(null);
    haptics.pressed();
    pinned.current = true;
    listRef.current?.scrollToEnd({ animated: !reduceMotion });
    const pending = retry && chat.pendingSend ? chat.retrySend() : chat.send(question, module);
    if (retry && attempt.draft !== null) chat.setInput(attempt.draft);
    await pending;
    if (attemptRef.current === attempt) attemptRef.current = null;
    if (!lifecycle.current.mounted || lifecycle.current.generation !== attempt.generation || currentScope.current.businessId !== attempt.businessId) return;
    const result = chat.getState();
    if (result.error && result.activeId === attempt.conversationId) setFailedSend(attempt);
    // The store restores the failed question; an independently typed draft
    // belongs to the composer while Retry continues to use the original.
    if (attempt.draft !== null && (!result.error || result.activeId === attempt.conversationId)) {
      chat.setInput(attempt.draft);
    }
  }

  function setDraft(value: string) {
    if (attemptRef.current) attemptRef.current.draft = value;
    if (starterDraft.current) starterDraft.current.draft = value;
    chat.setInput(value);
  }

  const latestPeriod = [...messages].reverse().find((message) => message.role === "assistant")?.metadata?.period;
  const showWelcome = chat.activeId === null && messages.length === 0 && !chat.messagesLoading && !chat.sending;
  const startersReady = settledStarters?.key === starterKey;

  // Said before sending, not discovered in the answer: which window a typed question will cover.
  const pagePeriodNote = starterPeriod && PAGE_PERIOD_MODULES.has(currentModule)
    ? `Questions cover ${starterPeriod.kind === "week" ? "this week" : starterPeriod.kind === "all" ? "all time" : periodLabel(starterPeriod)} unless you name another period.`
    : null;
  const starterItems = startersReady
    ? settledStarters.starters ?? STATIC_STARTERS[module].map((text) => ({ id: "static", text }))
    : [];
  const starters = starterItems.map(({ id, text }) => ({ id, module, question: text, icon: MODULE_ICON[module] }));
  const canRetry = failedSend && failedSend.businessId === businessId && failedSend.conversationId === chat.activeId;

  /*
   * One row of suggested questions above the composer once a thread exists:
   * the newest reply's follow-ups, or the starters when it offered none.
   */
  const latestReply = messages.at(-1)?.role === "assistant" ? messages.at(-1) : undefined;
  const followUps = latestReply?.metadata?.followUps ?? [];
  const suggestions = followUps.length > 0 ? followUps : starters.map((starter) => starter.question);
  const busy = chat.sending || chat.regenerating !== null;
  const showSuggestions = suggestions.length > 0 && messages.length > 0 && !busy && !chat.pendingSend && !historyOpen;

  const [awayFromLatest, setAwayFromLatest] = useState(false);
  /** An answer landed while the owner was scrolled up reading something else. */
  const [unseenAnswer, setUnseenAnswer] = useState(false);
  useEffect(() => {
    if (chat.lastArrivedId !== null && !pinned.current) setUnseenAnswer(true);
  }, [chat.lastArrivedId]);
  useEffect(() => {
    if (!awayFromLatest) setUnseenAnswer(false);
  }, [awayFromLatest]);

  /*
   * Answers already revealed once. Each bubble adds its answer as the reveal
   * starts, so scrolling back, reopening or switching versions shows the text
   * as it is.
   */
  const revealed = useRef(new Set<number>());
  // Stable across store updates, so a bubble whose answer did not change is not redrawn.
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const onArrive = useCallback((id: number) => { revealed.current.add(id); }, []);
  const onRate = useCallback((id: number, value: "up" | "down" | null) => void chatRef.current.rate(id, value), []);
  const onRegenerate = useCallback((id: number) => {
    pinned.current = true;
    void chatRef.current.regenerate(id);
  }, []);
  const onSwitch = useCallback((id: number) => void chatRef.current.switchVersion(id), []);
  const pendingQuestion = chat.sending && chat.lastArrivedId === null ? chat.pendingSend?.body.question : undefined;

  function startStarter(module: InteractionModule, question: string, id: string) {
    haptics.tapped();
    chat.setSeedModule(module);
    // Clears any flag or opportunity a screen had queued: the owner chose this question instead.
    // A question about that flag ("review-…") keeps it, since the flag is what it asks about.
    const keepFocus = id.startsWith("record-") && recordFocus ? recordFocus
      : id.startsWith("review-") && chat.pendingFocus?.kind === "finding" ? chat.pendingFocus : undefined;
    chat.prepareQuestion(question, undefined, keepFocus);
    starterDraft.current = { businessId, module, draft: question };
    void submit(question);
  }

  return (
    <Modal
      visible={visible}
      animationType="none"
      transparent
      // Edge to edge on Android, so the sheet reaches the bottom of the screen
      // and the composer's own inset is the only gap under it. Without these
      // the window stopped above the navigation bar and the composer padded
      // for that bar a second time.
      statusBarTranslucent
      navigationBarTranslucent
      // Android's back button. While the history list is up it closes the
      // list, the way Escape does on web — backing out of the sheet entirely
      // from a list you only opened to look at is a step too far.
      onRequestClose={() => (historyOpen ? setHistoryOpen(false) : close())}
    >
      {/*
        A dimmed backdrop that closes on tap. `pageSheet` gave this behaviour
        on iOS for free and nothing at all on Android, where it fell back to an
        opaque full-screen modal — so the sheet is built here instead and both
        platforms get the same thing.
      */}
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          // A literal rather than `scrim`: this backdrop is animated through
          // `opacity`, so it needs an OPAQUE colour, and near-black is the
          // right one behind a sheet on either theme.
          { backgroundColor: "#0b1416", opacity: backdrop },
        ]}
      >
        <Pressable
          style={{ flex: 1 }}
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel="Close Ask FinSight"
        />
      </Animated.View>

      <Animated.View
        accessibilityViewIsModal
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: SHEET_HEIGHT,
          backgroundColor: paper[50],
          borderTopLeftRadius: radius.xl,
          borderTopRightRadius: radius.xl,
          overflow: "hidden",
          transform: [{ translateY }],
        }}
      >
        {/* Same light behind the sheet as behind every tab, so the chat reads as part of the app. */}
        <View style={{ paddingHorizontal: space.lg, paddingBottom: space.sm, borderBottomWidth: 1, borderBottomColor: t.border }}>
          {/*
            The drag handle, and the ONLY part that responds to a drag. Putting
            the pan responder on the whole sheet would make it fight the
            message list for every vertical gesture, so scrolling up would
            close the sheet instead.
          */}
          <View {...dragHandlers} style={{ paddingVertical: space.md, alignItems: "center" }}>
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: t.borderStrong }} />
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
            <FinAvatar size={36} />
            <View style={{ flex: 1, marginLeft: space.sm }}>
              <T
                accessibilityRole="header"
                style={{ color: t.textPrimary, fontFamily: font.displayBold, fontSize: typeScale.title, letterSpacing: -0.2 }}
              >
                {historyOpen ? "Chat history" : "Ask FinSight"}
              </T>
              <T variant="caption" numberOfLines={1}>
                {historyOpen ? selected?.name ?? "Choose a business" : `${selected?.name ?? "Choose a business"} · ${currentModule}${latestPeriod ? ` · ${latestPeriod}` : ""}`}
              </T>
            </View>

            <Pressable
              onPress={() => {
                haptics.tapped();
                setHistoryOpen((open) => !open);
              }}
              accessibilityRole="button"
              accessibilityLabel={historyOpen ? "Back to this conversation" : "Chat history"}
              accessibilityState={{ expanded: historyOpen }}
              style={{ minWidth: TAP_FLOOR, minHeight: TAP_FLOOR, alignItems: "center", justifyContent: "center" }}
            >
              <Ionicons name={historyOpen ? "chevron-back" : "time-outline"} size={20} color={t.textSecondary} />
            </Pressable>

            <Pressable
              onPress={() => {
                haptics.tapped();
                // Persists NOTHING — see lib/chatStore. It clears back to the
                // greeting, and only the first send creates a conversation, so
                // an abandoned empty chat never reaches the list.
                chat.newChat();
                starterDraft.current = null;
                setFailedSend(null);
                setHistoryOpen(false);
              }}
              accessibilityRole="button"
              accessibilityLabel="New chat"
              style={{ minWidth: TAP_FLOOR, minHeight: TAP_FLOOR, alignItems: "center", justifyContent: "center" }}
            >
              <Ionicons name="add-outline" size={22} color={t.textSecondary} />
            </Pressable>

            <Pressable
              onPress={close}
              accessibilityRole="button"
              accessibilityLabel="Close Ask FinSight"
              style={{ minWidth: TAP_FLOOR, minHeight: TAP_FLOOR, alignItems: "center", justifyContent: "center" }}
            >
              <Ionicons name="close-outline" size={24} color={t.textSecondary} />
            </Pressable>
          </View>
        </View>

        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={{ flex: 1 }}
          keyboardVerticalOffset={0}
        >
          {/*
            The message list and the history list share this one box, so the
            keyboard handling, the safe area and the drag gesture above are
            solved once for both. `historyOpen` swaps which is on top; neither
            unmounts the other's state, because neither of them holds any.
          */}
          <View style={{ flex: 1 }}>
            <FlatList
              ref={listRef}
              data={messages}
              // An answer is keyed by its question, so a new version replaces it in place.
              keyExtractor={(m) => (m.role === "assistant" && m.replyToId != null ? `q${m.replyToId}` : String(m.id))}
              keyboardShouldPersistTaps="handled"
              maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
              accessibilityElementsHidden={historyOpen}
              importantForAccessibility={historyOpen ? "no-hide-descendants" : "auto"}
              contentContainerStyle={{ padding: space.lg, gap: space.xl }}
              ListHeaderComponent={
                <View style={{ gap: space.xl }}>
                  {chat.messagesCursor ? <Button title="Load earlier messages" variant="secondary" loading={chat.messagesLoadingMore} onPress={() => void chat.loadOlderMessages()} /> : null}
                  {showWelcome ? (
                    <View style={{ gap: space.lg }}>
                      {/* The same lime panel every tab opens with, so the chat reads as part of the app. */}
                      <TealPanel>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
                          <FinAvatar size={64} />
                          <View style={{ flex: 1, gap: space.xs }}>
                            <T accessibilityRole="header" style={{ fontFamily: font.displayBold, fontSize: typeScale.subpageTitle, lineHeight: 28, letterSpacing: -0.3, color: HERO.ink }}>
                              {recordFocus ? "Check this record" : "Make sense of your numbers."}
                            </T>
                            <T style={{ fontSize: typeScale.bodySm, lineHeight: 20, color: HERO.muted }}>
                              {recordFocus ? "Ask about the saved amount, date or review status." : "Ask about your records, a planned expense or your budget."}
                            </T>
                          </View>
                        </View>
                      </TealPanel>
                      <View style={{ gap: space.sm }}>
                        <T style={{ fontSize: typeScale.label, fontFamily: font.sansSemibold, color: t.textSecondary }}>Tap a question and Fin answers it</T>
                        {/* Not buttons: nothing can be tapped until the list is settled for this opening. */}
                        {!startersReady ? [0, 1, 2].map((i) => (
                          <View
                            key={i}
                            accessibilityElementsHidden
                            importantForAccessibility="no-hide-descendants"
                            style={{ ...listCard(t), minHeight: 56, opacity: 0.5 }}
                          />
                        )) : null}
                        {starters.map((starter) => (
                          <Pressable
                            key={starter.question}
                            accessibilityRole="button"
                            accessibilityLabel={`Ask: ${starter.question}`}
                            accessibilityHint={`Sends this question about ${starter.module}.`}
                            disabled={chat.sending}
                            accessibilityState={{ disabled: chat.sending }}
                            onPress={() => startStarter(starter.module, starter.question, starter.id)}
                            // The tabs' list card, so a starter looks like the records it asks about.
                            style={({ pressed }) => ({
                              ...listCard(t),
                              minHeight: 56,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: space.md,
                              transform: [{ scale: pressed ? 0.98 : 1 }],
                            })}
                          >
                            <RowIcon name={starter.icon} />
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                              <T style={{ fontFamily: font.sansSemibold, fontSize: typeScale.bodySm, lineHeight: 20, color: t.textPrimary }}>{starter.question}</T>
                            </View>
                            {/* The composer's send mark: pressing this asks it. */}
                            <Ionicons name="arrow-up-circle" size={26} color={t.brandText} />
                          </Pressable>
                        ))}
                      </View>
                    </View>
                  ) : null}
                  {chat.messagesLoading ? (
                    <T variant="caption" accessibilityLiveRegion="polite" style={{ textAlign: "center" }}>Loading this conversation…</T>
                  ) : null}
                </View>
              }
              onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
                const distance = contentSize.height - layoutMeasurement.height - contentOffset.y;
                pinned.current = distance < 80;
                setAwayFromLatest(distance > 240);
              }}
              onContentSizeChange={() => {
                if (pinned.current) listRef.current?.scrollToEnd({ animated: false });
              }}
              scrollEventThrottle={100}
              renderItem={({ item, index }) =>
                item.role === "user" ? (
                  <Bubble
                    createdAt={item.createdAt}
                    onEdit={(question) => {
                      setDraft(question);
                      composerRef.current?.focus();
                    }}
                  >
                    {item.content}
                  </Bubble>
                ) : (
                  <AnswerBubble
                    message={item}
                    latest={index === messages.length - 1}
                    busy={busy || Boolean(chat.pendingSend)}
                    regenerating={chat.regenerating === item.id}
                    arrived={item.id === chat.lastArrivedId && !revealed.current.has(item.id)}
                    scopeKey={`${businessId}:${chat.activeId}`}
                    onArrive={onArrive}
                    onLeave={close}
                    onRate={onRate}
                    onRegenerate={onRegenerate}
                    onSwitch={onSwitch}
                    detectedAmount={index === messages.length - 1 ? chat.detectedAmount : null}
                  />
                )
              }
              ListFooterComponent={
                <View style={{ gap: space.md, marginTop: space.md }}>
                  {/* The question shows the moment it is asked, with Fin working under it. */}
                  {pendingQuestion ? (
                    <Bubble createdAt="" onEdit={setDraft}>{pendingQuestion}</Bubble>
                  ) : null}
                  {chat.sending && chat.lastArrivedId === null ? (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
                      <FinAvatar size={28} thinking />
                      <View style={{ ...cardSurface(t, radius.lg), flexDirection: "row", alignItems: "center", gap: space.sm, flexShrink: 1, paddingHorizontal: space.md, paddingVertical: space.sm, borderTopLeftRadius: space.xs }}>
                        <ThinkingDots />
                        <T variant="caption" accessibilityLiveRegion="polite" style={{ flexShrink: 1 }}>Preparing your answer</T>
                      </View>
                    </View>
                  ) : null}
                  {chat.stopped ? (
                    <T variant="caption" accessibilityLiveRegion="polite">Stopped. FinSight may still finish this answer. If it does, you'll see it when you reopen this chat.</T>
                  ) : null}
                  {chat.unavailable ? (
                    <ErrorNote>
                      FinSight's AI assistant is unreachable right now. The message above is a placeholder. Your other
                      screens still show figures calculated by FinSight.
                    </ErrorNote>
                  ) : null}
                  {chat.error ? <ErrorNote>{chat.error}</ErrorNote> : null}
                  {chat.messagesError && chat.activeId !== null ? <Button title="Reload conversation" variant="secondary" loading={chat.messagesLoading} onPress={() => void chat.reloadConversation()} /> : null}
                  {chat.recoveryLoading ? <T variant="caption">Checking this device for an unfinished question…</T> : null}
                  {chat.recoveryError ? <View style={{ gap: space.sm }}><ErrorNote>{chat.recoveryError}</ErrorNote><Button title="Reload question recovery" variant="secondary" onPress={() => void chat.reloadRecovery()} /></View> : null}
                  {chat.pendingSend && !busy ? <View style={{ gap: space.sm }}>
                    <T variant="caption">Previous question: {chat.pendingSend.body.question}</T>
                    <Button title="Check previous question" variant="secondary" disabled={chat.sending} loading={chat.checkingSend} onPress={() => void chat.checkSend()} />
                    {chat.canRetrySend ? <Button title="Retry previous question" variant="secondary" disabled={chat.sending || chat.checkingSend} onPress={() => void chat.retrySend()} /> : null}
                  </View> : null}
                  {canRetry ? (
                    <View style={{ gap: space.sm }}>
                      <T variant="caption">Question to retry: {failedSend.question}</T>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Retry question"
                        disabled={chat.sending}
                        accessibilityState={{ disabled: chat.sending }}
                        onPress={() => void submit(failedSend.question, true)}
                        style={({ pressed }) => ({ minHeight: TAP_FLOOR, alignSelf: "flex-start", justifyContent: "center", paddingHorizontal: space.lg, borderRadius: radius.full, backgroundColor: pressed ? t.brandFillPressed : t.brandFill })}
                      >
                        <T style={{ color: t.onBrandFill, fontFamily: font.sansSemibold }}>Retry question</T>
                      </Pressable>
                    </View>
                  ) : null}
                </View>
              }
            />

            {awayFromLatest && !historyOpen ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={unseenAnswer ? "New answer" : "Jump to latest"}
                onPress={() => {
                  haptics.tapped();
                  pinned.current = true;
                  listRef.current?.scrollToEnd({ animated: !reduceMotion });
                }}
                style={({ pressed }) => ({
                  position: "absolute",
                  bottom: space.md,
                  alignSelf: "center",
                  minHeight: TAP_FLOOR,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: space.xs,
                  paddingHorizontal: space.lg,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: t.border,
                  backgroundColor: pressed ? t.surfaceMuted : t.surface,
                  ...shadowStyle({ color: t.shadow, offsetY: 3, opacity: 0.16 * t.shadowStrength, blurRadius: 8, elevation: 4 }),
                })}
              >
                <Ionicons name="arrow-down" size={16} color={t.textSecondary} />
                <T variant="label" style={{ color: t.textPrimary }}>{unseenAnswer ? "New answer" : "Jump to latest"}</T>
              </Pressable>
            ) : null}

            {historyOpen ? (
              <ChatHistoryPanel
                conversations={chat.conversations}
                activeId={chat.activeId}
                loading={chat.listLoading}
                error={chat.listError}
                hasMore={Boolean(chat.listCursor)}
                loadingMore={chat.listLoadingMore}
                onLoadMore={() => void chat.loadMoreConversations()}
                onRefresh={() => chat.reloadList()}
                onSelect={(id) => {
                  setFailedSend(null);
                  starterDraft.current = null;
                  void chat.selectConversation(id);
                  // Straight back to the messages: choosing a thread IS the
                  // exit from the list, so a separate "close" tap would be one
                  // the owner has already made.
                  setHistoryOpen(false);
                }}
                onRename={(id, title) => void chat.rename(id, title)}
                onDelete={(conversation) => {
                  haptics.committed();
                  void chat.remove(conversation.id);
                }}
                onRetry={() => chat.reloadList()}
              />
            ) : null}
          </View>

          {/*
            Hidden while the history list is up: a question typed there would
            go to whichever thread happens to be active behind the list.

            The composer clears the home indicator itself. The sheet is a bare
            Animated.View rather than a SafeAreaView, because the safe area
            belongs at the BOTTOM of the sheet only — applying it to the whole
            sheet would inset the header away from the rounded top corners.
          */}
          {historyOpen ? null : (
          <View
            style={{
              flexDirection: "column",
              alignItems: "stretch",
              gap: space.sm,
              padding: space.md,
              // With the keyboard up it already covers the home indicator, so
              // clearing it as well left a band of empty space above the keys.
              paddingTop: space.xs,
              paddingBottom: space.md + (inputFocused ? 0 : insets.bottom),
            }}
          >
            {/*
              One row that scrolls sideways rather than wrapping, so suggestions
              never push the conversation up. Tapping one asks it.
            */}
            {showSuggestions ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                style={{ marginHorizontal: -space.md, flexGrow: 0 }}
                contentContainerStyle={{ gap: space.sm, paddingHorizontal: space.md }}
              >
                {suggestions.map((question) => (
                  <Pressable
                    key={question}
                    accessibilityRole="button"
                    accessibilityLabel={`Ask: ${question}`}
                    onPress={() => {
                      haptics.tapped();
                      void submit(question);
                    }}
                    // The tabs' unselected filter pill.
                    style={({ pressed }) => ({
                      minHeight: TAP_FLOOR,
                      justifyContent: "center",
                      paddingHorizontal: space.lg,
                      borderRadius: radius.full,
                      borderWidth: 1,
                      borderColor: t.border,
                      backgroundColor: t.surface,
                      opacity: pressed ? 0.85 : 1,
                    })}
                  >
                    <T style={{ color: t.textPrimary, fontFamily: font.sansMedium, fontSize: typeScale.label }}>{question}</T>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
            <View style={{
              // A card like the tabs' cards: the box is the one place the owner acts.
              ...cardSurface(t, radius.xl),
              flexDirection: "row",
              alignItems: "flex-end",
              gap: space.xs,
              padding: space.xs,
              borderColor: inputFocused ? t.brandText : t.cardEdge,
            }}>
            <TextInput
              ref={composerRef}
              nativeID={composerInputId}
              accessibilityLabel="Ask about your business"
              value={chat.input}
              onChangeText={setDraft}
              placeholder="Ask about your business…"
              placeholderTextColor={t.textMuted}
              maxLength={FIELD_LIMITS.aiQuestion}
              /*
                Multi-line, so a question longer than the box stays readable
                while it is being written — a single line scrolled its own start
                out of sight. Return inserts a line break rather than sending;
                Send is the only way out, which is what every phone keyboard's
                return key already implies here.
              */
              multiline
              textAlignVertical="top"
              onFocus={() => setInputFocused(true)}
              onBlur={() => setInputFocused(false)}
              style={{
                flex: 1,
                minHeight: TAP_FLOOR,
                // Five lines. Past that the field scrolls, so the composer can
                // never grow over the conversation behind it.
                lineHeight: COMPOSER_LINE,
                maxHeight: COMPOSER_LINE * 5 + 2 * (space.sm + space.xs),
                borderWidth: 0,
                paddingHorizontal: space.sm,
                paddingVertical: space.sm + space.xs,
                fontFamily: font.sans,
                fontSize: typeScale.bodySm,
                color: ink[900],
                backgroundColor: "transparent",
              }}
            />
            {busy ? (
              /*
               * Stop only stops the waiting: the API has no cancel, so the
               * server may still finish. The hint and the note after it say so.
               */
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Stop"
                accessibilityHint="Stops waiting. FinSight may still finish this answer."
                onPress={() => {
                  haptics.pressed();
                  chat.stop();
                }}
                style={({ pressed }) => ({
                  width: TAP_FLOOR,
                  height: TAP_FLOOR,
                  flexShrink: 0,
                  alignSelf: "center",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: radius.full,
                  borderWidth: 1,
                  borderColor: t.border,
                  backgroundColor: pressed ? t.surfaceMuted : t.surface,
                })}
              >
                <Ionicons name="stop" size={16} color={t.textPrimary} />
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Send"
                accessibilityState={{ disabled: !chat.input.trim() }}
                onPress={() => void submit(chat.input)}
                disabled={!chat.input.trim()}
                style={({ pressed }) => ({
                  width: TAP_FLOOR,
                  height: TAP_FLOOR,
                  flexShrink: 0,
                  alignSelf: "center",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: radius.full,
                  backgroundColor: !chat.input.trim() ? t.surfaceMuted : pressed ? t.ACCENT.fillStrong : t.ACCENT.fill,
                })}
              >
                <Ionicons name="arrow-up" size={20} color={!chat.input.trim() ? t.textMuted : t.ACCENT.onFill} />
              </Pressable>
            )}
            </View>
            {pagePeriodNote ? <T variant="caption" style={{ textAlign: "center", color: t.textSecondary }}>{pagePeriodNote}</T> : null}
            <T variant="caption" style={{ textAlign: "center" }}>Check important decisions against your records.</T>
          </View>
          )}
        </KeyboardAvoidingView>
      </Animated.View>
    </Modal>
  );
}

/**
 * The owner's question. A long press opens its menu (when it was asked, copy,
 * edit); Edit puts the question back in the composer to change and send again.
 * Screen readers reach the same menu through the "Message options" action.
 */
function Bubble({ children, createdAt, onEdit }: { children: string; createdAt: string; onEdit: (question: string) => void }) {
  const t = useTheme();
  const menu = useMessageMenu();
  const [copyFailed, setCopyFailed] = useState(false);
  const openMenu = () => {
    setCopyFailed(false);
    menu.open();
  };
  return (
    <View style={{ alignItems: "flex-end" }}>
      <Pressable
        ref={menu.anchor}
        collapsable={false}
        onLongPress={openMenu}
        delayLongPress={350}
        accessibilityRole="button"
        accessibilityLabel={`Your question: ${children}`}
        accessibilityHint="Long press for options"
        accessibilityActions={[{ name: "longpress", label: "Message options" }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "longpress") openMenu();
        }}
        style={({ pressed }) => ({
          maxWidth: "84%",
          backgroundColor: t.brandFill,
          borderRadius: radius.xl,
          borderBottomRightRadius: space.xs,
          paddingHorizontal: space.md + space.xs,
          paddingVertical: space.sm + space.xs,
          opacity: pressed ? 0.85 : 1,
          ...shadowStyle({ color: t.shadow, offsetY: 3, opacity: 0.14 * t.shadowStrength, blurRadius: 8, elevation: 2 }),
        })}
      >
        <T style={{ color: t.onBrandFill, fontSize: typeScale.bodySm, lineHeight: 20, fontFamily: font.sansMedium }}>{children}</T>
      </Pressable>
      <MessageMenu
        at={menu.at}
        onClose={menu.close}
        header={messageTime(createdAt) || undefined}
        note={copyFailed ? "Couldn't copy on this version of the app." : null}
        items={[
          {
            icon: "copy-outline",
            label: "Copy message",
            onPress: () => void copyText(children).then((ok) => { if (ok) menu.close(); else setCopyFailed(true); }),
          },
          { icon: "pencil-outline", label: "Edit", onPress: () => { menu.close(); onEdit(children); } },
        ]}
      />
    </View>
  );
}

/** The composer's line height; it grows to five of these, then scrolls. */
const COMPOSER_LINE = 20;

/*
 * The rectangular "✦ Ask FinSight" trigger used to live here.
 *
 * Removed rather than left unused: every screen that had one — Home first,
 * then the three insight screens — now uses the mascot FAB in
 * components/AskFinSightFab, so this had no call sites left. A trigger that
 * still exists is a trigger the next screen will reach for, and then the app
 * has two ways to ask the same question that look nothing alike.
 */
