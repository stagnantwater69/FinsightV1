import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/supabase", () => ({
  API_BASE_URL: "http://localhost:4000/api/v1",
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));

const { api } = await import("../src/lib/api");
const { onPlanLimit, reminderStage, usageWarning } = await import("../src/lib/planLimit");


it("warns from 80% and marks exhausted or downgraded allowances", () => {
  expect(usageWarning(27, 35)).toBeNull();
  expect(usageWarning(28, 35)).toBe("Almost at limit");
  expect(usageWarning(34, 35)).toBe("Almost at limit");
  expect(usageWarning(35, 35)).toBe("Limit reached");
  expect(usageWarning(35, 10)).toBe("Limit reached");
});

function reply(status: number, body: unknown) {
  return { ok: false, status, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response;
}

const limit = { feature: "RECEIPT_SCAN", plan: "FREE", limit: 15, used: 15, resetsAt: "2027-01-01T00:00:00+08:00" };

/** UpgradePrompt only opens if api.ts announces the 402; nothing else should. */
describe("plan limit announcement", () => {
  const original = globalThis.fetch;
  const heard = vi.fn();
  let stop: () => void;
  beforeEach(() => {
    globalThis.fetch = vi.fn();
    stop = onPlanLimit(heard);
  });
  afterEach(() => {
    globalThis.fetch = original;
    stop();
    heard.mockReset();
  });

  it("announces a 402 PLAN_LIMIT_REACHED with its limit", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(reply(402, { error: "This month's receipt scans are used up.", code: "PLAN_LIMIT_REACHED", limit }));
    const err = await api.get("/subscription").then(() => null, (e: unknown) => e);
    expect((err as { status: number }).status).toBe(402);
    expect(heard).toHaveBeenCalledWith(limit);
  });

  it("announces it from a receipt upload too, which does not go through fetch", async () => {
    const original = globalThis.XMLHttpRequest;
    class FakeXhr {
      status = 0;
      responseText = "";
      timeout = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      getResponseHeader() { return null; }
      abort() {}
      send() {
        this.status = 402;
        this.responseText = JSON.stringify({ error: "This month's receipt scans are used up.", code: "PLAN_LIMIT_REACHED", limit });
        queueMicrotask(() => this.onload?.());
      }
    }
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
    try {
      const err = await api.upload("/receipts/scan", new FormData()).then(() => null, (e: unknown) => e);
      expect((err as { status: number }).status).toBe(402);
      expect(heard).toHaveBeenCalledWith(limit);
    } finally {
      globalThis.XMLHttpRequest = original;
    }
  });

  it("stays quiet for other errors, including a 402 without the code", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(reply(402, { error: "Payment required" }));
    await api.get("/subscription").catch(() => undefined);
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(reply(409, { error: "Conflict", code: "PLAN_LIMIT_REACHED", limit }));
    await api.get("/subscription").catch(() => undefined);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("Pro reminder stage", () => {
  const end = Date.parse("2026-12-20T00:00:00Z");
  const day = 86_400_000;
  const iso = new Date(end).toISOString();
  it("starts 7 days out, turns final 1 day out, and stops at the end, like web", () => {
    expect(reminderStage(iso, end - 8 * day)).toBeNull();
    expect(reminderStage(iso, end - 7 * day)).toBe("first");
    expect(reminderStage(iso, end - day)).toBe("last");
    expect(reminderStage(iso, end)).toBeNull();
    expect(reminderStage(null, end)).toBeNull();
  });
});
