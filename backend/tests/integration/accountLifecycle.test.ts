import { randomUUID } from "node:crypto";
import { AccountDeletionStage, AccountStatus } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The account state machine, end to end against the real database.
 *
 * WHAT THIS SUITE IS FOR. Registration, verification, suspension and deletion
 * used to be four independent code paths with no shared notion of what state an
 * account was in — which is how a suspended account kept answering API calls,
 * how a failed registration could leave a row that blocked every retry, and how
 * a deletion could destroy a customer's receipt images and then leave the
 * account working. The tests below are written against the TRANSITIONS rather
 * than the endpoints, because the transitions are the thing that has to stay
 * consistent when the endpoints change.
 *
 * Supabase is faked rather than reached. Every call this system makes to it is
 * recorded on `supabaseCalls` so the tests can assert on the things that have
 * no database trace — that suspension actually banned the identity, that
 * changing a password revoked OTHER sessions and not this one, that a rolled
 * back registration deleted the auth user it had just created.
 */
const { authUserId, supabaseCalls, supabaseFailures, signInConfirmed, revokedTokens, issuedTokens } = vi.hoisted(() => ({
  authUserId: { value: "" },
  /**
   * Access tokens whose session a global sign-out ended. GoTrue then answers
   * /user for them with `session_not_found`, which is what the fake does too.
   */
  revokedTokens: new Set<string>(),
  /** JWT-shaped tokens a test issued, accepted alongside "valid-token". */
  issuedTokens: new Set<string>(),
  supabaseCalls: [] as { method: string; args: unknown[] }[],
  /** Set a method name here to make the next call to it fail, for the crash tests. */
  supabaseFailures: new Set<string>(),
  /**
   * Whether signInWithPassword reports the address as confirmed.
   *
   * Default false, which is what every pre-existing test assumes: it keeps the
   * status gate refusing a PENDING_VERIFICATION account. The reconciliation
   * test below turns it on to reproduce the split state — confirmed in GoTrue,
   * stale here — that a lost confirmation redirect leaves behind.
   */
  signInConfirmed: { value: false },
}));

function record(method: string, ...args: unknown[]) {
  supabaseCalls.push({ method, args });
  if (supabaseFailures.has(`${method}Throws`)) {
    throw new Error(`${method} request failed`);
  }
  if (supabaseFailures.has(method)) {
    return { data: { user: null }, error: { message: `${method} failed`, status: 500 } };
  }
  return null;
}

vi.mock("../../src/config/supabase", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/supabase")>();
  const admin = {
    async getUser(token: string) {
      supabaseCalls.push({ method: "getUser", args: [token] });
      if (revokedTokens.has(token)) {
        return { data: { user: null }, error: { message: "Session from session_id claim in JWT does not exist", code: "session_not_found", status: 403 } };
      }
      return token === "valid-token" || issuedTokens.has(token)
        ? { data: { user: { id: authUserId.value, email_confirmed_at: new Date().toISOString() } }, error: null }
        : { data: { user: null }, error: { message: "bad token" } };
    },
    async updateUserById(id: string, attrs: unknown) {
      return record("updateUserById", id, attrs) ?? { data: { user: { id } }, error: null };
    },
    async deleteUser(id: string, soft?: boolean) {
      return record("deleteUser", id, soft) ?? { data: {}, error: null };
    },
    async signOut(token: string, scope: string) {
      const failure = record("signOut", token, scope);
      if (!failure && scope !== "others") revokedTokens.add(token);
      return failure ?? { data: {}, error: null };
    },
  };
  return {
    ...actual,
    supabaseAdmin: {
      auth: {
        getUser: admin.getUser,
        admin,
        async resetPasswordForEmail(email: string, opts: unknown) {
          return record("resetPasswordForEmail", email, opts) ?? { data: {}, error: null };
        },
      },
    },
    createPasswordAuthClient: () => ({
      auth: {
        async signInWithPassword({ password }: { email: string; password: string }) {
          supabaseCalls.push({ method: "signInWithPassword", args: [password] });
          if (supabaseFailures.has("signInWithPasswordThrows")) {
            throw Object.assign(new Error("fetch failed"), { name: "AuthRetryableFetchError", status: 0 });
          }
          if (supabaseFailures.has("signInWithPasswordOutage")) {
            return {
              data: { user: null, session: null },
              error: { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" },
            };
          }
          if (supabaseFailures.has("signInWithPassword5xx")) {
            return {
              data: { user: null, session: null },
              error: { name: "AuthApiError", status: 502, message: "bad gateway" },
            };
          }
          return password === "correct-horse-battery"
            ? {
                data: {
                  user: {
                    id: authUserId.value,
                    email_confirmed_at: signInConfirmed.value ? new Date().toISOString() : null,
                  },
                  session: { access_token: "valid-token" },
                },
                error: null,
              }
            : { data: { user: null, session: null }, error: { message: "Invalid login credentials" } };
        },
        async signOut(opts: unknown) {
          return record("throwawaySignOut", opts) ?? { error: null };
        },
      },
    }),
    createAnonAuthClient: () => ({
      auth: {
        async signUp({ email, options }: { email: string; options?: unknown }) {
          supabaseCalls.push({ method: "signUp", args: [email, options] });
          if (supabaseFailures.has("signUp")) {
            return { data: { user: null }, error: { message: "signup failed", code: "unexpected_failure" } };
          }
          if (email === "taken@shop.ph") {
            // How GoTrue says "already registered" without saying it.
            return { data: { user: { id: "existing-auth-id", identities: [] } }, error: null };
          }
          // A real UUID: `User_AuthID` is `@db.Uuid`, so a readable fake id
          // would fail at the database rather than in the code under test.
          return {
            data: { user: { id: randomUUID(), identities: [{ id: "i" }], email_confirmed_at: null } },
            error: null,
          };
        },
        async resend(opts: unknown) {
          return record("resend", opts) ?? { data: {}, error: null };
        },
        /*
         * The handoff exchange spends the sealed refresh token here. It is the
         * anon client rather than the admin one on purpose — refreshing is an
         * ordinary GoTrue operation and must not run on a privileged key — and
         * it ROTATES, which is what makes a stolen handoff row worthless after
         * the fact.
         */
        async refreshSession({ refresh_token }: { refresh_token: string }) {
          supabaseCalls.push({ method: "refreshSession", args: [refresh_token] });
          // Auth unreachable, as supabase-js reports it: a transport failure,
          // not a verdict about the token. Distinct from the refusal below.
          if (supabaseFailures.has("refreshSessionOutage")) {
            return {
              data: { session: null, user: null },
              error: { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" },
            };
          }
          /*
           * A refusal that CARRIES a status. The plain `refreshSession`
           * failure below has none, so on its own it cannot tell a correct
           * `status >= 500` test from a wrong `status >= 400` one — both burn
           * an error with no status. 429 is the shape most likely to be
           * mistaken for retryable, and supabase-js reports it as an
           * AuthApiError, not an AuthRetryableFetchError: only 500-504,
           * 520-530 and an unmade request get that class.
           */
          if (supabaseFailures.has("refreshSessionRateLimited")) {
            return {
              data: { session: null, user: null },
              error: { name: "AuthApiError", status: 429, message: "rate limit exceeded" },
            };
          }
          if (supabaseFailures.has("refreshSession") || refresh_token !== "valid-refresh-token") {
            return { data: { session: null, user: null }, error: { message: "invalid refresh token" } };
          }
          return {
            data: {
              user: { id: authUserId.value },
              session: { access_token: "rotated-access-token", refresh_token: "rotated-refresh-token" },
            },
            error: null,
          };
        },
      },
    }),
  };
});

// Storage is faked so a deletion can be made to fail on demand. `deleted`
// records what the worker asked to remove, which is how the "rows outlive the
// objects" ordering is checked.
const { storageDeleted, storageFails } = vi.hoisted(() => ({
  storageDeleted: [] as string[],
  storageFails: { value: false },
}));
/*
 * The security log is captured rather than silenced. Several controls in this
 * suite have no database trace at all — a disposable-domain signup registers
 * exactly like any other — so the event IS the observable behaviour, and a test
 * that did not look at it could not tell the control from its absence.
 */
const { loggedEvents } = vi.hoisted(() => ({ loggedEvents: [] as string[] }));
vi.mock("../../src/lib/securityLog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/securityLog")>();
  return {
    ...actual,
    securityEvent: (event: string, detail?: unknown) => {
      loggedEvents.push(event);
      return actual.securityEvent(event as never, detail as never);
    },
  };
});

vi.mock("../../src/services/storage.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/storage.service")>();
  return {
    ...actual,
    deleteReceiptImage: async (p: string) => (storageDeleted.push(p), !storageFails.value),
    deleteCsvFile: async (p: string) => (storageDeleted.push(p), !storageFails.value),
    deletePublicImageUrl: async (p: string) => (storageDeleted.push(p), !storageFails.value),
    deletePublicImagePath: async (p: string) => (storageDeleted.push(p), !storageFails.value),
    listPublicImagePaths: async () => [],
    publicImagePathFromUrl: (url: string) => url,
    deleteSupersededPublicImages: async () => true,
    validatePublicImageUpload: async (buffer: Buffer, mimetype: string) => ({ buffer, mimetype }),
    uploadUserAvatar: async () => "https://example.test/avatar.png",
    uploadBusinessLogo: async () => "https://example.test/logo.png",
  };
});

import request from "supertest";
import { app } from "../../src/app";
import { prisma } from "../../src/config/prisma";
import { transition } from "../../src/services/accountLifecycle.service";
import {
  purgeUnverifiedRegistrations,
  runAccountDeletionWorkerOnce,
} from "../../src/services/accountDeletion.service";
import { LIMITS, resetRateLimits } from "../../src/middleware/rateLimit.middleware";
import { PUBLIC_IMAGE_UPLOAD_SETTLE_MS } from "../../src/services/storage.service";
import { disconnectDb, makeOwnerWithProfile, resetDb } from "../setup/testDb";

let ctx: Awaited<ReturnType<typeof makeOwnerWithProfile>>;
const AUTH = ["Authorization", "Bearer valid-token"] as const;
const LOGOUT_AUTH = ["Authorization", "Bearer header.payload.signature"] as const;
const PASSWORD = "correct-horse-battery";

/** Registrations that would satisfy every rule, so a test can vary one thing. */
function registration(overrides: Record<string, unknown> = {}) {
  return {
    firstName: "Ken",
    lastName: "Reyes",
    email: "new-owner@shop.ph",
    password: "a-long-enough-passphrase",
    ...overrides,
  };
}

const callsTo = (method: string) => supabaseCalls.filter((c) => c.method === method);

beforeEach(async () => {
  await resetDb();
  /*
   * The auth limiters are per-IP and supertest is always the same IP, so
   * without this the fifth registration in the FILE is rate-limited rather than
   * the fifth from one visitor — every later test would then assert against a
   * 429. Resetting per test is what makes each one independent; the limits
   * themselves are exercised in tests/unit/rateLimit.test.ts.
   */
  resetRateLimits();
  supabaseCalls.length = 0;
  supabaseFailures.clear();
  revokedTokens.clear();
  issuedTokens.clear();
  storageDeleted.length = 0;
  storageFails.value = false;
  loggedEvents.length = 0;
  ctx = await makeOwnerWithProfile();
  authUserId.value = ctx.user.authId;
});
afterAll(disconnectDb);

describe("Google sign-in route boundary", () => {
  it.each([undefined, "Bearer not-a-jwt", "Basic header.payload.signature"])(
    "rejects missing or malformed credentials before calling Supabase (%s)", async header => {
      const pending = request(app).post("/api/v1/auth/google");
      const response = await (header ? pending.set("Authorization", header) : pending);
      expect(response.status).toBe(401);
      expect(callsTo("getUser")).toHaveLength(0);
    },
  );

  it("does not treat syntactically valid JWT text as verified authentication", async () => {
    const response = await request(app).post("/api/v1/auth/google").set(...LOGOUT_AUTH);
    expect(response.status).toBe(401);
    expect(callsTo("getUser")).toHaveLength(1);
    expect(await prisma.user.count()).toBe(1);
  });

  it("shares the login rate limit and refuses excess provider requests", async () => {
    for (let attempt = 0; attempt < LIMITS.AUTH_LOGIN.limit; attempt += 1) {
      const response = await request(app).post("/api/v1/auth/google").set(...LOGOUT_AUTH);
      expect(response.status).toBe(401);
    }
    const blocked = await request(app).post("/api/v1/auth/google").set(...LOGOUT_AUTH);
    expect(blocked.status).toBe(429);
    expect(callsTo("getUser")).toHaveLength(LIMITS.AUTH_LOGIN.limit);
  });
});

describe("owner name suffix on the profile", () => {
  it("supports adding, replacing, preserving and clearing the suffix", async () => {
    const profile = () => request(app).get("/api/v1/auth/me").set(...AUTH).expect(200);
    const update = (fields: Record<string, unknown>) =>
      request(app).patch("/api/v1/auth/me").set(...AUTH).send(fields).expect(200);

    expect((await profile()).body.suffix).toBeNull();
    expect((await update({ suffix: "  Sr. " })).body.suffix).toBe("Sr.");
    expect((await update({ firstName: "Jose" })).body.suffix).toBe("Sr.");
    expect((await update({ suffix: "III" })).body.suffix).toBe("III");
    expect((await profile()).body.suffix).toBe("III");
    expect((await update({ suffix: " " })).body.suffix).toBeNull();
    expect((await update({ suffix: null })).body.suffix).toBeNull();
    expect((await profile()).body.suffix).toBeNull();
  });
});

describe("registration proves the address before the account works", () => {
  it("creates a PENDING_VERIFICATION account and issues no session", async () => {
    const res = await request(app).post("/api/v1/auth/register").send(registration());

    // 202, not 201: nothing usable exists yet.
    expect(res.status).toBe(202);
    expect(res.body.session).toBeUndefined();
    expect(res.body.profile).toBeUndefined();

    const created = await prisma.user.findUnique({ where: { email: "new-owner@shop.ph" } });
    expect(created?.status).toBe(AccountStatus.PENDING_VERIFICATION);
    expect(created?.suffix).toBeNull();
  });

  it("stores the optional owner name suffix at registration", async () => {
    await request(app).post("/api/v1/auth/register").send(registration({ suffix: "  Jr.  " })).expect(202);
    const created = await prisma.user.findUniqueOrThrow({ where: { email: "new-owner@shop.ph" } });
    expect(created.suffix).toBe("Jr.");
  });

  /**
   * The enumeration property. A registration for an address that already exists
   * must be indistinguishable from one for a fresh address — otherwise this
   * endpoint answers "does this person have an account here?" for anyone who
   * asks, which for a financial product is a disclosure in itself.
   */
  it("answers identically for a taken address, and creates nothing", async () => {
    const fresh = await request(app).post("/api/v1/auth/register").send(registration());
    const taken = await request(app).post("/api/v1/auth/register").send(registration({ email: "taken@shop.ph" }));

    expect(taken.status).toBe(fresh.status);
    expect(taken.body).toEqual(fresh.body);
    expect(await prisma.user.findUnique({ where: { email: "taken@shop.ph" } })).toBeNull();
  });

  /**
   * THE SAME PROPERTY, WITHOUT DEPENDING ON SUPABASE TO NOTICE.
   *
   * The test above passes because the fake `signUp` returns GoTrue's empty
   * `identities` for one hard-coded address. That convention is a behaviour of
   * a hosted service, not a contract, and it changes shape with a DASHBOARD
   * SETTING this repository cannot see: with "Confirm email" switched off it
   * stops being the signal at all. Resting uniqueness on it meant our own
   * constraint was enforced by somebody else's configuration.
   *
   * So this registers the same address twice through the REAL path, where the
   * fake happily hands back a fresh auth user the second time — a Supabase that
   * does not report the duplicate. The profile mirror has to catch it alone.
   * `signUp` is asserted NOT to have run again, which is what distinguishes our
   * own check from a lucky rejection downstream.
   */
  it("refuses a second registration of the same address even when Supabase does not", async () => {
    const first = await request(app).post("/api/v1/auth/register").send(registration());
    expect(first.status).toBe(202);
    supabaseCalls.length = 0;

    const second = await request(app).post("/api/v1/auth/register").send(registration());

    expect(second.status).toBe(first.status);
    expect(second.body).toEqual(first.body);
    // Never handed to Supabase at all: we already knew the answer.
    expect(callsTo("signUp").length).toBe(0);
    expect(await prisma.user.count({ where: { email: "new-owner@shop.ph" } })).toBe(1);
  });

  /**
   * The window the check above cannot close, and why the answer is 202.
   *
   * A check-then-insert always has a gap; the unique index on `User_Email` is
   * what actually closes it. What matters is the ANSWER when it fires. This
   * used to be a 500 — which put the enumeration oracle straight back, whatever
   * else the endpoint did: a taken address got a server error and a free one
   * got the acknowledgement, so anyone could ask about any address they liked.
   */
  it("answers a constraint collision the same way as everything else, and leaves nothing behind", async () => {
    await request(app).post("/api/v1/auth/register").send(registration());
    // Slip past the lookup so the insert is what discovers the duplicate.
    const lookup = vi.spyOn(prisma.user, "findUnique").mockResolvedValueOnce(null);
    supabaseCalls.length = 0;

    const collided = await request(app).post("/api/v1/auth/register").send(registration());
    lookup.mockRestore();

    expect(collided.status).toBe(202);
    // The auth user created moments earlier is rolled back rather than orphaned.
    expect(callsTo("deleteUser").length).toBe(1);
    expect(await prisma.user.count({ where: { email: "new-owner@shop.ph" } })).toBe(1);
  });

  it("refuses a password under the minimum", async () => {
    const short = await request(app).post("/api/v1/auth/register").send(registration({ password: "short" }));
    expect(short.status).toBe(400);
  });

  /**
   * A throwaway inbox REGISTERS NORMALLY and is merely recorded.
   *
   * Blocking it was tried and removed: a hand-kept list misses anyone actually
   * farming accounts and silently turns away the occasional real owner on a
   * small provider. Confirmation is the control that carries the weight — the
   * address still has to receive a link before the account works. The event is
   * a tripwire for the case where this stops being theoretical, so it is
   * asserted here rather than left to be discovered missing during an incident.
   */
  it("accepts a disposable address but records that it was one", async () => {
    const res = await request(app)
      .post("/api/v1/auth/register")
      .send(registration({ email: "someone@mailinator.com" }));

    expect(res.status).toBe(202);
    const created = await prisma.user.findUnique({ where: { email: "someone@mailinator.com" } });
    // Created, but not yet usable — exactly like any other registration.
    expect(created?.status).toBe(AccountStatus.PENDING_VERIFICATION);
    expect(loggedEvents).toContain("register.disposable_domain");

    loggedEvents.length = 0;
    await request(app).post("/api/v1/auth/register").send(registration({ email: "owner@realshop.ph" }));
    expect(loggedEvents).not.toContain("register.disposable_domain");
  });

  it("stores the address lowercased, whatever case it arrived in", async () => {
    await request(app).post("/api/v1/auth/register").send(registration({ email: "Mixed.Case@Shop.PH" }));
    expect(await prisma.user.findUnique({ where: { email: "mixed.case@shop.ph" } })).not.toBeNull();
  });

  /**
   * THE ORPHAN THAT BLOCKED EVERY RETRY. The old code deleted the Supabase user
   * on failure and left the Prisma row, whose unique email then rejected the
   * next attempt — an account that could neither be used nor recreated without
   * a database console. Compensation has to clear BOTH systems.
   */
  it("leaves nothing behind in either system when the profile insert fails", async () => {
    const create = vi.spyOn(prisma.user, "create").mockRejectedValueOnce(new Error("database went away"));

    const failed = await request(app).post("/api/v1/auth/register").send(registration());
    expect(failed.status).toBe(500);
    create.mockRestore();

    // The auth user it had just created is gone...
    expect(callsTo("deleteUser").length).toBe(1);
    // ...and no row survives to block the retry.
    expect(await prisma.user.findUnique({ where: { email: "new-owner@shop.ph" } })).toBeNull();

    const retry = await request(app).post("/api/v1/auth/register").send(registration());
    expect(retry.status).toBe(202);
  });

  it("releases the address when a registration is never confirmed", async () => {
    await request(app).post("/api/v1/auth/register").send(registration());
    const pending = await prisma.user.findUniqueOrThrow({ where: { email: "new-owner@shop.ph" } });

    // Still inside its window: an abandoned sign-up from this morning must not
    // be swept away while its owner is still looking for the email.
    expect(await purgeUnverifiedRegistrations()).toBe(0);

    await prisma.user.update({
      where: { id: pending.id },
      data: { createdAt: new Date(Date.now() - 73 * 60 * 60 * 1000) },
    });
    expect(await purgeUnverifiedRegistrations()).toBe(1);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({
      status: AccountStatus.DELETION_PENDING,
      deletionStage: AccountDeletionStage.REQUESTED,
    });
    await prisma.user.update({
      where: { id: pending.id },
      data: {
        deletionRequestedAt: new Date(Date.now() - PUBLIC_IMAGE_UPLOAD_SETTLE_MS - 1_000),
        deletionNextAttemptAt: new Date(0),
      },
    });

    await runAccountDeletionWorkerOnce();
    await runAccountDeletionWorkerOnce();
    await runAccountDeletionWorkerOnce();
    expect(await prisma.user.findUnique({ where: { id: pending.id } })).toBeNull();
  });

  it("lets confirmation win if it changes the pending row before the purge claim", async () => {
    await prisma.user.update({
      where: { id: ctx.user.id },
      data: {
        status: AccountStatus.PENDING_VERIFICATION,
        createdAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
      },
    });

    let enteredClaim!: () => void;
    let releaseClaim!: () => void;
    const claimEntered = new Promise<void>((resolve) => { enteredClaim = resolve; });
    const claimReleased = new Promise<void>((resolve) => { releaseClaim = resolve; });
    const updateMany = prisma.user.updateMany.bind(prisma.user);
    const claim = vi.spyOn(prisma.user, "updateMany").mockImplementationOnce((async (args: Parameters<typeof updateMany>[0]) => {
      enteredClaim();
      await claimReleased;
      return updateMany(args);
    }) as unknown as typeof prisma.user.updateMany);

    try {
      const purge = purgeUnverifiedRegistrations();
      await claimEntered;
      const confirmation = await request(app).post("/api/v1/auth/confirm-email").set(...AUTH);
      releaseClaim();

      expect(confirmation.status).toBe(200);
      expect(await purge).toBe(0);
    } finally {
      releaseClaim();
      claim.mockRestore();
    }

    expect(await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } })).toMatchObject({
      status: AccountStatus.ACTIVE,
    });
    expect(callsTo("deleteUser")).toHaveLength(0);
  });

  it("queues resumable deletion if the purge claim wins before confirmation", async () => {
    await prisma.user.update({
      where: { id: ctx.user.id },
      data: {
        status: AccountStatus.PENDING_VERIFICATION,
        createdAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
      },
    });

    let claimed!: () => void;
    let releaseClaim!: () => void;
    const claimCompleted = new Promise<void>((resolve) => { claimed = resolve; });
    const claimReleased = new Promise<void>((resolve) => { releaseClaim = resolve; });
    const updateMany = prisma.user.updateMany.bind(prisma.user);
    const claim = vi.spyOn(prisma.user, "updateMany").mockImplementationOnce((async (args: Parameters<typeof updateMany>[0]) => {
      const result = await updateMany(args);
      claimed();
      await claimReleased;
      return result;
    }) as unknown as typeof prisma.user.updateMany);

    try {
      const purge = purgeUnverifiedRegistrations();
      await claimCompleted;
      const confirmation = await request(app).post("/api/v1/auth/confirm-email").set(...AUTH);
      releaseClaim();

      expect(confirmation.status).toBe(403);
      expect(await purge).toBe(1);
    } finally {
      releaseClaim();
      claim.mockRestore();
    }

    expect(await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } })).toMatchObject({
      status: AccountStatus.DELETION_PENDING,
      deletionStage: AccountDeletionStage.REQUESTED,
    });
  });
});

describe("only an ACTIVE account may be used", () => {
  /*
   * `User_Status` existed before this and was decorative: the column was
   * written nowhere and read only by the profile response, so nothing enforced
   * it. A suspended account kept working for as long as its access token lived.
   */
  for (const status of [AccountStatus.SUSPENDED, AccountStatus.DELETION_PENDING] as const) {
    it(`refuses an API call from a ${status} account`, async () => {
      await transition(ctx.user, status, { reason: "test" });

      const res = await request(app).get("/api/v1/auth/me").set(...AUTH);

      // 403, not 401. 401 tells both clients "your session ended, sign in
      // again" — which is a lie here, and for a suspended account produces a
      // loop between the login screen and a refusal.
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("ACCOUNT_NOT_ACTIVE");
    });
  }

  it("refuses a login even with the correct password", async () => {
    await transition(ctx.user, AccountStatus.SUSPENDED, { reason: "test" });

    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: ctx.user.email, password: PASSWORD });

    expect(res.status).toBe(403);
  });

  /**
   * Suspension has to reach Supabase, not just the database. A status the API
   * checks but the identity provider does not know about still leaves a valid
   * refresh token in someone's hands.
   */
  it("revokes the Supabase identity as it suspends", async () => {
    await transition(ctx.user, AccountStatus.SUSPENDED, { reason: "test" });
    const ban = callsTo("updateUserById").at(-1);
    expect(ban?.args[1]).toMatchObject({ ban_duration: expect.any(String) });
  });

  it("lifts the ban when the account is reinstated", async () => {
    const suspended = await transition(ctx.user, AccountStatus.SUSPENDED, { reason: "test" });
    await transition(suspended, AccountStatus.ACTIVE, { reason: "appeal upheld" });
    expect(callsTo("updateUserById").at(-1)?.args[1]).toMatchObject({ ban_duration: "none" });
  });

  it("refuses a transition the state machine does not allow", async () => {
    // PENDING_VERIFICATION goes to ACTIVE or nowhere: an account that has never
    // proved its address cannot be "suspended" into looking like a real one.
    const pending = await transition(ctx.user, AccountStatus.SUSPENDED, { reason: "test" });
    await prisma.user.update({ where: { id: pending.id }, data: { status: AccountStatus.PENDING_VERIFICATION } });
    await expect(
      transition({ ...pending, status: AccountStatus.PENDING_VERIFICATION }, AccountStatus.SUSPENDED, {
        reason: "test",
      }),
    ).rejects.toThrow(/cannot go from/);
  });
});

describe("changing a password keeps this session and ends the others", () => {
  it("revokes only the other sessions", async () => {
    const res = await request(app)
      .post("/api/v1/auth/change-password")
      .set(...AUTH)
      .send({ currentPassword: PASSWORD, newPassword: "a-brand-new-passphrase" });

    expect(res.status).toBe(200);
    expect(callsTo("signOut").map((c) => c.args[1])).toEqual(["others"]);
    expect(
      supabaseCalls.filter((call) => call.method === "signOut" || call.method === "updateUserById").map((call) => call.method),
    ).toEqual(["signOut", "updateUserById"]);
    expect(loggedEvents).toContain("sessions.revoked");
    expect(loggedEvents).toContain("password.changed");
  });

  it("leaves the password unchanged when other sessions cannot be revoked", async () => {
    supabaseFailures.add("signOut");

    const res = await request(app)
      .post("/api/v1/auth/change-password")
      .set(...AUTH)
      .send({ currentPassword: PASSWORD, newPassword: "a-brand-new-passphrase" });

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: "Could not securely finish changing your password. Please try again." });
    expect(callsTo("updateUserById")).toHaveLength(0);
    expect(loggedEvents).toContain("sessions.revoke_failed");
    expect(loggedEvents).not.toContain("sessions.revoked");
    expect(loggedEvents).not.toContain("password.changed");
  });

  it("refuses on a wrong current password, so a stolen token cannot take the account", async () => {
    const res = await request(app)
      .post("/api/v1/auth/change-password")
      .set(...AUTH)
      .send({ currentPassword: "not-the-password", newPassword: "a-brand-new-passphrase" });

    expect(res.status).toBe(400);
    expect(callsTo("signOut")).toHaveLength(0);
  });

  it("returns a refundable 503 and closes the throwaway session for Auth outages", async () => {
    for (const failure of ["signInWithPasswordOutage", "signInWithPassword5xx", "signInWithPasswordThrows"]) {
      supabaseFailures.add(failure);
      const res = await request(app)
        .post("/api/v1/auth/change-password")
        .set(...AUTH)
        .send({ currentPassword: PASSWORD, newPassword: "a-brand-new-passphrase" });
      supabaseFailures.delete(failure);

      expect(res.status).toBe(503);
      expect(res.body.code).toBe("AUTH_PROVIDER_UNAVAILABLE");
    }

    expect(callsTo("throwawaySignOut")).toHaveLength(3);
  });

  /**
   * Every re-authentication signs in on a throwaway client, and every one of
   * those mints a real session with a refresh token. Left unclosed, one
   * accumulates per password change — sessions the owner never created, cannot
   * see and cannot end.
   */
  it("closes the throwaway session it used to verify the password", async () => {
    await request(app)
      .post("/api/v1/auth/change-password")
      .set(...AUTH)
      .send({ currentPassword: PASSWORD, newPassword: "a-brand-new-passphrase" });

    expect(callsTo("throwawaySignOut").length).toBeGreaterThan(0);
  });

  it("signs out this device only on an ordinary logout", async () => {
    const res = await request(app).post("/api/v1/auth/logout").set(...LOGOUT_AUTH);

    expect(res.status).toBe(204);
    expect(callsTo("signOut").map((c) => c.args[1])).toEqual(["local"]);
    expect(loggedEvents).toContain("sessions.revoked");
    expect(loggedEvents).not.toContain("sessions.revoke_failed");
  });

  it("signs out everywhere only when that is what was asked for", async () => {
    const res = await request(app).post("/api/v1/auth/logout-all").set(...AUTH);

    expect(res.status).toBe(204);
    expect(callsTo("signOut").map((c) => c.args[1])).toEqual(["global"]);
    expect(loggedEvents).toContain("sessions.revoked");
    expect(loggedEvents).not.toContain("sessions.revoke_failed");
  });

  it("refuses the same token on the very next request after signing out everywhere", async () => {
    // JWT-shaped with an expiry, so the verified-token cache really holds it:
    // without eviction it would keep honouring the token for up to 30 seconds.
    const claims = { sub: authUserId.value, exp: Math.floor(Date.now() / 1000) + 3600 };
    const token = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
    issuedTokens.add(token);
    const auth = ["Authorization", `Bearer ${token}`] as const;

    expect((await request(app).get("/api/v1/auth/me").set(...auth)).status).toBe(200);
    expect((await request(app).get("/api/v1/auth/me").set(...auth)).status).toBe(200);
    expect(callsTo("getUser")).toHaveLength(1);

    expect((await request(app).post("/api/v1/auth/logout-all").set(...auth)).status).toBe(204);

    const after = await request(app).get("/api/v1/auth/me").set(...auth);
    expect(after.status).toBe(401);
    expect(callsTo("getUser")).toHaveLength(2);
  });

  it("returns a retryable failure when global revocation is refused upstream", async () => {
    supabaseFailures.add("signOut");

    const res = await request(app).post("/api/v1/auth/logout-all").set(...AUTH);

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: "Could not sign out everywhere right now. Please try again." });
    expect(JSON.stringify(res.body)).not.toContain("signOut failed");
    expect(loggedEvents).toContain("sessions.revoke_failed");
    expect(loggedEvents).not.toContain("sessions.revoked");
  });

  it("returns the same safe failure when global revocation throws", async () => {
    supabaseFailures.add("signOutThrows");

    const res = await request(app).post("/api/v1/auth/logout-all").set(...AUTH);

    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: "Could not sign out everywhere right now. Please try again." });
    expect(JSON.stringify(res.body)).not.toContain("signOut request failed");
    expect(loggedEvents).toContain("sessions.revoke_failed");
    expect(loggedEvents).not.toContain("sessions.revoked");
  });

  it("keeps local logout best-effort when revocation is refused upstream", async () => {
    supabaseFailures.add("signOut");

    const res = await request(app).post("/api/v1/auth/logout").set(...LOGOUT_AUTH);

    expect(res.status).toBe(204);
    expect(loggedEvents).toContain("sessions.revoke_failed");
    expect(loggedEvents).not.toContain("sessions.revoked");
  });

  it("does not send a malformed bearer token to Supabase", async () => {
    const res = await request(app)
      .post("/api/v1/auth/logout")
      .set("Authorization", "Bearer not-a-jwt");

    expect(res.status).toBe(204);
    expect(callsTo("signOut")).toHaveLength(0);
  });

  it("rate limits anonymous logout traffic by IP", async () => {
    const responses = [];
    for (let attempt = 0; attempt <= LIMITS.AUTH_LOGOUT.limit; attempt += 1) {
      responses.push(await request(app).post("/api/v1/auth/logout"));
    }
    const res = responses.at(-1)!;

    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBeDefined();
    expect(callsTo("signOut")).toHaveLength(0);
  });
});

describe("deletion ends access immediately and destroys data in the background", () => {
  /*
   * The account is given something IN STORAGE before every deletion test.
   *
   * Without it `clearStorage` has nothing to delete, always succeeds, and the
   * resumability tests below pass for the wrong reason — they would be
   * asserting that a no-op does not fail. An avatar is the smallest thing that
   * makes the stage real.
   */
  beforeEach(async () => {
    await prisma.user.update({
      where: { id: ctx.user.id },
      data: { avatarUrl: "https://example.test/storage/avatars/1.png" },
    });
  });

  async function requestDeletion() {
    const response = await request(app)
      .delete("/api/v1/auth/me")
      .set(...AUTH)
      .send({ currentPassword: PASSWORD });
    if (response.status === 202) {
      await prisma.user.update({
        where: { id: ctx.user.id },
        data: {
          deletionRequestedAt: new Date(Date.now() - PUBLIC_IMAGE_UPLOAD_SETTLE_MS - 1_000),
          deletionNextAttemptAt: new Date(0),
        },
      });
    }
    return response;
  }

  it("accepts, revokes access, and destroys nothing synchronously", async () => {
    const res = await requestDeletion();

    // 202: accepted. A 204 would claim the erasure had finished, which was
    // never true even when it ran inline — there was just nowhere to say so.
    expect(res.status).toBe(202);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
    expect(user.status).toBe(AccountStatus.DELETION_PENDING);
    expect(user.deletionStage).toBe(AccountDeletionStage.REQUESTED);
    // Nothing irreversible has happened yet.
    expect(storageDeleted).toHaveLength(0);
    expect(callsTo("deleteUser")).toHaveLength(0);
    // But the account is already unusable.
    expect((await request(app).get("/api/v1/auth/me").set(...AUTH)).status).toBe(403);
  });

  it("refuses without the current password", async () => {
    const res = await request(app)
      .delete("/api/v1/auth/me")
      .set(...AUTH)
      .send({ currentPassword: "wrong" });
    expect(res.status).toBe(400);
    expect(await prisma.user.findUnique({ where: { id: ctx.user.id } })).not.toBeNull();
  });

  /**
   * THE ORDER IS THE DESIGN, and it is the reverse of the obvious one. Storage
   * objects can only be found through the rows that name them, so the rows have
   * to outlive the objects — deleting the database first would orphan every
   * receipt image permanently, invisible to us and undeletable by anyone.
   */
  it("drains storage, then auth, then the rows", async () => {
    await requestDeletion();

    await runAccountDeletionWorkerOnce();
    expect(storageDeleted).toContain("https://example.test/storage/avatars/1.png");
    expect(await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } })).toMatchObject({
      deletionStage: AccountDeletionStage.STORAGE_CLEARED,
    });
    expect(callsTo("deleteUser")).toHaveLength(0);

    await runAccountDeletionWorkerOnce();
    expect(await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } })).toMatchObject({
      deletionStage: AccountDeletionStage.AUTH_DELETED,
    });

    await runAccountDeletionWorkerOnce();
    expect(await prisma.user.findUnique({ where: { id: ctx.user.id } })).toBeNull();
  });

  /**
   * THE FAILURE THE OLD INLINE VERSION COULD NOT RECOVER FROM. It deleted
   * storage, then auth, then the row, with the request as the only driver — so
   * an interruption between any two steps left either an account whose receipts
   * had been shredded but which still logged in, or an unreachable pile of
   * records with no way to sign in and remove them. Neither is a state an owner
   * can get themselves out of. Here the pass simply repeats.
   */
  it("resumes at the stage that was in flight rather than restarting", async () => {
    await requestDeletion();

    storageFails.value = true;
    await runAccountDeletionWorkerOnce();
    let user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
    expect(user.deletionStage).toBe(AccountDeletionStage.REQUESTED);
    expect(user.deletionAttempts).toBe(1);
    expect(user.deletionLastError).toContain("could not be removed");

    storageFails.value = false;
    await prisma.user.update({
      where: { id: ctx.user.id },
      data: { deletionNextAttemptAt: new Date(0) },
    });
    await runAccountDeletionWorkerOnce();
    user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
    expect(user.deletionStage).toBe(AccountDeletionStage.STORAGE_CLEARED);

    // The auth stage now fails, and the storage stage is NOT repeated.
    const storageCallsSoFar = storageDeleted.length;
    supabaseFailures.add("deleteUser");
    await runAccountDeletionWorkerOnce();
    expect(storageDeleted.length).toBe(storageCallsSoFar);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } })).toMatchObject({
      deletionStage: AccountDeletionStage.STORAGE_CLEARED,
    });

    supabaseFailures.clear();
    await prisma.user.update({
      where: { id: ctx.user.id },
      data: { deletionNextAttemptAt: new Date(0) },
    });
    await runAccountDeletionWorkerOnce();
    await runAccountDeletionWorkerOnce();
    expect(await prisma.user.findUnique({ where: { id: ctx.user.id } })).toBeNull();
  });

  it("stops retrying a deletion that cannot succeed, instead of looping forever", async () => {
    await requestDeletion();
    storageFails.value = true;

    for (let i = 0; i < 10; i++) {
      await prisma.user.update({
        where: { id: ctx.user.id },
        data: { deletionNextAttemptAt: new Date(0) },
      });
      await runAccountDeletionWorkerOnce();
    }

    const user = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
    expect(user.deletionAttempts).toBe(10);
    // Nothing left to claim, so the worker reports idle rather than spinning.
    expect(await runAccountDeletionWorkerOnce()).toBe(false);

    const ready = await request(app).get("/api/v1/health/ready");
    expect(ready.body.stalledAccountDeletions).toBe(1);
  });
});

describe("password recovery", () => {
  it("answers the same way for a registered and an unregistered address", async () => {
    const known = await request(app)
      .post("/api/v1/auth/recover-password")
      .send({ email: ctx.user.email, platform: "web" });
    const unknown = await request(app)
      .post("/api/v1/auth/recover-password")
      .send({ email: "nobody@shop.ph", platform: "web" });

    expect(known.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
  });

  /**
   * The redirect is built from configuration, never echoed from the request.
   * A client-supplied `redirectTo` would be an open redirect with a live
   * password-reset token attached to it — anyone who could steer it could have
   * the token delivered to themselves.
   */
  it("sends the link to the app that asked, chosen server-side", async () => {
    await request(app).post("/api/v1/auth/recover-password").send({ email: ctx.user.email, platform: "mobile" });
    const opts = callsTo("resetPasswordForEmail").at(-1)?.args[1] as { redirectTo: string };
    expect(opts.redirectTo).toMatch(/^finsight:\/\/auth\/reset-password$/);

    await request(app).post("/api/v1/auth/recover-password").send({ email: ctx.user.email, platform: "web" });
    const web = callsTo("resetPasswordForEmail").at(-1)?.args[1] as { redirectTo: string };
    expect(web.redirectTo).toMatch(/^https?:\/\/.+\/auth\/reset-password$/);
  });

  it("rejects a platform that is not one of the two known clients", async () => {
    const res = await request(app)
      .post("/api/v1/auth/recover-password")
      .send({ email: ctx.user.email, platform: "https://evil.example/steal" });
    expect(res.status).toBe(400);
  });

  /**
   * A delivery failure stays invisible to the visitor and visible to us.
   * Swallowing it entirely — which is what happened before — meant an expired
   * SMTP credential looked exactly like a working system: everyone was told to
   * check their inbox, nothing arrived, and no signal existed anywhere.
   */
  it("keeps its public answer identical when delivery fails", async () => {
    supabaseFailures.add("resetPasswordForEmail");
    const res = await request(app)
      .post("/api/v1/auth/recover-password")
      .send({ email: ctx.user.email, platform: "web" });
    expect(res.status).toBe(200);
  });

  it("revokes every refresh session once a reset completes", async () => {
    const res = await request(app).post("/api/v1/auth/reset-password/complete").set(...AUTH);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: "Your password has been changed. Log in with it to continue.",
      refreshSessionsRevoked: true,
    });
    expect(callsTo("signOut").map((c) => c.args[1])).toEqual(["global"]);
    expect(loggedEvents).toContain("sessions.revoked");
    expect(loggedEvents).not.toContain("sessions.revoke_failed");
  });

  it("reports reset completion truthfully when old sessions could not be revoked", async () => {
    supabaseFailures.add("signOut");

    const res = await request(app).post("/api/v1/auth/reset-password/complete").set(...AUTH);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: "Your password has been changed. Log in with it to continue.",
      refreshSessionsRevoked: false,
    });
    expect(loggedEvents).toContain("password.changed");
    expect(loggedEvents).toContain("sessions.revoke_failed");
    expect(loggedEvents).not.toContain("sessions.revoked");
  });

  /**
   * A reset also proves the address, because the link only ever arrives in the
   * inbox. Without this, anyone who registered and then used "forgot password"
   * instead of the confirmation link would be left holding a working password
   * for an account that still refused to let them in.
   */
  it("activates an account that had never confirmed its address", async () => {
    await prisma.user.update({
      where: { id: ctx.user.id },
      data: { status: AccountStatus.PENDING_VERIFICATION },
    });

    await request(app).post("/api/v1/auth/reset-password/complete").set(...AUTH);

    expect(await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } })).toMatchObject({
      status: AccountStatus.ACTIVE,
    });
  });
});

describe("email confirmation", () => {
  it("activates a pending account and is safe to click twice", async () => {
    await prisma.user.update({
      where: { id: ctx.user.id },
      data: { status: AccountStatus.PENDING_VERIFICATION },
    });

    const first = await request(app).post("/api/v1/auth/confirm-email").set(...AUTH);
    expect(first.status).toBe(200);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } })).toMatchObject({
      status: AccountStatus.ACTIVE,
    });

    // Mail clients pre-fetch links. A second click must say "you're all set",
    // not "that link is invalid".
    expect((await request(app).post("/api/v1/auth/confirm-email").set(...AUTH)).status).toBe(200);
  });

  it("refuses a token Supabase does not recognise", async () => {
    const res = await request(app).post("/api/v1/auth/confirm-email").set("Authorization", "Bearer nonsense");
    expect(res.status).toBe(400);
  });

  /**
   * Confirmation now ANSWERS WITH THE ACCOUNT, not just a sentence.
   *
   * The clients turn this response straight into a signed-in session and a
   * destination, so the two things they need have to arrive with it: who this
   * is, and whether there is a business to show them yet. Fetching either
   * afterwards would put a round trip in the one moment the screen is empty.
   */
  it("answers with the profile and where to send them", async () => {
    await prisma.user.update({
      where: { id: ctx.user.id },
      data: { status: AccountStatus.PENDING_VERIFICATION },
    });

    const res = await request(app).post("/api/v1/auth/confirm-email").set(...AUTH);

    expect(res.status).toBe(200);
    expect(res.body.profile).toMatchObject({ id: ctx.user.id, email: ctx.user.email });
    // This owner was made with a business profile, so setup is behind them.
    expect(res.body.needsOnboarding).toBe(false);
    // Nothing about the account's credentials may ride along in the response.
    expect(JSON.stringify(res.body)).not.toMatch(/valid-token|password/i);
  });

  it("sends someone with no business into setup rather than an empty dashboard", async () => {
    await prisma.businessProfile.deleteMany({ where: { userId: ctx.user.id } });
    const res = await request(app).post("/api/v1/auth/confirm-email").set(...AUTH);
    expect(res.body.needsOnboarding).toBe(true);
  });

  /**
   * A confirmed address is not the same as a usable account, and now that a
   * successful answer here becomes a SESSION, the difference matters: without
   * this gate, confirming would let a suspended account back in through a door
   * the login path keeps shut.
   */
  it("refuses to confirm a suspended account into a session", async () => {
    await transition(ctx.user, AccountStatus.SUSPENDED, { reason: "test" });
    const res = await request(app).post("/api/v1/auth/confirm-email").set(...AUTH);
    expect(res.status).toBe(403);
  });

  /**
   * WHY THE CONFIRMATION LINK IGNORES THE PLATFORM. People read email on
   * whichever device is nearest, which is very often not the one they
   * registered on. A `finsight://` link is an unhandled scheme on a desktop —
   * so a mobile registration confirmed on a laptop was a broken link, and vice
   * versa. https is handled everywhere and is the only form an App Link /
   * Universal Link can claim, so the same address opens the app when it is
   * installed and the web app when it is not.
   */
  it("points the confirmation link at the web origin whichever client registered", async () => {
    for (const platform of ["web", "mobile"] as const) {
      await request(app)
        .post("/api/v1/auth/register")
        .send(registration({ email: `confirm-${platform}@shop.ph`, platform }));
      const options = supabaseCalls.filter((c) => c.method === "signUp").at(-1)?.args[1] as {
        emailRedirectTo: string;
      };
      expect(options.emailRedirectTo).toMatch(/^https?:\/\/.+\/auth\/confirm$/);
      expect(options.emailRedirectTo).not.toMatch(/^finsight:/);
    }
  });

  /**
   * THE DEAD END THIS CLOSES, which was reached in practice and not in theory.
   *
   * `status` mirrors a fact that lives in GoTrue, and only `confirmEmail`
   * refreshes it — from the browser, after the confirmation link redirects back
   * into the app. Every step of that return trip can fail while the address is
   * confirmed regardless: a redirect URL missing from Supabase's allow-list (it
   * falls back to the Site URL without erroring), the web app not running at
   * WEB_APP_URL, a mail scanner spending the one-time token first, a closed tab.
   *
   * The resulting account could not be recovered by any route the app offers.
   * Resending is a no-op, because GoTrue will not re-send a signup confirmation
   * to an address it already considers confirmed. Re-registering is a no-op,
   * because an existing address returns the neutral acknowledgement without
   * sending mail. Both silences are deliberate — and together they locked the
   * owner out permanently with nothing on screen to explain why.
   */
  it("reconciles a stale pending status at login when Supabase says confirmed", async () => {
    await prisma.user.update({
      where: { id: ctx.user.id },
      data: { status: AccountStatus.PENDING_VERIFICATION },
    });
    signInConfirmed.value = true;

    try {
      const res = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: ctx.user.email, password: PASSWORD });

      expect(res.status).toBe(200);
      expect(await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } })).toMatchObject({
        status: AccountStatus.ACTIVE,
      });
    } finally {
      signInConfirmed.value = false;
    }
  });

  it("answers 503, not 'invalid password', when Supabase Auth cannot be reached at login", async () => {
    for (const failure of ["signInWithPasswordOutage", "signInWithPassword5xx", "signInWithPasswordThrows"]) {
      supabaseFailures.add(failure);
      const res = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: ctx.user.email, password: PASSWORD });
      supabaseFailures.delete(failure);

      expect(res.status, failure).toBe(503);
      expect(res.body.code).toBe("AUTH_PROVIDER_UNAVAILABLE");
    }
  });

  /** The other half of the rule: an address GoTrue has NOT confirmed stays out. */
  it("still refuses login when Supabase agrees the address is unconfirmed", async () => {
    await prisma.user.update({
      where: { id: ctx.user.id },
      data: { status: AccountStatus.PENDING_VERIFICATION },
    });

    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: ctx.user.email, password: PASSWORD });

    expect(res.status).toBe(403);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } })).toMatchObject({
      status: AccountStatus.PENDING_VERIFICATION,
    });
  });
});

/**
 * Carrying a session from the browser into the installed app.
 *
 * THE CONSTRAINT THAT SHAPES ALL OF THIS: the only channel between a web page
 * and a native app is a URL, and a URL is the one place a refresh token must
 * never be — it survives in browser history, in the Android log, and in
 * anything that can read an intent. So the URL carries an opaque code with no
 * value of its own, and the session it stands for is exchanged over HTTPS.
 */
describe("web → mobile session handoff", () => {
  const REFRESH = "valid-refresh-token";

  async function issue() {
    return request(app).post("/api/v1/auth/handoff").set(...AUTH).send({ refreshToken: REFRESH });
  }

  it("issues a code that carries nothing but randomness", async () => {
    const res = await issue();

    expect(res.status).toBe(201);
    expect(typeof res.body.code).toBe("string");
    expect(res.body.code.length).toBeGreaterThan(32);
    // The credential it stands for must not be recoverable from what was handed out.
    expect(res.body.code).not.toContain(REFRESH);
    expect(JSON.stringify(res.body)).not.toContain(REFRESH);

    // Nor from the row, which is why the column holds a hash and a sealed blob.
    const row = await prisma.authHandoff.findFirstOrThrow({ where: { userId: ctx.user.id } });
    expect(row.codeHash).not.toContain(res.body.code);
    expect(row.refreshTokenCipher).not.toContain(REFRESH);
  });

  it("refuses to issue one without a valid session", async () => {
    const res = await request(app)
      .post("/api/v1/auth/handoff")
      .set("Authorization", "Bearer nonsense")
      .send({ refreshToken: REFRESH });
    expect(res.status).toBe(401);
  });

  it("exchanges the code for a rotated session and the account", async () => {
    const { body } = await issue();
    const res = await request(app).post("/api/v1/auth/handoff/exchange").send({ code: body.code });

    expect(res.status).toBe(200);
    expect(res.body.session.access_token).toBe("rotated-access-token");
    expect(res.body.profile).toMatchObject({ id: ctx.user.id });
    expect(res.body).toHaveProperty("needsOnboarding");
    // The token that was sealed in the row was SPENT, not handed back — GoTrue
    // rotates on refresh, so the stored copy is dead the moment this succeeds.
    expect(res.body.session.refresh_token).not.toBe(REFRESH);
  });

  /**
   * SINGLE USE IS ENFORCED BY THE UPDATE, not by a read followed by a write —
   * two exchanges arriving together would both pass a read-then-check and both
   * mint a session.
   */
  it("spends a code exactly once", async () => {
    const { body } = await issue();

    const [first, second] = await Promise.all([
      request(app).post("/api/v1/auth/handoff/exchange").send({ code: body.code }),
      request(app).post("/api/v1/auth/handoff/exchange").send({ code: body.code }),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 400]);
    expect(await prisma.authHandoff.count({ where: { userId: ctx.user.id } })).toBe(0);
  });

  it("refuses an expired code", async () => {
    const { body } = await issue();
    await prisma.authHandoff.updateMany({
      where: { userId: ctx.user.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await request(app).post("/api/v1/auth/handoff/exchange").send({ code: body.code });
    expect(res.status).toBe(400);
  });

  it("refuses a code nobody issued, without saying which kind of wrong it is", async () => {
    const res = await request(app).post("/api/v1/auth/handoff/exchange").send({ code: "made-up" });
    expect(res.status).toBe(400);
    expect(res.body.message ?? res.body.error).toMatch(/expired or has already been used/i);
  });

  /**
   * Pressing "open the app" again means the first link is stale. Leaving it
   * live would be an extra, invisible way into the account for as long as its
   * two minutes ran.
   */
  it("kills the previous code when a new one is issued", async () => {
    const first = await issue();
    await issue();

    const res = await request(app).post("/api/v1/auth/handoff/exchange").send({ code: first.body.code });
    expect(res.status).toBe(400);
  });

  it("serializes concurrent issuers so only the later code remains live", async () => {
    const [first, second] = await Promise.all([issue(), issue()]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(await prisma.authHandoff.count({ where: { userId: ctx.user.id } })).toBe(1);

    const exchanges = await Promise.all([
      request(app).post("/api/v1/auth/handoff/exchange").send({ code: first.body.code }),
      request(app).post("/api/v1/auth/handoff/exchange").send({ code: second.body.code }),
    ]);
    expect(exchanges.map((response) => response.status).sort()).toEqual([200, 400]);
  });

  it("keeps the code alive when Auth could not be reached, so the owner can just tap again", async () => {
    /*
     * The row used to be deleted straight after the claim, before Auth was
     * called at all. A few seconds of Auth being unreachable therefore
     * destroyed a code that had not expired and had bought nothing, and the
     * owner was told the link had expired with no way to retry but to go back
     * to the browser and start over.
     */
    const { body } = await issue();
    supabaseFailures.add("refreshSessionOutage");

    const outage = await request(app).post("/api/v1/auth/handoff/exchange").send({ code: body.code });

    expect(outage.status).toBe(503);
    expect(outage.body.message ?? outage.body.error).not.toMatch(/expired/i);
    expect(await prisma.authHandoff.count({ where: { userId: ctx.user.id } })).toBe(1);

    supabaseFailures.delete("refreshSessionOutage");
    const retry = await request(app).post("/api/v1/auth/handoff/exchange").send({ code: body.code });

    expect(retry.status).toBe(200);
    expect(retry.body.session.access_token).toBe("rotated-access-token");
    // And once it has actually bought a session, it is gone for good.
    expect(await prisma.authHandoff.count({ where: { userId: ctx.user.id } })).toBe(0);
  });

  it("still burns a code that Auth refused outright", async () => {
    // A verdict, not an outage: the sealed token is dead, so the row is too.
    const { body } = await issue();
    supabaseFailures.add("refreshSession");

    const res = await request(app).post("/api/v1/auth/handoff/exchange").send({ code: body.code });

    expect(res.status).toBe(400);
    expect(await prisma.authHandoff.count({ where: { userId: ctx.user.id } })).toBe(0);
    supabaseFailures.delete("refreshSession");
  });

  /*
   * The release above is the only thing standing between a one-time code and
   * a retryable one, and it turns on one predicate. Anything Auth ANSWERED —
   * including the answers that read as temporary — has to burn the code, or a
   * 4xx becomes a licence to try the same code again inside its two minutes.
   *
   * 429 is the case to pin: it is a 4xx that sounds retryable, and widening
   * the predicate to `status >= 400` is the easiest way to get this wrong.
   * The test above cannot catch that widening, because its fixture carries no
   * status at all.
   */
  it("burns a code on a 4xx that only sounds retryable", async () => {
    const { body } = await issue();
    supabaseFailures.add("refreshSessionRateLimited");

    const refused = await request(app).post("/api/v1/auth/handoff/exchange").send({ code: body.code });

    expect(refused.status).toBe(400);
    expect(refused.body.message ?? refused.body.error).toMatch(/expired or has already been used/i);
    expect(await prisma.authHandoff.count({ where: { userId: ctx.user.id } })).toBe(0);

    // And it stays spent once Auth is answering normally again.
    supabaseFailures.delete("refreshSessionRateLimited");
    const replay = await request(app).post("/api/v1/auth/handoff/exchange").send({ code: body.code });
    expect(replay.status).toBe(400);
  });

  it("will not hand a session to a suspended account", async () => {
    const { body } = await issue();
    await transition(ctx.user, AccountStatus.SUSPENDED, { reason: "test" });

    const res = await request(app).post("/api/v1/auth/handoff/exchange").send({ code: body.code });
    expect(res.status).toBe(403);
  });
});
