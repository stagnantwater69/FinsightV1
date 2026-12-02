import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * "Try another answer" re-asks the same question against the same CONTEXT. At the
 * send temperature that often returned the same answer, so a regenerate carries the
 * earlier answers and a higher temperature. A plain send must not change at all.
 * Answer quality is the ai-quality rubric's job; this checks only what is sent.
 */

vi.mock("../../src/config/env", () => ({ env: { GOOGLE_GEMINI_API_KEY: "test-gemini-key", OPENROUTER_API_KEY: "test-openrouter-key" } }));
vi.mock("../../src/config/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

const { askFinSight } = await import("../../src/services/ai.service");
const { groundAnswer } = await import("../../src/services/aiAnswer.service");

type Body = Record<string, any>;

function captureBodies(geminiOk: boolean) {
  const bodies: Body[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    if (url.includes("generativelanguage") && !geminiOk) return { ok: false, status: 503, text: async () => "down", json: async () => ({}) };
    return {
      ok: true,
      json: async () => ({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Fine." }] } }],
        choices: [{ message: { content: "Fine." } }],
      }),
    };
  }));
  return bodies;
}

const geminiUserText = (body: Body | undefined) => body?.contents.at(-1).parts[0].text as string;
const openRouterUserText = (body: Body | undefined) => body?.messages.at(-1).content as string;

afterEach(() => vi.unstubAllGlobals());

describe("Ask FinSight regenerate", () => {
  it("leaves a plain send's prompt and temperature exactly as before", async () => {
    const bodies = captureBodies(false);
    await askFinSight({ context: "CTX", question: "Q?" });
    expect(geminiUserText(bodies[0])).toBe("CONTEXT:\nCTX\n\nQUESTION:\nQ?");
    expect(bodies[0]?.generationConfig.temperature).toBe(0.5);
    expect(openRouterUserText(bodies[1])).toBe("CONTEXT:\nCTX\n\nQUESTION:\nQ?");
    expect(bodies[1]?.temperature).toBe(0.5);
  });

  it("sends the earlier answers and a higher temperature to Gemini and the fallback", async () => {
    const bodies = captureBodies(false);
    await askFinSight({ context: "CTX", question: "Q?", regenerate: { previousAnswers: ["First answer.", "Second answer."] } });
    for (const [text, temperature] of [
      [geminiUserText(bodies[0]), bodies[0]?.generationConfig.temperature],
      [openRouterUserText(bodies[1]), bodies[1]?.temperature],
    ]) {
      expect(text.startsWith("CONTEXT:\nCTX\n\nQUESTION:\nQ?\n\nANOTHER ANSWER:\n")).toBe(true);
      expect(text).toContain("only from CONTEXT");
      expect(text).toContain("Answer 1:\nFirst answer.\n\nAnswer 2:\nSecond answer.");
      expect(temperature).toBe(0.8);
    }
  });

  it("keeps the last five earlier answers and shortens long ones", async () => {
    const bodies = captureBodies(true);
    const previousAnswers = ["old", "a2", "a3", "a4", "a5", "x".repeat(2000)];
    await askFinSight({ context: "CTX", question: "Q?", regenerate: { previousAnswers } });
    const text = geminiUserText(bodies[0]);
    expect(text).not.toContain("old");
    expect(text).toContain(`Answer 5:\n${"x".repeat(800)}…`);
    expect(text).not.toContain("x".repeat(801));
  });

  it("is passed through groundAnswer", async () => {
    const ask = vi.fn(async () => ({ answer: "Fine.", provider: "gemini" as const }));
    const regenerate = { previousAnswers: ["First answer."] };
    await groundAnswer(ask, { context: "CTX", question: "Q?", references: new Map(), regenerate });
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ regenerate }));
  });
});
