import { describe, expect, it } from "vitest";
import { questionPeriodFromSelection } from "../../src/lib/questionPeriod";

describe("questionPeriodFromSelection", () => {
  it("describes each page selection the way the chat names periods", () => {
    expect(questionPeriodFromSelection({ kind: "week" })).toEqual({ selection: { kind: "week" }, label: "this week" });
    expect(questionPeriodFromSelection({ kind: "all" })).toEqual({ selection: { kind: "all" }, label: "all time" });
    expect(questionPeriodFromSelection({ kind: "month", month: "2026-03" })).toEqual({
      selection: { kind: "month", month: "2026-03" },
      label: "March 2026",
    });
    expect(questionPeriodFromSelection({ kind: "rolling", days: 1 }).label).toBe("the last 1 day");
  });
});
