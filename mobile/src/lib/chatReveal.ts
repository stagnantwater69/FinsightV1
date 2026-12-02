/**
 * Client-side reveal of an answer that has already arrived whole.
 *
 * The server does not stream, so this only paces what is drawn. It splits on
 * words, never inside one, so a figure like ₱11,000 appears in one piece, and a
 * list marker travels with its first word so a bullet never shows alone.
 */

/** A word, with a list marker at the start of a line kept on its first word. */
const WORD = /(?:^[ \t]*(?:[-*•]|\d+[.)])[ \t]+)?\S+/gm;

/** Words per second, and the longest any reveal may take however long the answer. */
export const REVEAL_WORDS_PER_SECOND = 50;
export const REVEAL_MAX_MS = 1500;
export const REVEAL_TICK_MS = 50;

/** Where each word ends in `text`, in order. */
export function wordEnds(text: string): number[] {
  return [...text.matchAll(WORD)].map((match) => match.index + match[0].length);
}

/** Words to add on each tick so the whole answer lands within REVEAL_MAX_MS. */
export function wordsPerTick(words: number): number {
  const duration = Math.min(REVEAL_MAX_MS, (words / REVEAL_WORDS_PER_SECOND) * 1000);
  const ticks = Math.max(1, Math.round(duration / REVEAL_TICK_MS));
  return Math.max(1, Math.ceil(words / ticks));
}

/**
 * The first `count` words of `text`, safe to render as Markdown: a bold run cut
 * part-way on the last line is closed, so `**Stock` never shows its asterisks.
 */
export function revealPrefix(text: string, ends: number[], count: number): string {
  if (count >= ends.length) return text;
  const prefix = text.slice(0, count > 0 ? ends[count - 1] : 0);
  const lastLine = prefix.slice(prefix.lastIndexOf("\n") + 1);
  return (lastLine.match(/\*\*/g)?.length ?? 0) % 2 === 1 ? `${prefix}**` : prefix;
}
