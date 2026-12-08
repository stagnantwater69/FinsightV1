import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "../../lib/useReducedMotion";

/**
 * The small slice of Markdown Fin is told to write: paragraphs, `- ` and `1. `
 * lists, and **bold**. Replies used to render as plain text, so an answer that
 * used a list arrived with its asterisks showing.
 *
 * Built from React elements, never from an HTML string — model output is
 * untrusted text, and nothing in it can become markup. Anything outside this
 * slice (headings, links, tables) simply shows as the characters it is.
 */

type Block = { kind: "p"; lines: string[] } | { kind: "ul" | "ol"; items: string[] };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

function parseChatBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const bullet = line.match(BULLET);
    const numbered = bullet ? null : line.match(NUMBERED);
    const last = blocks.at(-1);
    if (bullet || numbered) {
      const kind = bullet ? "ul" : "ol";
      const item = (bullet ?? numbered)![1]!;
      if (last && last.kind === kind) last.items.push(item);
      else blocks.push({ kind, items: [item] });
    } else if (line.trim() === "") {
      // A blank line ends whatever was open; the next text starts fresh.
      if (last && last.kind === "p" && last.lines.length > 0) blocks.push({ kind: "p", lines: [] });
    } else if (last && last.kind === "p") {
      last.lines.push(line);
    } else {
      blocks.push({ kind: "p", lines: [line] });
    }
  }
  return blocks.filter((b) => (b.kind === "p" ? b.lines.length > 0 : b.items.length > 0));
}

const isBold = (part: string) => part.startsWith("**") && part.endsWith("**") && part.length > 4;
const inlineParts = (text: string) => text.split(/(\*\*[^*\n]+\*\*)/g).filter((part) => part !== "");
const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Words as the reveal counts them: after parsing, so list markers and `**` never count. */
function countChatWords(text: string): number {
  let count = 0;
  for (const block of parseChatBlocks(text)) {
    for (const line of block.kind === "p" ? block.lines : block.items) {
      for (const part of inlineParts(line)) count += wordsOf(isBold(part) ? part.slice(2, -2) : part);
    }
  }
  return count;
}

type Reveal = { shown: number; next: number };

/**
 * Mid-reveal every word is already in the DOM, so lists, bold and line breaks
 * are final from the first frame and a screen reader reads the whole answer.
 * Words past `shown` are transparent and fade in as the count passes them.
 */
function revealWords(text: string, reveal: Reveal | undefined): ReactNode {
  if (!reveal) return text;
  return text.split(/(\s+)/).map((piece, i) => {
    if (piece === "" || /^\s+$/.test(piece)) return piece;
    const index = reveal.next++;
    return (
      <span key={i} className={`transition-opacity duration-300 ${index < reveal.shown ? "opacity-100" : "opacity-0"}`}>
        {piece}
      </span>
    );
  });
}

/** `**bold**` only. An unmatched pair of asterisks is left as typed. */
function renderInline(text: string, reveal?: Reveal): ReactNode[] {
  return inlineParts(text).map((part, i) =>
    isBold(part) ? (
      <strong key={i} className="font-semibold text-ink-900">
        {revealWords(part.slice(2, -2), reveal)}
      </strong>
    ) : reveal ? (
      <span key={i}>{revealWords(part, reveal)}</span>
    ) : (
      part
    ),
  );
}

/** `shown`, when set, is how many words of a revealing answer are visible. */
export function ChatMarkdown({ text, shown }: { text: string; shown?: number }) {
  const blocks = parseChatBlocks(text);
  const reveal = shown === undefined ? undefined : { shown, next: 0 };
  return (
    <div className="flex flex-col gap-2">
      {blocks.map((block, i) => {
        if (block.kind === "p") {
          // Fin is asked to close with the next step as its own "Worth checking:" paragraph; set it apart so it isn't lost in the explanation.
          const nextStep = /^\s*(?:\*\*)?Worth checking\b/i.test(block.lines[0]!);
          return (
            <p key={i} className={`whitespace-pre-wrap ${nextStep ? "mt-1 border-l-2 border-edge-brand pl-3 text-ink-800" : ""}`}>
              {block.lines.map((line, j) => (
                <span key={j}>
                  {j > 0 ? "\n" : null}
                  {renderInline(line, reveal)}
                </span>
              ))}
            </p>
          );
        }
        const List = block.kind === "ul" ? "ul" : "ol";
        return (
          <List key={i} className={`flex flex-col gap-1 pl-5 ${block.kind === "ul" ? "list-disc" : "list-decimal"}`}>
            {block.items.map((item, j) => (
              <li key={j}>{renderInline(item, reveal)}</li>
            ))}
          </List>
        );
      })}
    </div>
  );
}

/** About 50 words a second, but never longer than 1.5s however long the answer is. */
const WORDS_PER_SECOND = 50;
const MAX_REVEAL_MS = 1500;
/** Lets the last words finish their fade before the extras arrive. */
const SETTLE_MS = 250;

/**
 * A newly arrived answer, shown word by word. The answer is already complete,
 * so this is presentation only: the full text is in the DOM from the first
 * frame (see `shown` above), clicking shows the rest at once, and reduced
 * motion skips straight to `onDone`.
 */
export function RevealingAnswer({ text, onDone }: { text: string; onDone: () => void }) {
  const reduced = useReducedMotion();
  const total = useMemo(() => countChatWords(text), [text]);
  const [shown, setShown] = useState(0);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    if (reduced || total === 0) {
      doneRef.current();
      return;
    }
    const duration = Math.min((total / WORDS_PER_SECOND) * 1000, MAX_REVEAL_MS);
    const start = performance.now();
    let settle: number | undefined;
    let frame = requestAnimationFrame(function tick(now) {
      const next = Math.min(total, Math.ceil(((now - start) / duration) * total));
      setShown(next);
      if (next < total) frame = requestAnimationFrame(tick);
      else settle = window.setTimeout(() => doneRef.current(), SETTLE_MS);
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
    };
  }, [reduced, total]);

  return (
    // A shortcut, not the only way to the end: the reveal finishes by itself within 1.5s.
    <div onClick={() => doneRef.current()} className="cursor-pointer">
      <ChatMarkdown text={text} shown={reduced ? undefined : shown} />
    </div>
  );
}
