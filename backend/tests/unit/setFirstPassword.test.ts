import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), findUnique: vi.fn(), updateUserById: vi.fn(), signOut: vi.fn(),
}));

vi.mock("../../src/config/supabase", () => ({
  supabaseAdmin: { auth: { getUser: mocks.getUser, admin: { updateUserById: mocks.updateUserById, signOut: mocks.signOut } } },
  createAnonAuthClient: vi.fn(), createPasswordAuthClient: vi.fn(),
}));
vi.mock("../../src/config/prisma", () => ({ prisma: { user: { findUnique: mocks.findUnique } } }));
vi.mock("../../src/lib/securityLog", () => ({ securityEvent: vi.fn() }));
vi.mock("../../src/services/storage.service", () => ({ PUBLIC_IMAGE_UPLOAD_TRANSACTION_TIMEOUT_MS: 30_000 }));
vi.mock("../../src/services/accountLifecycle.service", () => ({
  isUsable: () => true, statusRefusal: () => "", transition: vi.fn(),
}));

const { getPasswordStatus, setFirstPassword } = await import("../../src/services/auth.service");

/** An unsigned token shape is enough: the service reads claims the middleware already verified. */
function tokenSignedInSecondsAgo(seconds: number) {
  const amr = [{ method: "oauth", timestamp: Math.floor(Date.now() / 1000) - seconds }];
  return `h.${Buffer.from(JSON.stringify({ amr })).toString("base64url")}.s`;
}

const googleOnly = { id: "auth-1", identities: [{ provider: "google" }], app_metadata: { provider: "google" } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findUnique.mockResolvedValue({ id: 7, authId: "auth-1", email: "owner@shop.ph" });
  mocks.getUser.mockResolvedValue({ data: { user: googleOnly }, error: null });
  mocks.updateUserById.mockResolvedValue({ error: null });
  mocks.signOut.mockResolvedValue({ error: null });
});

describe("first password for Google-created accounts", () => {
  it("reports whether the account already has a password", async () => {
    const token = tokenSignedInSecondsAgo(0);
    expect(await getPasswordStatus(7, token)).toEqual({ hasPassword: false });

    mocks.getUser.mockResolvedValue({ data: { user: { ...googleOnly, identities: [{ provider: "email" }] } }, error: null });
    expect(await getPasswordStatus(7, token)).toEqual({ hasPassword: true });

    mocks.getUser.mockResolvedValue({
      data: { user: { ...googleOnly, app_metadata: { finsight_has_password: true } } }, error: null,
    });
    expect(await getPasswordStatus(7, token)).toEqual({ hasPassword: true });
  });

  it("sets the password and marks the account after a recent sign-in", async () => {
    await setFirstPassword(7, "a-long-new-password", tokenSignedInSecondsAgo(60));
    expect(mocks.signOut).toHaveBeenCalledWith(expect.any(String), "others");
    expect(mocks.updateUserById).toHaveBeenCalledWith("auth-1", {
      password: "a-long-new-password",
      app_metadata: { finsight_has_password: true },
    });
  });

  it("refuses a session that signed in too long ago", async () => {
    await expect(setFirstPassword(7, "a-long-new-password", tokenSignedInSecondsAgo(11 * 60)))
      .rejects.toMatchObject({ status: 403 });
    expect(mocks.updateUserById).not.toHaveBeenCalled();
  });

  it("refuses when a password already exists, so a token alone cannot replace it", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { ...googleOnly, identities: [{ provider: "email" }] } }, error: null });
    await expect(setFirstPassword(7, "a-long-new-password", tokenSignedInSecondsAgo(0)))
      .rejects.toMatchObject({ status: 409 });
    expect(mocks.updateUserById).not.toHaveBeenCalled();
  });

  it("refuses a token that belongs to a different auth user", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { ...googleOnly, id: "someone-else" } }, error: null });
    await expect(setFirstPassword(7, "a-long-new-password", tokenSignedInSecondsAgo(0)))
      .rejects.toMatchObject({ status: 401 });
  });
});
