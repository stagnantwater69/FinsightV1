// @vitest-environment jsdom
import { act } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "../lib/types";

type AuthCallback = (event: string, session: { user: { id: string } } | null) => void;

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  setSession: vi.fn(),
  authChange: { value: null as AuthCallback | null },
}));

vi.mock("../lib/api", () => ({
  api: {
    get: (...args: unknown[]) => mocks.get(...args),
    patch: vi.fn(),
    post: vi.fn(async () => ({ data: {} })),
  },
  setSessionExpiredHandler: vi.fn(),
}));

vi.mock("../lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: "a", user: { id: "uuid-a" } } } })),
      onAuthStateChange: vi.fn((callback: AuthCallback) => {
        mocks.authChange.value = callback;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
      setSession: (...args: unknown[]) => mocks.setSession(...args),
      signOut: vi.fn(async () => ({})),
    },
  },
}));

const { AuthProvider, useAuth } = await import("./AuthContext");
const { pageReload } = await import("../lib/pageReload");

const profile = (id: number, email: string): Profile => ({
  id,
  firstName: "Owner",
  middleName: null,
  lastName: "Owner",
  email,
  phoneNumber: null,
  status: "ACTIVE",
  avatarUrl: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  preferences: { showDashboardMascotMessage: true, tourStatus: null, tourStep: null, tourAlwaysShow: false },
});
const accountA = profile(1, "a@example.com");
const accountB = profile(2, "b@example.com");

let auth!: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return <span>{auth.profile?.email ?? "signed-out"}</span>;
}

let reload: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
  reload = vi.fn<() => void>();
  pageReload.run = reload;
  mocks.authChange.value = null;
  mocks.get.mockReset().mockImplementation(async () => ({ data: accountA }));
  mocks.setSession.mockReset().mockResolvedValue({ data: { session: { user: { id: "uuid-b" } } }, error: null });
});

async function renderAccountA() {
  render(<AuthProvider><Probe /></AuthProvider>);
  await screen.findByText("a@example.com");
}

describe("AuthContext when another tab changes the signed-in account", () => {
  it("reloads when another tab signs in as a different account", async () => {
    await renderAccountA();
    act(() => mocks.authChange.value?.("SIGNED_IN", { user: { id: "uuid-b" } }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText("signed-out")).toBeInTheDocument();
  });

  it("does not reload on a refresh for the same account", async () => {
    await renderAccountA();
    act(() => {
      mocks.authChange.value?.("TOKEN_REFRESHED", { user: { id: "uuid-a" } });
      mocks.authChange.value?.("SIGNED_IN", { user: { id: "uuid-a" } });
    });
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText("a@example.com")).toBeInTheDocument();
  });

  it("does not reload when this tab itself switches account", async () => {
    await renderAccountA();
    mocks.setSession.mockImplementationOnce(async () => {
      mocks.authChange.value?.("SIGNED_IN", { user: { id: "uuid-b" } });
      return { data: { session: { user: { id: "uuid-b" } } }, error: null };
    });
    await act(async () => {
      await auth.adoptSession({ accessToken: "b", refreshToken: "b", profile: accountB });
    });
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText("b@example.com")).toBeInTheDocument();
    // And a later refresh for B is not mistaken for a foreign account.
    act(() => mocks.authChange.value?.("TOKEN_REFRESHED", { user: { id: "uuid-b" } }));
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not reload for an ordinary sign-in after signing out", async () => {
    await renderAccountA();
    act(() => mocks.authChange.value?.("SIGNED_OUT", null));
    act(() => mocks.authChange.value?.("SIGNED_IN", { user: { id: "uuid-b" } }));
    expect(reload).not.toHaveBeenCalled();
  });
});
