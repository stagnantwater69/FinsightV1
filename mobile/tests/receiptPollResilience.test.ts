import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/supabase", () => ({
  API_BASE_URL: "http://localhost:4000/api/v1",
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));

const { pollUntilRead, ReceiptReadFailure, SCAN_POLL_MAX_ATTEMPTS, scanPollDelayMs } = await import(
  "../src/screens/records/scanReceipt/helpers"
);
import type { ReceiptScanResult } from "../src/screens/records/scanReceipt/types";

const POLL_INTERVAL_MS = 1500;

function scan(overrides: Partial<ReceiptScanResult> = {}): ReceiptScanResult {
  return {
    id: 7,
    businessProfileId: 1,
    receiptBatchId: null,
    receiptOrdinal: null,
    scanRevision: 0,
    extractedDate: null,
    extractedVendor: null,
    extractedDescription: null,
    extractedAmount: null,
    confirmationStatus: "Pending",
    processingStatus: "Processing",
    items: [],
    ...overrides,
  };
}

function answer(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/** Queues one fetch answer per poll, in order. */
function replies(queue: Response[]) {
  const stub = vi.fn(async () => queue.shift() ?? answer(200, scan()));
  globalThis.fetch = stub as unknown as typeof fetch;
  return stub;
}

function watch<T>(promise: Promise<T>) {
  const state = { settled: false, value: undefined as unknown };
  const done = promise.then(
    (value) => { state.settled = true; state.value = value; },
    (err) => { state.settled = true; state.value = err; },
  );
  return { state, done };
}

describe("pollUntilRead survives a transient failure", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); globalThis.fetch = originalFetch; });

  it("keeps waiting after two dropped polls and returns the finished scan", async () => {
    replies([
      answer(500, { error: "Internal server error" }),
      answer(503, { error: "FinSight can't reach its database right now." }),
      answer(200, scan({ processingStatus: "Complete" })),
    ]);

    const watched = watch(pollUntilRead(scan()));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    await watched.done;

    expect((watched.state.value as ReceiptScanResult).processingStatus).toBe("Complete");
  });

  it("says it is reconnecting while polls fail and stops once one answers", async () => {
    replies([
      answer(503, { error: "FinSight can't reach its database right now." }),
      answer(200, scan()),
      answer(200, scan({ processingStatus: "Complete" })),
    ]);
    const states: boolean[] = [];

    const watched = watch(pollUntilRead(scan(), undefined, (reconnecting) => states.push(reconnecting)));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4);
    await watched.done;

    expect(states).toEqual([true, false]);
  });

  it("gives up on a status check that hangs after 15 s, not the 90 s default", async () => {
    let calls = 0;
    globalThis.fetch = vi.fn((_url: unknown, init?: RequestInit) => {
      calls += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    }) as unknown as typeof fetch;

    const watched = watch(pollUntilRead(scan()));
    // First check at 0.5 s, times out at 15 s, next check 1.5 s later.
    await vi.advanceTimersByTimeAsync(500 + 15_000 + 1500 + 100);

    expect(calls).toBe(2);
    watched.done.catch(() => undefined);
  });

  it("gives up once three polls in a row fail", async () => {
    replies([
      answer(500, { error: "Internal server error" }),
      answer(500, { error: "Internal server error" }),
      answer(500, { error: "Internal server error" }),
      answer(200, scan({ processingStatus: "Complete" })),
    ]);

    const watched = watch(pollUntilRead(scan()));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 4);
    await watched.done;

    expect((watched.state.value as { status: number }).status).toBe(500);
  });

  it("resets the tolerance after a poll that answers", async () => {
    replies([
      answer(500, { error: "Internal server error" }),
      answer(500, { error: "Internal server error" }),
      answer(200, scan()),
      answer(500, { error: "Internal server error" }),
      answer(500, { error: "Internal server error" }),
      answer(200, scan({ processingStatus: "Complete" })),
    ]);

    const watched = watch(pollUntilRead(scan()));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 6);
    await watched.done;

    expect((watched.state.value as ReceiptScanResult).processingStatus).toBe("Complete");
  });

  it("does not retry an answer that will not change: a 404", async () => {
    replies([answer(404, { error: "Receipt not found" })]);

    const watched = watch(pollUntilRead(scan()));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    await watched.done;

    expect((watched.state.value as { status: number }).status).toBe(404);
  });

  it("ends on a Failed status without spending a retry", async () => {
    const stub = replies([answer(200, scan({ processingStatus: "Failed", processingError: "Nothing readable." }))]);

    const watched = watch(pollUntilRead(scan()));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3);
    await watched.done;

    expect(watched.state.value).toBeInstanceOf(ReceiptReadFailure);
    expect((watched.state.value as { kind: string }).kind).toBe("failed");
    expect(stub).toHaveBeenCalledTimes(1);
  });
});

describe("the first polls come sooner than the steady interval", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); globalThis.fetch = originalFetch; });

  it("sees a scan that finished in the first second without waiting the full interval", async () => {
    const stub = replies([answer(200, scan({ processingStatus: "Complete" }))]);

    const watched = watch(pollUntilRead(scan()));
    await vi.advanceTimersByTimeAsync(scanPollDelayMs(0));
    await watched.done;

    expect(scanPollDelayMs(0)).toBeLessThan(POLL_INTERVAL_MS);
    expect(stub).toHaveBeenCalledTimes(1);
    expect((watched.state.value as ReceiptScanResult).processingStatus).toBe("Complete");
  });

  it("settles on the steady interval once the early polls are spent", () => {
    expect(scanPollDelayMs(50)).toBe(POLL_INTERVAL_MS);
  });

  it("waits the full interval after a failed poll, so a brief outage is still tolerated", async () => {
    const stub = replies([
      answer(503, { error: "FinSight can't reach its database right now." }),
      answer(200, scan({ processingStatus: "Complete" })),
    ]);

    const watched = watch(pollUntilRead(scan()));
    await vi.advanceTimersByTimeAsync(scanPollDelayMs(0));
    expect(stub).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS - 1);
    expect(stub).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await watched.done;

    expect((watched.state.value as ReceiptScanResult).processingStatus).toBe("Complete");
  });
});

describe("the poll's ceiling counts polls, not wall-clock time", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); globalThis.fetch = originalFetch; });

  /*
   * A backgrounded phone suspends timers while its clock keeps running, which
   * is what setSystemTime reproduces here: four minutes pass without a single
   * poll firing. Real backgrounding, and whether the OS suspends this app at
   * all, still needs physical-device verification.
   */
  it("still reports a scan that finishes after the clock jumped past three minutes", async () => {
    replies([
      answer(200, scan()),
      answer(200, scan()),
      answer(200, scan({ processingStatus: "Complete" })),
    ]);

    const watched = watch(pollUntilRead(scan()));
    await vi.advanceTimersByTimeAsync(scanPollDelayMs(0));
    expect(watched.state.settled).toBe(false);

    vi.setSystemTime(Date.now() + 4 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(scanPollDelayMs(1));
    expect(watched.state.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(scanPollDelayMs(2));
    await watched.done;

    expect((watched.state.value as ReceiptScanResult).processingStatus).toBe("Complete");
  });

  it("still ends a read that never finishes, after the full run of polls", async () => {
    globalThis.fetch = vi.fn(async () => answer(200, scan())) as unknown as typeof fetch;

    const watched = watch(pollUntilRead(scan()));
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * (SCAN_POLL_MAX_ATTEMPTS + 1));
    await watched.done;

    expect((watched.state.value as { kind: string }).kind).toBe("timeout");
  });
});

describe("an aborted poll stops immediately and leaves no timer running", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); globalThis.fetch = originalFetch; });

  it("does not sit out the rest of the interval it was waiting on", async () => {
    replies([answer(200, scan())]);
    const controller = new AbortController();

    const watched = watch(pollUntilRead(scan(), controller.signal));
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(watched.state.settled).toBe(true);
    await watched.done;
    expect((watched.state.value as Error).message).toBe("Receipt processing paused.");
    expect(vi.getTimerCount()).toBe(0);
  });
});
