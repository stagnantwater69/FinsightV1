import { describe, expect, it } from "vitest";
import { REVEAL_MAX_MS, REVEAL_TICK_MS, revealPrefix, wordEnds, wordsPerTick } from "../src/lib/chatReveal";

describe("answer reveal pacing", () => {
  it("never splits a figure and keeps a list marker with its first word", () => {
    const text = "You spent ₱11,000.50 on stock.\n- **Rent** went up\n2. Sales held";
    const ends = wordEnds(text);
    const prefixes = ends.map((_, i) => revealPrefix(text, ends, i + 1));
    expect(prefixes).toContain("You spent ₱11,000.50");
    expect(prefixes.some((prefix) => /₱11,0?$|₱11,000\.$/.test(prefix))).toBe(false);
    expect(prefixes.some((prefix) => prefix.endsWith("\n-") || prefix.endsWith("\n2."))).toBe(false);
  });

  it("closes a bold run cut part-way so asterisks never show", () => {
    const text = "**Stock is** your largest expense.";
    const ends = wordEnds(text);
    expect(revealPrefix(text, ends, 1)).toBe("**Stock**");
    expect(revealPrefix(text, ends, 2)).toBe("**Stock is**");
    expect(revealPrefix(text, ends, ends.length)).toBe(text);
  });

  it("takes at most 1.5 seconds however long the answer is", () => {
    for (const words of [1, 40, 75, 400, 2000]) {
      const ticks = Math.ceil(words / wordsPerTick(words));
      expect(ticks * REVEAL_TICK_MS).toBeLessThanOrEqual(REVEAL_MAX_MS);
    }
    // A short answer still reads at about 50 words a second.
    const shortMs = Math.ceil(40 / wordsPerTick(40)) * REVEAL_TICK_MS;
    expect(shortMs).toBeGreaterThanOrEqual(600);
    expect(shortMs).toBeLessThanOrEqual(800);
  });
});
