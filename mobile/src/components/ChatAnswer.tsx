import { memo, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Modal, Pressable, Share, StyleSheet, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { T } from "./ui";
import { TAP_FLOOR } from "./touchTarget";
import { FinAvatar } from "./FinAvatar";
import { ChatMarkdown, ChatReplyExtras, ReplyActions } from "./ChatReply";
import { copyText, plainReply } from "../lib/clipboard";
import { formatMoney } from "../lib/money";
import { CHAT_VERSION_CAP } from "../lib/chatStore";
import { REVEAL_TICK_MS, revealPrefix, wordEnds, wordsPerTick } from "../lib/chatReveal";
import * as haptics from "../lib/haptics";
import { useMessageMenu } from "../lib/useMessageMenu";
import { DURATION, SETTLE, nativeDriver } from "../lib/motion";
import { useReducedMotion } from "../lib/useReducedMotion";
import { useTheme } from "../context/ThemeContext";
import { cardSurface } from "../theme/card";
import { font, radius, space, typeScale } from "../theme/tokens";
import type { ChatMessage } from "../lib/types";

/*
 * Only true, generic steps: the server does read the business's records,
 * checks every figure in the answer against them, and writes the reply. The
 * caption moves forward and stays on the last step; it never loops back and
 * never claims a count or a step the server is not doing.
 */
const STEPS = ["Reading your records…", "Checking the figures…", "Writing your answer…"];

/**
 * Three lime ledger dots rising in turn, and a caption. Shown while Fin works
 * on an answer: under the question for a new one, inside the answer's own card
 * when it is being replaced. Reduce Motion: still dots, one fixed caption.
 */
export function ThinkingDots() {
  const t = useTheme();
  const reduceMotion = useReducedMotion();
  const dots = useRef([0, 1, 2].map(() => new Animated.Value(0))).current;
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (reduceMotion) {
      for (const dot of dots) dot.setValue(1);
      return;
    }
    const move = (dot: Animated.Value, toValue: number) =>
      Animated.timing(dot, { toValue, duration: 300, easing: Easing.inOut(Easing.ease), useNativeDriver: nativeDriver() });
    // 150ms apart, 600ms each: one pass takes ~900ms, then it starts again.
    const loop = Animated.loop(Animated.stagger(150, dots.map((dot) => Animated.sequence([move(dot, 1), move(dot, 0)]))));
    loop.start();
    return () => loop.stop();
  }, [reduceMotion, dots]);

  useEffect(() => {
    if (reduceMotion) return;
    const timer = setInterval(() => setStep((current) => Math.min(current + 1, STEPS.length - 1)), 2500);
    return () => clearInterval(timer);
  }, [reduceMotion]);

  return (
    <View
      accessible
      accessibilityLabel="Fin is working on your answer"
      accessibilityLiveRegion="polite"
      style={{ flexDirection: "row", alignItems: "center", gap: space.md, minHeight: space.xxl }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        {dots.map((dot, i) => (
          <Animated.View
            key={i}
            style={{
              width: 7,
              height: 7,
              borderRadius: 4,
              backgroundColor: t.brand[500],
              opacity: dot.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }),
              transform: [{ translateY: dot.interpolate({ inputRange: [0, 1], outputRange: [0, -3] }) }],
            }}
          />
        ))}
      </View>
      <T variant="caption" style={{ color: t.textSecondary }}>{reduceMotion ? "Working on your answer…" : STEPS[step]}</T>
    </View>
  );
}

export interface MenuItem {
  icon: React.ComponentProps<typeof Ionicons>["name"];
  label: string;
  onPress: () => void;
}

/** The small card a long press opens on a question or an answer. */
export function MessageMenu({ at, onClose, header, items, note }: {
  at: { top: number; right: number } | null;
  onClose: () => void;
  header?: string;
  items: MenuItem[];
  note?: string | null;
}) {
  const t = useTheme();
  return (
    <Modal visible={at !== null} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close message options" />
      {at ? (
        <View style={{ position: "absolute", top: at.top, right: at.right, minWidth: 220, ...cardSurface(t, radius.lg), paddingVertical: space.xs, overflow: "hidden" }}>
          {header ? (
            <T variant="caption" style={{ paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.md, borderBottomWidth: 1, borderBottomColor: t.border, marginBottom: space.xs }}>
              {header}
            </T>
          ) : null}
          {items.map((item) => (
            <Pressable
              key={item.label}
              accessibilityRole="menuitem"
              accessibilityLabel={item.label}
              onPress={item.onPress}
              style={({ pressed }) => ({ minHeight: TAP_FLOOR + space.xs, flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: space.lg, backgroundColor: pressed ? t.surfaceMuted : "transparent" })}
            >
              <Ionicons name={item.icon} size={20} color={t.textPrimary} />
              <T style={{ fontSize: typeScale.bodySm, fontFamily: font.sansMedium, color: t.textPrimary }}>{item.label}</T>
            </Pressable>
          ))}
          {note ? <T variant="caption" accessibilityLiveRegion="polite" style={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}>{note}</T> : null}
        </View>
      ) : null}
    </Modal>
  );
}

/**
 * One answer from Fin: its own component, so a reveal re-renders this bubble
 * and nothing else in the thread.
 *
 * It is keyed by the question it answers, so a new version or a switch
 * replaces the text in the same spot rather than mounting a new row.
 *
 * Only an answer that just arrived is revealed (`arrived`), and only once: the
 * sheet records it through `onArrive` before the first word shows, so
 * reopening, scrolling back or switching versions never replays it.
 */
export const AnswerBubble = memo(function AnswerBubble({
  message,
  latest,
  busy,
  regenerating,
  arrived,
  scopeKey,
  onArrive,
  onLeave,
  onRate,
  onRegenerate,
  onSwitch,
  detectedAmount = null,
}: {
  message: ChatMessage;
  /** The newest message in the thread: the only answer that can be replaced or switched. */
  latest: boolean;
  /** Something is being sent or replaced, so new requests wait. */
  busy: boolean;
  /** This answer is being replaced right now. */
  regenerating: boolean;
  arrived: boolean;
  scopeKey: string;
  onArrive: (id: number) => void;
  onLeave: () => void;
  onRate: (id: number, feedback: "up" | "down" | null) => void;
  onRegenerate: (id: number) => void;
  onSwitch: (id: number) => void;
  /** The amount the server read from the question; passed for the newest answer only. */
  detectedAmount?: number | null;
}) {
  const t = useTheme();
  const reduceMotion = useReducedMotion();
  const ends = useMemo(() => wordEnds(message.content), [message.content]);
  const step = useMemo(() => wordsPerTick(ends.length), [ends.length]);
  const [reveal, setReveal] = useState<{ id: number; count: number } | null>(null);
  const started = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const shownId = useRef(message.id);
  const extras = useRef(new Animated.Value(1)).current;
  const content = useRef(new Animated.Value(1)).current;
  const nod = useRef(new Animated.Value(1)).current;
  const menu = useMessageMenu();
  const [menuNote, setMenuNote] = useState<string | null>(null);

  const animate = arrived && !reduceMotion;
  // Before the effect starts the reveal, draw nothing rather than flash the whole answer.
  const count = animate && started.current !== message.id ? 0
    : reveal?.id === message.id ? reveal.count : ends.length;
  const revealing = count < ends.length;

  const settle = () => Animated.timing(extras, { toValue: 1, duration: DURATION.ui, easing: SETTLE, useNativeDriver: nativeDriver() }).start();
  const finish = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    setReveal({ id: message.id, count: ends.length });
    settle();
  };

  useEffect(() => {
    const switched = shownId.current !== message.id;
    shownId.current = message.id;
    if (arrived) {
      onArrive(message.id);
      // Screen readers hear the whole answer once, never word by word.
      AccessibilityInfo.announceForAccessibility(plainReply(message.content));
    }
    if (!animate) {
      // A version switch crossfades; nothing else moves.
      if (switched && !reduceMotion) {
        content.setValue(0);
        Animated.timing(content, { toValue: 1, duration: DURATION.quick, easing: SETTLE, useNativeDriver: nativeDriver() }).start();
      }
      return;
    }
    started.current = message.id;
    haptics.tapped();
    Animated.sequence([
      Animated.timing(nod, { toValue: 1.06, duration: DURATION.quick, easing: SETTLE, useNativeDriver: nativeDriver() }),
      Animated.timing(nod, { toValue: 1, duration: DURATION.quick, easing: SETTLE, useNativeDriver: nativeDriver() }),
    ]).start();
    extras.setValue(0);
    let shown = 0;
    setReveal({ id: message.id, count: 0 });
    timer.current = setInterval(() => {
      shown = Math.min(ends.length, shown + step);
      setReveal({ id: message.id, count: shown });
      if (shown >= ends.length) {
        if (timer.current) clearInterval(timer.current);
        timer.current = null;
        settle();
      }
    }, REVEAL_TICK_MS);
    return () => {
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
    };
    // Keyed on the answer shown: a re-render with the same answer never restarts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message.id]);

  // Asking something else while this one is still revealing: show the rest now.
  useEffect(() => {
    if (busy && revealing) finish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const versions = message.versions;
  const index = message.versionIndex ?? (versions ? versions.findIndex((version) => version.id === message.id) + 1 : 1);
  const canRegenerate = latest && !busy;
  const atCap = (message.versionCount ?? versions?.length ?? 1) >= CHAT_VERSION_CAP;
  const plain = plainReply(message.content);
  const text = revealing ? revealPrefix(message.content, ends, count) : message.content;
  const fadeChars = revealing && count > 0 ? ends[count - 1]! - (ends[count - 1 - step] ?? 0) : 0;

  const items: MenuItem[] = [
    {
      icon: "copy-outline",
      label: "Copy answer",
      onPress: () => void copyText(plain).then((ok) => { if (ok) menu.close(); else setMenuNote("Couldn't copy on this version of the app."); }),
    },
    {
      icon: "share-outline",
      label: "Share",
      onPress: () => {
        menu.close();
        void Share.share({ message: `${plain}\n\nFrom FinSight` }).catch(() => undefined);
      },
    },
    ...(canRegenerate && !atCap && !regenerating ? [{
      icon: "refresh" as const,
      label: "Try another answer",
      onPress: () => { menu.close(); haptics.pressed(); onRegenerate(message.id); },
    }] : []),
  ];

  return (
    <View style={{ gap: space.md }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        <Animated.View style={{ transform: [{ scale: nod }] }}>
          <FinAvatar size={24} thinking={regenerating} />
        </Animated.View>
        <T variant="label" style={{ color: t.textPrimary, fontFamily: font.sansSemibold }}>Fin</T>
      </View>
      {/* A card like the tabs' cards, its corner pointing back at Fin. */}
      <Pressable
        ref={menu.anchor}
        collapsable={false}
        disabled={regenerating}
        onPress={revealing ? finish : undefined}
        onLongPress={() => { setMenuNote(null); menu.open(); }}
        delayLongPress={350}
        accessibilityRole={revealing ? "button" : "text"}
        accessibilityLabel={regenerating ? "Fin is working on another answer" : plain}
        accessibilityHint={revealing ? "Tap to show the whole answer" : "Long press to copy, share or try another answer"}
        accessibilityActions={[{ name: "longpress", label: "Answer options" }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "longpress") menu.open();
        }}
        style={{ ...cardSurface(t, radius.lg), borderTopLeftRadius: space.xs, padding: space.lg }}
      >
        {regenerating ? (
          <ThinkingDots />
        ) : (
          <Animated.View style={{ opacity: content }}>
            {/* Not selectable: the long-press menu copies the whole answer instead. */}
            <ChatMarkdown text={text} color={t.textSecondary} selectable={false} fadeChars={fadeChars} />
          </Animated.View>
        )}
      </Pressable>
      {regenerating || revealing ? null : (
        <Animated.View style={{ gap: space.md, opacity: extras }}>
          {/* The figure drives a real calculation, so a misread "11,000" must be visible before the owner trusts the answer. */}
          {detectedAmount !== null ? (
            <T variant="caption">{`FinSight read ${formatMoney(detectedAmount)} from your question and used it in this calculation.`}</T>
          ) : null}
          {message.metadata ? (
            <ChatReplyExtras metadata={message.metadata} scopeKey={scopeKey} latest={latest && !busy} onLeave={onLeave} />
          ) : null}
          <ReplyActions
            text={message.content}
            feedback={message.feedback ?? null}
            onRate={(value) => onRate(message.id, value)}
            onRegenerate={canRegenerate ? () => onRegenerate(message.id) : undefined}
            atCap={canRegenerate && atCap}
            version={latest && !busy && versions && versions.length > 1 ? {
              index,
              count: versions.length,
              onPrevious: () => { const previous = versions[index - 2]; if (previous) onSwitch(previous.id); },
              onNext: () => { const next = versions[index]; if (next) onSwitch(next.id); },
            } : undefined}
          />
        </Animated.View>
      )}
      <MessageMenu at={menu.at} onClose={menu.close} items={items} note={menuNote} />
    </View>
  );
});
