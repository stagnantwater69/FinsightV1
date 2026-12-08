import React from "react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react-native";
import type { Profile } from "../../src/lib/types";
import * as fixtures from "./support/fixtures";

const getSession = vi.fn();
const signOut = vi.fn();
let authEvent: ((event: string) => void) | null = null;
vi.mock("../../src/lib/supabase", () => ({
  API_BASE_URL: "http://localhost:4000/api/v1",
  supabase: { auth: {
    getSession, signOut,
    refreshSession: vi.fn(),
    setSession: vi.fn(async () => ({ error: null })),
    onAuthStateChange: vi.fn((callback: (event: string) => void) => {
      authEvent = callback;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    }),
  } },
}));
vi.mock("../../src/lib/receiptScannerCache", () => ({ clearReceiptScannerCache: vi.fn(async () => 0) }));
const { AuthProvider, useAuth } = await import("../../src/context/AuthContext");
const { BusinessProfileProvider, useBusinessProfiles } = await import("../../src/context/BusinessProfileContext");

const account: Profile = {
  id: 1, firstName: "Synthetic", middleName: null, lastName: "Owner", email: "owner@example.test",
  phoneNumber: null, avatarUrl: null, status: "ACTIVE", createdAt: "2026-01-01T00:00:00.000Z",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function reply(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body } as Response;
}
function BusinessProbe() {
  const business = useBusinessProfiles();
  return <Text>{business.selected?.name ?? (business.loading ? "Loading businesses" : "No business")}</Text>;
}
function AccountProbe() {
  const auth = useAuth();
  return auth.profile
    ? <BusinessProfileProvider><BusinessProbe /></BusinessProfileProvider>
    : <Text>{auth.loading ? "Restoring account" : "Signed out"}</Text>;
}

const originalFetch = globalThis.fetch;
beforeEach(() => {
  authEvent = null;
  getSession.mockReset().mockResolvedValue({ data: { session: { access_token: "synthetic-account" } }, error: null });
  signOut.mockReset().mockResolvedValue({ error: null });
});
afterEach(async () => { await cleanup(); globalThis.fetch = originalFetch; });

describe("auth bootstrap through the real mobile transport", () => {
  it.each(["profile first", "businesses first"])("keeps the parallel business handoff when %s", async (order) => {
    const me = deferred<Response>();
    const businesses = deferred<Response>();
    globalThis.fetch = vi.fn((url: string | URL | Request) => {
      if (String(url).endsWith("/auth/me")) return me.promise;
      if (String(url).endsWith("/business-profiles")) return businesses.promise;
      if (String(url).includes("/records/categories")) return Promise.resolve(reply(fixtures.categories));
      throw new Error(`Unexpected local request ${String(url)}`);
    }) as typeof fetch;
    const q = await render(<AuthProvider><AccountProbe /></AuthProvider>);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    if (order === "profile first") {
      await act(() => me.resolve(reply(account)));
      await waitFor(() => expect(q.getByText("Loading businesses")).toBeTruthy());
      await act(() => businesses.resolve(reply([fixtures.businessProfile])));
    } else {
      await act(() => businesses.resolve(reply([fixtures.businessProfile])));
      expect(q.getByText("Restoring account")).toBeTruthy();
      await act(() => me.resolve(reply(account)));
    }
    await waitFor(() => expect(q.getByText(fixtures.businessProfile.name)).toBeTruthy());
    expect(vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).endsWith("/business-profiles"))).toHaveLength(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("drops both late bootstrap results after signout", async () => {
    const me = deferred<Response>();
    const businesses = deferred<Response>();
    globalThis.fetch = vi.fn((url: string | URL | Request) => String(url).endsWith("/auth/me") ? me.promise : businesses.promise) as typeof fetch;
    const q = await render(<AuthProvider><AccountProbe /></AuthProvider>);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
    await act(() => { authEvent?.("SIGNED_OUT"); me.resolve(reply(account)); businesses.resolve(reply([fixtures.businessProfile])); });
    await waitFor(() => expect(q.getByText("Signed out")).toBeTruthy());
    expect(q.queryByText(fixtures.businessProfile.name)).toBeNull();
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("shows Login instead of hanging when reading the stored session stalls", async () => {
    vi.useFakeTimers();
    try {
      getSession.mockReset().mockReturnValue(new Promise(() => undefined));
      globalThis.fetch = vi.fn() as unknown as typeof fetch;
      const q = await render(<AuthProvider><AccountProbe /></AuthProvider>);
      expect(q.getByText("Restoring account")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(10_001); });
      expect(q.getByText("Signed out")).toBeTruthy();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  describe("retrying /auth/me on a cold start", () => {
    const unavailable = () => ({ ok: false, status: 503, text: async () => "{}", json: async () => ({}) }) as Response;
    const fetchWith = (me: () => Promise<Response>) => vi.fn((url: string | URL | Request) => {
      if (String(url).endsWith("/auth/me")) return me();
      if (String(url).endsWith("/business-profiles")) return Promise.resolve(reply([fixtures.businessProfile]));
      if (String(url).includes("/records/categories")) return Promise.resolve(reply(fixtures.categories));
      throw new Error(`Unexpected local request ${String(url)}`);
    }) as typeof fetch;
    const meCalls = () => vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).endsWith("/auth/me")).length;

    it("signs the owner in after a 503 followed by a good answer", async () => {
      let calls = 0;
      globalThis.fetch = fetchWith(async () => (calls++ === 0 ? unavailable() : reply(account)));
      const q = await render(<AuthProvider><AccountProbe /></AuthProvider>);
      await waitFor(() => expect(q.getByText(fixtures.businessProfile.name)).toBeTruthy(), { timeout: 3000 });
      expect(meCalls()).toBe(2);
    });

    it("gives up after three tries", async () => {
      globalThis.fetch = fetchWith(async () => unavailable());
      const q = await render(<AuthProvider><AccountProbe /></AuthProvider>);
      await waitFor(() => expect(q.getByText("Signed out")).toBeTruthy(), { timeout: 4000 });
      expect(meCalls()).toBe(3);
    });

    it("stops retrying once the session is signed out", async () => {
      globalThis.fetch = fetchWith(async () => unavailable());
      const q = await render(<AuthProvider><AccountProbe /></AuthProvider>);
      await waitFor(() => expect(meCalls()).toBe(1));
      await act(() => { authEvent?.("SIGNED_OUT"); });
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(meCalls()).toBe(1);
      expect(q.getByText("Signed out")).toBeTruthy();
    });
  });
});
