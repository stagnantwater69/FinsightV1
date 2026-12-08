import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, ErrorNote, Money, T } from "./ui";
import { TAP_FLOOR } from "./touchTarget";
import { api } from "../lib/api";
import * as haptics from "../lib/haptics";
import { basisSentence, CHAT_PAGE_TARGETS, inlineRuns, parseChatBlocks, recordPath } from "../lib/chatLinks";
import { formatMoney } from "../lib/money";
import { copyText, plainReply } from "../lib/clipboard";
import { formatDueDate } from "../lib/recurringAgenda";
import { useTheme } from "../context/ThemeContext";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { font, radius, space, typeScale } from "../theme/tokens";
import { cardSurface } from "../theme/card";
import type { ChatAction, ChatAnswerMetadata, ChatAnswerTable, RecordItem } from "../lib/types";
import { navigateToTabScreen, type TabNavigation } from "../navigation/types";
import { openInTab } from "../navigation/openInTab";

/**
 * Fin's reply text, in the small Markdown slice it writes. Rendered as nested
 * <Text> runs — model output is untrusted, and nothing in it can become
 * anything but text. Selectable, so a long press copies an answer with the
 * platform's own menu.
 */
export function ChatMarkdown({ text, color, selectable = true, fadeChars = 0 }: {
  text: string;
  color: string;
  selectable?: boolean;
  /** While an answer reveals: the newest characters, drawn lighter until the next words arrive. */
  fadeChars?: number;
}) {
  const t = useTheme();
  const base = { color, fontSize: typeScale.bodySm, lineHeight: 21 } as const;
  const blocks = parseChatBlocks(text);
  const total = fadeChars > 0
    ? blocks.flatMap((block) => (block.kind === "p" ? block.lines : block.items)).reduce((sum, line) => sum + inlineRuns(line).reduce((n, run) => n + run.text.length, 0), 0)
    : 0;
  const fadeFrom = fadeChars > 0 ? total - fadeChars : Infinity;
  // Characters are counted in render order, so the lighter tail lands on the last words drawn.
  let offset = 0;
  const edge = (part: string, key: number) => {
    const start = offset;
    offset += part.length;
    if (start + part.length <= fadeFrom) return part;
    const cut = Math.max(0, fadeFrom - start);
    return <Text key={key}>{part.slice(0, cut)}<Text style={{ color: t.textMuted }}>{part.slice(cut)}</Text></Text>;
  };
  const runs = (line: string) =>
    inlineRuns(line).map((run, i) => (
      <Text key={i} style={run.bold ? { fontFamily: font.sansSemibold, color: t.textPrimary } : undefined}>
        {run.text.split(/((?:₱|PHP\s*)[+-]?\d[\d,]*(?:\.\d+)?)/g).map((part, j) =>
          /^(?:₱|PHP)/.test(part) ? <Text key={j} style={{ fontFamily: font.monoMedium, color: t.textPrimary }}>{edge(part, j)}</Text> : edge(part, j),
        )}
      </Text>
    ));

  return (
    <View style={{ gap: space.md }}>
      {blocks.map((block, i) =>
        block.kind === "p" ? (
          // Fin closes with its next step as a "Worth checking:" paragraph; set it apart, as web does.
          <View key={i} style={/^\s*(?:\*\*)?Worth checking\b/i.test(block.lines[0]!) ? { borderLeftWidth: 2, borderLeftColor: t.brandBorder, paddingLeft: space.md } : undefined}>
            <T selectable={selectable} style={i === 0 && block.lines.length === 1 && inlineRuns(block.lines[0]!).every((run) => run.bold) ? [base, { fontSize: typeScale.body, lineHeight: 22, color: t.textPrimary }] : base}>
              {block.lines.map((line, j) => (
                <Text key={j}>
                  {j > 0 ? "\n" : null}
                  {runs(line)}
                </Text>
              ))}
            </T>
          </View>
        ) : (
          <View key={i} style={{ gap: space.xs }}>
            {block.items.map((item, j) => (
              <View key={j} style={{ flexDirection: "row", gap: space.sm }}>
                <T style={base}>{block.kind === "ul" ? "•" : `${j + 1}.`}</T>
                <T selectable={selectable} style={[base, { flex: 1 }]}>{runs(item)}</T>
              </View>
            ))}
          </View>
        ),
      )}
    </View>
  );
}

/**
 * Everything the server resolved alongside a reply — the mobile twin of web's
 * AnswerExtras. Record links are records the server put in that message's
 * context, page links come from a fixed table (lib/chatLinks), and actions are
 * built by the server from the flag the chat was opened on; an action runs only
 * when pressed, through the same review endpoint the flag card uses.
 *
 * Actions show on the LATEST reply only. Follow-up questions are not drawn
 * here; the sheet shows the latest reply's in one row above the composer.
 */
export function ChatReplyExtras({
  metadata,
  latest,
  onLeave,
  scopeKey = "",
}: {
  metadata: ChatAnswerMetadata;
  latest: boolean;
  /** Closes the sheet before the app moves to another screen under it. */
  onLeave: () => void;
  scopeKey?: string;
}) {
  const t = useTheme();
  const { brand, ink } = t;
  const navigation = useNavigation<TabNavigation>();
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const openingRef = useRef<string | null>(null);
  const mounted = useRef(true);
  const currentScope = useRef({ key: scopeKey, generation: 0 });
  if (currentScope.current.key !== scopeKey) currentScope.current = { key: scopeKey, generation: currentScope.current.generation + 1 };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [linkError, setLinkError] = useState<string | null>(null);
  useEffect(() => {
    openingRef.current = null;
    setOpening(null);
    setLinkError(null);
    setSourcesOpen(false);
  }, [scopeKey]);

  async function openRecord(recordType: "expense" | "sales", id: number) {
    if (!mounted.current || openingRef.current !== null || !Number.isSafeInteger(id) || id < 1 || (recordType !== "expense" && recordType !== "sales")) return;
    const forScope = currentScope.current.generation;
    const referenceKey = `${recordType}-${id}`;
    const requestKey = `${forScope}:${referenceKey}`;
    openingRef.current = requestKey;
    haptics.tapped();
    setOpening(referenceKey);
    setLinkError(null);
    try {
      // EditRecord takes the whole record, so it is loaded first — through
      // the owner-scoped endpoint, which 404s anything that is not theirs.
      const record = await api.get<RecordItem>(recordPath(recordType, id));
      if (!mounted.current || currentScope.current.generation !== forScope) return;
      onLeave();
      openInTab(navigation, "Records", "EditRecord", { record });
    } catch {
      if (mounted.current && currentScope.current.generation === forScope) setLinkError("That record couldn't be opened. It may have been deleted.");
    } finally {
      if (openingRef.current === requestKey) openingRef.current = null;
      if (mounted.current && currentScope.current.generation === forScope) setOpening(null);
    }
  }

  function openPage(key: keyof typeof CHAT_PAGE_TARGETS, params?: Record<string, unknown>) {
    if (!mounted.current || !Object.hasOwn(CHAT_PAGE_TARGETS, key)) return;
    haptics.tapped();
    const target = CHAT_PAGE_TARGETS[key];
    onLeave();
    navigateToTabScreen(navigation, target, params ?? target.params);
  }

  const count = metadata.references.length;
  const sourcesLabel = `Based on ${count} ${count === 1 ? "record" : "records"}${metadata.period ? ` · ${metadata.period}` : ""}`;

  const chip = {
    minHeight: TAP_FLOOR,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: space.sm,
    paddingVertical: space.md,
  };

  return (
    <View style={{ gap: space.sm }}>
      {metadata.table ? <AnswerTableView table={metadata.table} /> : null}
      {metadata.basis ? <T variant="caption">{basisSentence(metadata.basis)}</T> : null}
      {metadata.period && metadata.references.length === 0 && !metadata.basis ? <T variant="caption">Based on records for {metadata.period}.</T> : null}
      {metadata.amountCheck === "trimmed" ? (
        <T variant="caption">Part of this answer was removed because it used a figure FinSight couldn't find in your records.</T>
      ) : null}
      {/* "How Fin got this": steps the server ran for this answer, built from what happened, not from the reply text. */}
      {metadata.trace && metadata.trace.length > 0 ? (
        <View style={{ gap: space.xs }}>
          <Pressable
            onPress={() => setTraceOpen((open) => !open)}
            accessibilityRole="button"
            accessibilityLabel="How Fin got this"
            accessibilityState={{ expanded: traceOpen }}
            style={{ minHeight: TAP_FLOOR, flexDirection: "row", alignItems: "center", gap: space.sm }}
          >
            <Ionicons name="git-branch-outline" size={17} color={t.textMuted} />
            <T variant="label" style={{ flex: 1, color: t.textSecondary }}>How Fin got this</T>
            <Ionicons name={traceOpen ? "chevron-down" : "chevron-forward"} size={16} color={t.textMuted} />
          </Pressable>
          {traceOpen ? metadata.trace.map((step, index) => (
            <T key={step} variant="caption">{`${index + 1}. ${step}`}</T>
          )) : null}
        </View>
      ) : null}
      {metadata.references.length > 0 ? (
      <View style={cardSurface(t, radius.lg)}>
        <Pressable
          onPress={() => setSourcesOpen((open) => !open)}
          accessibilityRole="button"
          accessibilityLabel={sourcesLabel}
          accessibilityState={{ expanded: sourcesOpen }}
          style={{ minHeight: TAP_FLOOR, flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm }}
        >
          <Ionicons name="receipt-outline" size={17} color={t.textMuted} />
          <T variant="label" style={{ flex: 1, color: t.textSecondary }}>{sourcesLabel}</T>
          <Ionicons name={sourcesOpen ? "chevron-down" : "chevron-forward"} size={16} color={t.textMuted} />
        </Pressable>
      {sourcesOpen ? <View style={{ borderTopWidth: 1, borderTopColor: t.border, paddingHorizontal: space.md }}>{metadata.references.map((reference) => (
        <Pressable
          key={`${reference.recordType}-${reference.id}`}
          onPress={() => void openRecord(reference.recordType, reference.id)}
          disabled={opening !== null}
          accessibilityRole="link"
          accessibilityLabel={`Open record ${reference.label}, ${formatMoney(reference.amount, { decimals: true })}, ${formatDueDate(reference.date)}`}
          accessibilityState={{ disabled: opening !== null, busy: opening === `${reference.recordType}-${reference.id}` }}
          style={[chip, { borderBottomWidth: 1, borderBottomColor: t.border }]}
        >
          <View style={{ flex: 1 }}>
            <T style={{ fontFamily: font.sansMedium, fontSize: typeScale.bodySm, color: ink[900] }}>
              {reference.label}
            </T>
            <T variant="caption">
              <Money value={reference.amount} decimals /> · {formatDueDate(reference.date)}
            </T>
          </View>
          <Ionicons name={opening === `${reference.recordType}-${reference.id}` ? "hourglass-outline" : "arrow-forward"} size={16} color={t.textMuted} />
        </Pressable>
      ))}</View> : null}
      </View>
      ) : null}
      {metadata.pages.map((page) => (
        <Pressable key={page.key} onPress={() => openPage(page.key)} accessibilityRole="link" accessibilityLabel={`Open ${page.label}`} style={chip}>
          <T style={{ fontFamily: font.sansMedium, fontSize: typeScale.label, color: t.brandText }}>Open {page.label}</T>
          <Ionicons name="arrow-forward" size={16} color={brand[700]} />
        </Pressable>
      ))}
      {linkError ? <ErrorNote>{linkError}</ErrorNote> : null}

      {latest && metadata.actions.length > 0 ? (
        <ActionRow
          key={scopeKey}
          actions={metadata.actions}
          onOpenSpendingImpact={(amount) => openPage("spending-impact", { plannedAmount: amount })}
          onOpenRecords={(action) => {
            haptics.tapped();
            onLeave();
            openInTab(navigation, "Records", "RecordsList", {
              type: action.recordType,
              dateFrom: action.dateFrom,
              dateTo: action.dateTo,
              ...(action.categoryId !== undefined ? { categoryId: action.categoryId } : {}),
              ...(action.keyword ? { keyword: action.keyword } : {}),
            });
          }}
          onPrefill={(recordType, description, amount) =>
            recordType === "sales"
              ? openPage("add-sales", { prefill: { description, amount } })
              : openPage("add-expense", { prefill: { description, vendor: "", categoryId: null, amount } })
          }
        />
      ) : null}

    </View>
  );
}


/**
 * The row under every reply: copy, rate, try another answer, and the
 * `‹ 2 / 3 ›` switcher when the latest question has more than one answer.
 * Icons only, like the chat apps owners already use; each one is named for a
 * screen reader.
 */
export function ReplyActions({ text, feedback, onRate, onRegenerate, atCap = false, version }: {
  text: string;
  feedback: "up" | "down" | null;
  onRate: (feedback: "up" | "down" | null) => void;
  /** Only on the newest reply, while nothing is being written. */
  onRegenerate?: () => void;
  /** This question already has the most answers the server keeps. */
  atCap?: boolean;
  /** Present only when the shown answer has siblings to switch between. */
  version?: { index: number; count: number; onPrevious: () => void; onNext: () => void };
}) {
  const t = useTheme();
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (copy === "idle") return;
    const timer = setTimeout(() => setCopy("idle"), 1600);
    return () => clearTimeout(timer);
  }, [copy]);
  const icon = (name: React.ComponentProps<typeof Ionicons>["name"], label: string, onPress: () => void, selected?: boolean, disabled = false, feel = haptics.tapped) => (
    <Pressable
      key={label}
      onPress={() => {
        feel();
        onPress();
      }}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? { disabled } : { selected, disabled }}
      style={({ pressed }) => ({ minWidth: TAP_FLOOR, minHeight: TAP_FLOOR, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.35 : pressed ? 0.6 : 1 })}
    >
      <Ionicons name={name} size={18} color={selected ? t.brandText : t.textMuted} />
    </Pressable>
  );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", marginLeft: -space.md }}>
      {version ? (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          {icon("chevron-back", "Previous answer", version.onPrevious, undefined, version.index <= 1)}
          <T variant="label" accessibilityLabel={`Answer ${version.index} of ${version.count}`} style={{ color: t.textSecondary, fontFamily: font.sansMedium, minWidth: space.xxl, textAlign: "center" }}>
            {version.index} / {version.count}
          </T>
          {icon("chevron-forward", "Next answer", version.onNext, undefined, version.index >= version.count)}
        </View>
      ) : null}
      {icon(copy === "copied" ? "checkmark" : "copy-outline", copy === "copied" ? "Copied" : "Copy answer", () => {
        void copyText(plainReply(text)).then((ok) => {
          setCopy(ok ? "copied" : "failed");
          AccessibilityInfo.announceForAccessibility(ok ? "Answer copied" : "Couldn't copy the answer");
        });
      })}
      {icon(feedback === "up" ? "thumbs-up" : "thumbs-up-outline", "Helpful", () => onRate(feedback === "up" ? null : "up"), feedback === "up")}
      {icon(feedback === "down" ? "thumbs-down" : "thumbs-down-outline", "Not helpful", () => onRate(feedback === "down" ? null : "down"), feedback === "down")}
      {onRegenerate && !atCap ? icon("refresh", "Try another answer", onRegenerate, undefined, false, haptics.pressed) : null}
      {atCap ? <T variant="caption" style={{ marginLeft: space.xs }}>Up to 5 answers per question</T> : null}
      {copy === "failed" ? <T variant="caption" style={{ marginLeft: space.xs }}>Couldn't copy</T> : null}
    </View>
  );
}

/** The server's ranked list: one row per month/week/category, a bar each, and the total. */
function AnswerTableView({ table }: { table: ChatAnswerTable }) {
  const t = useTheme();
  const largest = Math.max(...table.rows.map((row) => row.amount), 0);
  return (
    <View
      style={{ ...cardSurface(t, radius.lg), padding: space.md, gap: space.sm }}
    >
      <T variant="label" style={{ color: t.textSecondary }}>{table.title}</T>
      {table.rows.map((row) => (
        <View key={row.label} style={{ gap: space.xs }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
            <T style={{ flex: 1, fontSize: typeScale.bodySm, color: t.textPrimary }} numberOfLines={1}>
              {row.label}
              {row.note ? <Text style={{ color: t.textMuted }}> ({row.note})</Text> : null}
            </T>
            <T style={{ fontSize: typeScale.bodySm, color: t.textPrimary }}>
              <Money value={row.amount} decimals />
            </T>
          </View>
          <View style={{ height: 6, borderRadius: radius.full, backgroundColor: t.border, overflow: "hidden" }}>
            <View
              style={{
                height: 6,
                borderRadius: radius.full,
                backgroundColor: t.brand[500],
                width: `${largest > 0 ? Math.max(2, (row.amount / largest) * 100) : 0}%`,
              }}
            />
          </View>
        </View>
      ))}
      <View style={{ flexDirection: "row", borderTopWidth: 1, borderTopColor: t.border, paddingTop: space.sm }}>
        <T variant="label" style={{ flex: 1, color: t.textSecondary }}>Total</T>
        <T variant="label" style={{ color: t.textPrimary }}>
          <Money value={table.total} decimals />
        </T>
      </View>
    </View>
  );
}

function ActionRow({
  actions,
  onOpenSpendingImpact,
  onOpenRecords,
  onPrefill,
}: {
  actions: ChatAction[];
  onOpenSpendingImpact: (amount: number) => void;
  onOpenRecords: (action: Extract<ChatAction, { kind: "open-records" }>) => void;
  onPrefill: (recordType: "expense" | "sales", description: string, amount: number) => void;
}) {
  const t = useTheme();
  const { selected } = useBusinessProfiles();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function run(action: ChatAction) {
    if (!mounted.current || busyRef.current) return;
    if (action.kind === "open-spending-impact") {
      if (!Number.isFinite(action.amount) || action.amount < 0) return;
      onOpenSpendingImpact(action.amount);
      return;
    }
    if (action.kind === "open-records") {
      const day = /^\d{4}-\d{2}-\d{2}$/;
      if (!day.test(action.dateFrom) || !day.test(action.dateTo) || (action.recordType !== "expense" && action.recordType !== "sales")) return;
      onOpenRecords(action);
      return;
    }
    if (action.kind === "prefill-record") {
      // Opens the normal form filled in; nothing is saved until the owner saves it there.
      if (!Number.isFinite(action.amount) || action.amount <= 0 || (action.recordType !== "expense" && action.recordType !== "sales")) return;
      onPrefill(action.recordType, String(action.description ?? ""), action.amount);
      return;
    }
    const watching = action.kind === "watch-recurring-pattern";
    if (action.kind === "watch-recurring-pattern") {
      if (!selected || !Number.isSafeInteger(action.patternId) || action.patternId < 1) return;
    } else if (action.kind !== "review-finding" || !Number.isSafeInteger(action.findingId) || action.findingId < 1) {
      return; // an action kind this build does not know
    }
    busyRef.current = true;
    haptics.pressed();
    setBusy(action.label);
    setError(null);
    try {
      if (action.kind === "watch-recurring-pattern") {
        await api.post(`/insights/recurring-patterns/${action.patternId}/confirm`, undefined, { cacheScope: { businessProfileId: selected!.id } });
      } else if (action.kind === "review-finding") {
        await api.patch(`/insights/findings/${action.findingId}/review`, {
          status: action.status,
          feedback: action.feedback,
        });
      }
      if (!mounted.current) return;
      haptics.committed();
      setDone(watching ? `${action.label}. It is now on your Payment calendar.` : `${action.label}. This flag has left your review list.`);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error && err.message ? err.message : "That didn't save. Please try again.");
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  if (done) {
    return (
      <T variant="caption" style={{ color: t.brand[700] }}>
        Saved: {done}
      </T>
    );
  }
  return (
    <View style={{ gap: space.sm }}>
      {actions.map((action) => (
        <Button
          key={action.label}
          title={busy === action.label ? "Saving…" : action.label}
          variant="secondary"
          disabled={busy !== null}
          onPress={() => void run(action)}
        />
      ))}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
    </View>
  );
}
