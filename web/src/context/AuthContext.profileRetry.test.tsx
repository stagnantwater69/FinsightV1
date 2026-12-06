// @vitest-environment jsdom
import { act } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { AxiosError, type AxiosResponse } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "../lib/types";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  authChange: { value: null as ((event: string, session: null) => void) | null },
}));

vi.mock("../lib/api", () => ({
  api: { get: (...args: unknown[]) => mocks.get(...args), patch: vi.fn(), post: vi.fn(async () => ({ data: {} })) },
  setSessionExpiredHandler: vi.fn(),
}));

vi.mock("../lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: "a", user: { id: "uuid-a" } } } })),
      onAuthStateChange: vi.fn((callback: (event: string, session: null) => void) => {
        mocks.authChange.value = callback;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
      setSession: vi.fn(),
      signOut: vi.fn(async () => ({})),
    },
  },
}));

const { AuthProvider, useAuth } = await import("./AuthContext");

const account: Profile = {
  id: 1, firstName: "Owner", middleName: null, lastName: "Owner", email: "a@example.com",
  phoneNumber: null, status: "ACTIVE", avatarUrl: null, createdAt: "2026-01-01T00:00:00.000Z",
  preferences: { showDashboardMascotMessage: true, tourStatus: null, tourStep: null, tourAlwaysShow: false },
};

const httpError = (status: number) =>
  new AxiosError("failed", "ERR", undefined, undefined, { status } as AxiosResponse);

function Probe() {
  const auth = useAuth();
  return <span>{auth.loading ? "loading" : auth.profile?.email ?? "signed-out"}</span>;
}

beforeEach(() => {
  mocks.get.mockReset();
  mocks.authChange.value = null;
});

describe("AuthContext cold-start profile fetch", () => {
  it("retries a 503 and signs the owner in when the server answers", async () => {
    mocks.get.mockRejectedValueOnce(httpError(503)).mockResolvedValueOnce({ data: account });
    render(<AuthProvider><Probe /></AuthProvider>);
    expect(await screen.findByText("a@example.com", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledTimes(2);
  });

  it("does not retry a 401", async () => {
    mocks.get.mockRejectedValue(httpError(401));
    render(<AuthProvider><Probe /></AuthProvider>);
    expect(await screen.findByText("signed-out")).toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it("gives up after three tries on a network failure", async () => {
    mocks.get.mockRejectedValue(new AxiosError("Network Error", "ERR_NETWORK"));
    render(<AuthProvider><Probe /></AuthProvider>);
    expect(await screen.findByText("signed-out", undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(mocks.get).toHaveBeenCalledTimes(3);
  });

  it("stops retrying once the session is signed out", async () => {
    mocks.get.mockRejectedValue(httpError(503));
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(1));
    act(() => mocks.authChange.value?.("SIGNED_OUT", null));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });
});
