import { afterEach, describe, expect, it, vi } from "vitest";

const mockEnv = vi.hoisted(() => ({
  GOOGLE_GEMINI_API_KEY: "paid-key",
  GOOGLE_GEMINI_FALLBACK_API_KEY: "free-key",
}));
vi.mock("../../src/config/env", () => ({ env: mockEnv }));
vi.mock("../../src/config/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const { postToGemini } = await import("../../src/services/ai.service");

function keysSent(statuses: number[]) {
  const keys: string[] = [];
  vi.stubGlobal("fetch", (_url: unknown, init: RequestInit) => {
    keys.push((init.headers as Record<string, string>)["x-goog-api-key"] ?? "");
    return Promise.resolve(new Response("{}", { status: statuses[keys.length - 1] ?? 200 }));
  });
  return keys;
}

afterEach(() => {
  vi.unstubAllGlobals();
  mockEnv.GOOGLE_GEMINI_FALLBACK_API_KEY = "free-key";
});

describe("postToGemini", () => {
  it("uses only the main key when it answers", async () => {
    const keys = keysSent([200]);
    expect((await postToGemini("{}", 1000)).status).toBe(200);
    expect(keys).toEqual(["paid-key"]);
  });

  it.each([429, 503])("retries once with the fallback key after %i", async (status) => {
    const keys = keysSent([status, 200]);
    expect((await postToGemini("{}", 1000)).status).toBe(200);
    expect(keys).toEqual(["paid-key", "free-key"]);
  });

  it("does not retry a 400, or when no fallback key is set", async () => {
    let keys = keysSent([400]);
    expect((await postToGemini("{}", 1000)).status).toBe(400);
    expect(keys).toEqual(["paid-key"]);

    mockEnv.GOOGLE_GEMINI_FALLBACK_API_KEY = "";
    keys = keysSent([429]);
    expect((await postToGemini("{}", 1000)).status).toBe(429);
    expect(keys).toEqual(["paid-key"]);
  });
});
