import { describe, expect, it } from "vitest";
import { TAGLISH_PAIRS } from "../../scripts/demo-ai-checks";
import { extractQuestionPeriod } from "../../src/lib/questionPeriod";

describe("English and Taglish questions in the defence demo", () => {
  const today = new Date(Date.UTC(2026, 11, 8));

  it.each(TAGLISH_PAIRS)("reads %j and its Taglish pair as the same period", (english, taglish) => {
    const a = extractQuestionPeriod(english, today);
    expect(a, english).not.toBeNull();
    expect(extractQuestionPeriod(taglish, today)).toEqual(a);
  });
});
