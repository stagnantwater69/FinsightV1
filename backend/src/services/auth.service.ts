import { AccountStatus, Prisma, UserRole, type User } from "@prisma/client";
import { supabaseAdmin, createAnonAuthClient, createPasswordAuthClient } from "../config/supabase";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { ApiError } from "../middleware/error.middleware";
import { securityEvent } from "../lib/securityLog";
import { evictTokenOwner } from "../lib/verifiedTokenCache";
import { isAuthUnreachable } from "../lib/authUnreachable";
import { lockDuplicateKey } from "../lib/recordLock";
import { isDisposableEmail, normalizeEmail } from "../lib/emailPolicy";
import { isUsable, statusRefusal, transition } from "./accountLifecycle.service";
import {
  deletePublicImageUrl,
  deleteSupersededPublicImages,
  PUBLIC_IMAGE_UPLOAD_TRANSACTION_TIMEOUT_MS,
  publicImagePathFromUrl,
  uploadUserAvatar,
  validatePublicImageUpload,
} from "./storage.service";
import { HANDOFF_TTL_SECONDS, hashHandoffCode, newHandoffCode, open as openSealed, seal } from "../lib/authHandoff";

interface RegisterInput {
  email: string;
  password: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  suffix?: string | null;
  phoneNumber?: string;
}

interface LoginInput {
  email: string;
  password: string;
}

interface UpdateProfileInput {
  firstName?: string;
  middleName?: string | null;
  lastName?: string;
  suffix?: string | null;
  phoneNumber?: string | null;
}

/**
 * The account-level preferences a caller may change about themselves.
 *
 * PARTIAL BY CONSTRUCTION, and the optionality is load-bearing: the two places
 * that write these are a settings toggle and the tour overlay advancing a step,
 * and neither knows what the other last stored. A whole-object write from the
 * settings screen would restart an interrupted tour; one from the overlay would
 * silently un-dismiss the mascot. `undefined` means "leave it alone" — which is
 * exactly what Prisma's update does with an absent key, so nothing here has to
 * read-modify-write.
 *
 * `tourStatus`/`tourStep` are nullable rather than merely optional so a client
 * can explicitly CLEAR them (reset the tour) as distinct from not mentioning
 * them at all.
 */
export interface UpdatePreferencesInput {
  showDashboardMascotMessage?: boolean;
  tourStatus?: string | null;
  tourStep?: number | null;
  tourAlwaysShow?: boolean;
}

/** Which client an auth email should send the recipient back to. */
export type ClientPlatform = "web" | "mobile";

/**
 * The preferences half of a user row, in the one shape both clients see.
 *
 * Nested under `preferences` in the profile response rather than flattened into
 * it, so the identity fields the two clients already destructure keep their
 * exact names and a client can hand the whole block to its tour/settings layer
 * without picking it apart field by field.
 */
function toPreferences(user: User) {
  return {
    showDashboardMascotMessage: user.showDashboardMascotMessage,
    tourStatus: user.tourStatus,
    tourStep: user.tourStep,
    tourAlwaysShow: user.tourAlwaysShow,
  };
}

function toProfile(user: User) {
  return {
    id: user.id,
    firstName: user.firstName,
    middleName: user.middleName,
    lastName: user.lastName,
    ...(user.role === UserRole.OWNER ? { suffix: user.suffix } : {}),
    email: user.email,
    phoneNumber: user.phoneNumber,
    status: user.status,
    avatarUrl: user.avatarUrl,
    createdAt: user.createdAt,
    // Shown so the web app can offer the admin link; every admin route re-checks it server-side.
    role: user.role,
  };
}

/**
 * Where Supabase should send someone after they click a link in an auth email.
 *
 * BUILT HERE FROM CONFIGURATION, never from the request. A `redirectTo` echoed
 * back from a client is an open redirect with a live credential attached to it:
 * the reset token travels in the URL, so anyone who could steer the redirect
 * could have the token delivered to themselves. The client says only which of
 * two apps it is, and this picks the address.
 *
 * These must also be registered in the Supabase dashboard under Authentication
 * → URL Configuration → Redirect URLs. Supabase silently falls back to the Site
 * URL for anything not on that list, which presents as "the reset link goes to
 * the wrong page" rather than as an error.
 */
/**
 * Was this a failure to SEND, rather than a refusal of the request?
 *
 * The two need telling apart because they mean opposite things operationally:
 * a refusal is the system working (a taken address, a weak password), while a
 * send failure is the system silently not working, and the caller cannot be
 * told about it without turning registration into an enumeration oracle.
 *
 * Three signals, because no one of them is sufficient:
 *
 * - 429 is the built-in mailer's hourly cap (`over_email_send_rate_limit`).
 * - 5xx is an upstream send failure. Every way GoTrue refuses the REQUEST
 *   itself — address taken, weak password, malformed body — is a 4xx, so a 5xx
 *   out of a send path is the mail provider, not the caller.
 * - An SMTP reply code (`535 5.7.8 …`) passed through verbatim.
 *
 * The reply-code branch exists because of a real failure this originally
 * missed. A misconfigured Gmail App Password produces
 * `535 "5.7.8 Username and Password not accepted"`, which contains none of the
 * words a keyword match would look for — no "smtp", no "sending", no "mail".
 * Matching prose alone silently filed a total mail outage as an ordinary
 * registration rejection, which is exactly the failure this function exists to
 * prevent. Structure beats vocabulary here.
 *
 * Anything unrecognised still falls through to the ordinary rejection path.
 */
function isDeliveryFailure(error: { status?: number; code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.status === 429) return true;
  if (typeof error.status === "number" && error.status >= 500) return true;
  if (error.code && /rate_limit|email_send|smtp|mail/i.test(error.code)) return true;

  const message = error.message ?? "";
  // An SMTP reply: 3-digit code, optionally followed by an enhanced status
  // code, at the start of the message. Covers 535 auth, 550 rejected, 421
  // unavailable, 454 TLS — none of which say "smtp" in words.
  if (/^\s*"?[45]\d{2}[\s-]/.test(message)) return true;

  return /rate limit|sending|smtp|mailer|confirmation email/i.test(message);
}

function redirectFor(platform: ClientPlatform, path: "auth/confirm" | "auth/reset-password"): string {
  /*
   * CONFIRMATION IGNORES THE PLATFORM. Everything else does not.
   *
   * A confirmation link is read wherever the owner reads their mail, which is
   * very often not the device they registered on: someone who signed up in the
   * app opens Gmail on the same phone, and someone who signed up on a laptop
   * opens it on their phone anyway. Sending a `finsight://` URL to whoever
   * registered on mobile made the link WORK ONLY THERE — on a desktop it is an
   * unhandled scheme, which the browser reports as a broken link.
   *
   * An https URL is handled everywhere and is also the only form that can be
   * claimed by the app: Android App Links and iOS Universal Links are https by
   * definition, so the same address opens the installed app on a phone and the
   * web app when there is no app to open. That is what makes "confirm on
   * whichever device you happen to be holding" true rather than aspirational.
   * The app claim is a deployment-side association (see
   * docs/AUTH-CONFIGURATION.md); when it is missing, the browser handles the
   * link and nothing is lost.
   *
   * Password reset is deliberately NOT changed. It has no cross-device story to
   * fix — the person asking for it is sitting in front of the client they asked
   * from — and its redirect targets are separately allow-listed in Supabase.
   */
  if (path === "auth/confirm") return `${env.WEB_APP_URL.replace(/\/+$/, "")}/auth/confirm`;
  const base = platform === "mobile" ? env.MOBILE_APP_URL : `${env.WEB_APP_URL.replace(/\/+$/, "")}/`;
  return `${base}${path}`;
}

/**
 * Checks a password without leaving a session behind.
 *
 * Every re-authentication in this file goes through here. The `signOut` in the
 * `finally` is the part that is easy to omit and was omitted: each verification
 * mints a real session with a refresh token, and one discarded per password
 * change accumulates indefinitely on the account — sessions the owner never
 * created, cannot see, and cannot end. Verifying a password must not be a way
 * of creating one.
 */
async function verifyPassword(email: string, password: string): Promise<boolean> {
  const client = createPasswordAuthClient();
  try {
    let error: { status?: number; name?: string } | null;
    try {
      ({ error } = await client.auth.signInWithPassword({ email, password }));
    } catch (failure) {
      if (isAuthUnreachable(failure as { status?: number; name?: string })) {
        throw new ApiError(503, "Authentication is unavailable right now. Please try again shortly.", {
          code: "AUTH_PROVIDER_UNAVAILABLE",
        });
      }
      throw failure;
    }
    if (isAuthUnreachable(error)) {
      throw new ApiError(503, "Authentication is unavailable right now. Please try again shortly.", {
        code: "AUTH_PROVIDER_UNAVAILABLE",
      });
    }
    return !error;
  } finally {
    await client.auth.signOut({ scope: "local" }).catch(() => undefined);
  }
}

/**
 * The single answer registration gives, whatever actually happened.
 *
 * It is the same for a brand-new address, an address that is already
 * registered, and an address Supabase rejected — because any difference between
 * those is a way to ask this endpoint whether a given person banks with us.
 * The real outcome goes to the security log against the request id.
 *
 * This wording is only honest because confirmation is real: nothing below
 * issues a session, so "we've sent a confirmation email" is the whole of what
 * happened in every branch.
 */
// Web and mobile both confirm with the emailed code now, so they get the same words.
function registrationAcknowledgement(_platform: ClientPlatform) {
  return { message: "If that address can be registered, we've sent it a verification code. Check your inbox to finish setting up your account." };
}

export async function registerUser(input: RegisterInput, platform: ClientPlatform = "web") {
  securityEvent("register.started", { email: input.email });

  /*
   * OBSERVED, NOT REFUSED. See the note on `registerSchema` for why blocking on
   * this was removed: a hand-kept list misses anyone actually trying and
   * silently turns away the occasional real owner on a small provider.
   *
   * It stays as a tripwire because the signal is free and the alternative is
   * having no idea. One of these a month is noise. A hundred in an afternoon is
   * account farming, and the response to that is a rate limit or a CAPTCHA —
   * decisions that need evidence, which this is.
   */
  if (isDisposableEmail(input.email)) {
    securityEvent("register.disposable_domain", { email: input.email });
  }

  /*
   * OUR OWN ANSWER to "is this address taken", asked before Supabase is.
   *
   * Everything below used to rest on GoTrue's empty-`identities` convention
   * (see the note further down) — a behaviour of a hosted service, undocumented
   * as a contract, and one that changes shape with a DASHBOARD SETTING this
   * repository cannot see or enforce. With confirmation switched off it stops
   * being the signal at all. Depending on it alone meant our uniqueness was
   * enforced by somebody else's configuration, and the failure mode was silent:
   * a duplicate registration that looked like it worked.
   *
   * The profile mirror is a fact we own, backed by the unique index on
   * `User_Email`. Checking it first is not a replacement for that index — a
   * check-then-insert always has a window, and the constraint is what closes it
   * (handled below) — it is what makes the ORDINARY case decidable here rather
   * than remotely.
   *
   * Note the answer is the neutral acknowledgement, not an error. "That email
   * is already registered" is a working oracle for whether a given person banks
   * with us, and the whole endpoint is built to refuse that question.
   */
  const alreadyRegistered = await prisma.user.findUnique({ where: { email: input.email } });
  if (alreadyRegistered) {
    securityEvent("register.rejected", { email: input.email, reason: "address already has a profile" });
    return registrationAcknowledgement(platform);
  }

  const { data, error } = await createAnonAuthClient().auth.signUp({
    email: input.email,
    password: input.password,
    options: { emailRedirectTo: redirectFor(platform, "auth/confirm") },
  });

  if (error || !data.user) {
    /*
     * A weak-password rejection is surfaced; everything else is swallowed.
     *
     * The distinction is whether the message says anything about the ADDRESS.
     * "Password should be at least N characters" describes what the person just
     * typed and is useless to someone probing for accounts — hiding it behind
     * the neutral acknowledgement would strand them on a form that silently
     * never works. "User already registered" describes someone else's account
     * and is exactly what must not come back.
     */
    /*
     * A failure to DELIVER is not a rejection of the address, and must not be
     * filed as one.
     *
     * `register.rejected` is the routine, high-volume event — "that address
     * already has a profile" fires on every duplicate signup — so a mail
     * outage buried in it is unalertable in practice. It is also the failure
     * with the worst presentation: the caller still gets the neutral
     * acknowledgement (it must, or registration becomes an enumeration
     * oracle), so the owner is told to check an inbox nothing was ever sent
     * to. The recovery paths already separate this as
     * `recovery.delivery_failed`, which docs/AUTH-CONFIGURATION.md says to
     * alert on; registration was the one send that had no equivalent.
     *
     * The common trigger is not an outage but Supabase's built-in mailer,
     * which is capped at a few messages an hour and answers 429 past that.
     */
    if (isDeliveryFailure(error)) {
      securityEvent("recovery.delivery_failed", {
        email: input.email,
        kind: "registration",
        reason: error?.message ?? "unknown mailer failure",
      });
      return registrationAcknowledgement(platform);
    }

    securityEvent("register.rejected", { email: input.email, reason: error?.message ?? "no user returned" });
    if (error?.code === "weak_password" || /password/i.test(error?.message ?? "")) {
      throw new ApiError(400, error?.message ?? "Choose a stronger password.");
    }
    return registrationAcknowledgement(platform);
  }

  /*
   * How GoTrue says "that address is already taken" without saying it.
   *
   * Signing up an existing address returns 200 with a user-shaped object whose
   * `identities` array is empty, and sends the real owner a "someone tried to
   * register your address" email. Reading it is what lets us skip creating a
   * second profile row without ever branching visibly to the caller.
   */
  if ((data.user.identities?.length ?? 0) === 0) {
    securityEvent("register.rejected", { email: input.email, reason: "address already registered" });
    return registrationAcknowledgement(platform);
  }

  /*
   * `email_confirmed_at` already set means the PROJECT has email confirmation
   * switched off in the dashboard — a setting this repository cannot enforce.
   * Rather than mint accounts that are stuck at PENDING_VERIFICATION forever
   * because no confirmation email will ever arrive, the account is created
   * usable and the misconfiguration is logged loudly.
   */
  const confirmationDisabled = Boolean(data.user.email_confirmed_at);
  if (confirmationDisabled) {
    securityEvent("register.rejected", {
      email: input.email,
      reason:
        "Supabase returned an already-confirmed user: email confirmation appears to be DISABLED for this project. " +
        "Enable Authentication → Providers → Email → Confirm email, or registration does not prove ownership.",
    });
  }

  try {
    await prisma.user.create({
      data: {
        authId: data.user.id,
        firstName: input.firstName,
        middleName: input.middleName,
        lastName: input.lastName,
        suffix: input.suffix,
        email: input.email,
        phoneNumber: input.phoneNumber,
        status: confirmationDisabled ? AccountStatus.ACTIVE : AccountStatus.PENDING_VERIFICATION,
      },
    });
  } catch (err) {
    /*
     * COMPENSATION, and it has to cover both systems.
     *
     * The previous version deleted the Supabase user and left the Prisma row,
     * whose unique email then blocked every retry — an account that could
     * neither be used nor recreated without someone opening a database console.
     * Here the Prisma insert is the last thing to happen, so there is only ever
     * the auth user to undo; `deleteMany` is belt-and-braces for the case where
     * the failure was a timeout on a write that actually landed.
     */
    await prisma.user.deleteMany({ where: { authId: data.user.id } }).catch(() => undefined);
    await supabaseAdmin.auth.admin.deleteUser(data.user.id).catch(() => undefined);
    securityEvent("register.rolled_back", {
      email: input.email,
      reason: err instanceof Error ? err.message : "profile insert failed",
    });

    /*
     * P2002 on this insert means the unique index caught a duplicate the
     * lookup above did not — the window between the two, or a profile whose
     * auth identity had been removed from Supabase separately. Either way the
     * address IS registered, so the answer has to be the one every other
     * "already registered" branch gives.
     *
     * Answering 500 here, as this used to, put the enumeration oracle back
     * regardless of everything else in this function: a taken address got a
     * server error and a free one got the acknowledgement, which is a reliable
     * way to ask this endpoint about any address you like. The rollback above
     * has already run, so nothing is left behind by returning quietly.
     */
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      securityEvent("register.rejected", { email: input.email, reason: "address already registered (unique constraint)" });
      return registrationAcknowledgement(platform);
    }

    throw new ApiError(500, "Could not finish creating your account. Please try again.");
  }

  return registrationAcknowledgement(platform);
}

/**
 * Sends the confirmation email again.
 *
 * Answers identically whether or not there is anything to resend, for the same
 * reason registration does — and resending is otherwise a cleaner enumeration
 * oracle than registration itself, since it has no side effect to hide behind.
 */
export async function resendVerification(email: string, platform: ClientPlatform = "web") {
  const user = await prisma.user.findUnique({ where: { email } });
  if (user?.status === AccountStatus.PENDING_VERIFICATION) {
    const { error } = await createAnonAuthClient().auth.resend({
      type: "signup",
      email,
      options: { emailRedirectTo: redirectFor(platform, "auth/confirm") },
    });
    if (error) {
      securityEvent("recovery.delivery_failed", { email, kind: "verification", reason: error.message });
    } else {
      securityEvent("verification.resent", { userId: user.id, email });
    }
  }
  return registrationAcknowledgement(platform);
}

/**
 * Turns a confirmed email into a usable account.
 *
 * The client sends the access token it got from the confirmation link rather
 * than any identifier of its own choosing: the token is the only part of that
 * exchange the client cannot forge, and `getUser` verifies it against Supabase.
 * Trusting a user id in the body would let anyone activate any pending account.
 */
export async function confirmEmail(accessToken: string) {
  const { data, error } = await supabaseAdmin.auth.getUser(accessToken);
  if (error || !data.user) {
    throw new ApiError(400, "That confirmation link has expired or has already been used. Request a new one below.");
  }
  if (!data.user.email_confirmed_at) {
    throw new ApiError(400, "That link did not confirm your email address. Request a new one below.");
  }

  let user = await prisma.user.findUnique({ where: { authId: data.user.id } });
  if (!user) {
    throw new ApiError(404, "There is no FinSight profile for this account.");
  }

  if (user.status === AccountStatus.PENDING_VERIFICATION) {
    await transition(user, AccountStatus.ACTIVE, { reason: "email confirmed" });
    securityEvent("register.verified", { userId: user.id, email: user.email });
    user = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  }

  /*
   * A confirmed address is not automatically a usable account.
   *
   * Everything else this function does assumes the only reason a row sits at
   * PENDING_VERIFICATION is an unconfirmed address — but SUSPENDED and the
   * deletion states are reachable too, and now that the caller turns a
   * successful response straight into a signed-in session, saying "you are
   * confirmed" to one of those would be handing out a session the login path
   * refuses. Same gate, same wording, one place further forward.
   */
  if (!isUsable(user.status)) {
    securityEvent("login.refused_status", { userId: user.id, email: user.email, status: user.status });
    throw new ApiError(403, statusRefusal(user.status));
  }

  /*
   * WHY THE PROFILE COMES BACK. The caller is about to decide where to put
   * someone who has just proved their address, and the two destinations —
   * finish setting up your business, or your dashboard — are the same
   * distinction the signed-in route guards already make from the business
   * profile list. Answering it here saves the client a round trip at the one
   * moment it has nothing on screen yet, and it is the same fact either way:
   * `needsOnboarding` is "this account has no business profile", not a new flag.
   */
  const businessProfiles = await prisma.businessProfile.count({ where: { userId: user.id } });

  // Idempotent on purpose: mail clients pre-fetch links, and a second click
  // should say "you're all set", not "that link is invalid".
  return {
    message: "Your email address is confirmed.",
    profile: toProfile(user),
    needsOnboarding: businessProfiles === 0,
  };
}

/**
 * Mints the one-time code that carries a session from the web app into the
 * installed mobile app.
 *
 * Authenticated by the access token the caller already holds — the same token
 * the confirmation link delivered, or an ordinary session's — so this can only
 * ever hand out a session the caller was already holding. It is not a way to
 * obtain one.
 *
 * See lib/authHandoff.ts for why the code is stored as a hash and the refresh
 * token as ciphertext, and why neither ever appears in the URL.
 */
export async function createSessionHandoff(accessToken: string, refreshToken: string) {
  const { data, error } = await supabaseAdmin.auth.getUser(accessToken);
  if (error || !data.user) {
    throw new ApiError(401, "That session is no longer valid. Log in again to continue.");
  }

  const user = await prisma.user.findUnique({ where: { authId: data.user.id } });
  if (!user) {
    throw new ApiError(404, "There is no FinSight profile for this account.");
  }
  if (!isUsable(user.status)) {
    securityEvent("login.refused_status", { userId: user.id, email: user.email, status: user.status });
    throw new ApiError(403, statusRefusal(user.status));
  }

  const { code, codeHash } = newHandoffCode();
  const expiresAt = new Date(Date.now() + HANDOFF_TTL_SECONDS * 1000);

  // The per-user lock makes concurrent issuers leave exactly one live code.
  await prisma.$transaction(async (tx) => {
    await lockDuplicateKey(tx, user.id, "auth-handoff-issue:v1");
    await tx.authHandoff.deleteMany({ where: { userId: user.id } });
    await tx.authHandoff.create({
      data: { codeHash, userId: user.id, refreshTokenCipher: seal(refreshToken), expiresAt },
    });
  });

  securityEvent("handoff.issued", { userId: user.id, email: user.email });
  // Opportunistic, unawaited: there is no volume here worth a scheduled job,
  // and the caller is mid-handoff — it must not wait on a housekeeping delete.
  void purgeExpiredHandoffs();
  return { code, expiresInSeconds: HANDOFF_TTL_SECONDS };
}

/**
 * Redeems a handoff code for a real session, once.
 *
 * SINGLE USE IS ENFORCED BY THE UPDATE, not by a read followed by a write. Two
 * exchanges of the same code arriving together — a retried request, a link
 * opened twice — would both pass a read-then-check and both mint a session; the
 * conditional update means exactly one of them changes a row, and the other
 * sees a dead code.
 *
 * The refresh token is then SPENT rather than returned: refreshing rotates it,
 * so the copy sealed in the row is invalid the moment this succeeds, and the
 * caller gets a session nothing else has a handle on.
 */
export async function exchangeSessionHandoff(code: string) {
  const dead = new ApiError(400, "That link has expired or has already been used. Log in to continue.");

  const codeHash = hashHandoffCode(code);
  const claimed = await prisma.authHandoff.updateMany({
    where: { codeHash, consumedAt: null, expiresAt: { gt: new Date() } },
    data: { consumedAt: new Date() },
  });
  if (claimed.count !== 1) throw dead;

  const row = await prisma.authHandoff.findUnique({ where: { codeHash } });
  if (!row) throw dead;

  /*
   * Deleted rather than left to expire: once it has done its one job the
   * ciphertext it holds is dead weight. But NOT before the session exists.
   *
   * It used to be deleted here, immediately after the claim and before Auth
   * was called at all. A few seconds of Auth being unreachable therefore
   * destroyed a code that was still perfectly valid, and the owner — who did
   * nothing wrong and has a link that has not expired — was told "that link
   * has expired or has already been used" and had to go back to the browser
   * and start the handoff again.
   */
  const discard = () => prisma.authHandoff.delete({ where: { id: row.id } }).catch(() => undefined);

  const refreshToken = openSealed(row.refreshTokenCipher);
  if (!refreshToken) {
    await discard();
    throw dead;
  }

  const client = createAnonAuthClient();
  const { data, error } = await client.auth.refreshSession({ refresh_token: refreshToken });
  if (error || !data.session || !data.user) {
    securityEvent("handoff.failed", { userId: row.userId, reason: error?.message ?? "no session" });
    if (isAuthUnreachable(error)) {
      /*
       * Auth never gave a verdict, so neither do we. Releasing the claim lets
       * the same code be spent once, later, inside the two minutes it already
       * had — the single-use guarantee is the conditional update above, and a
       * redemption that produced no session spent nothing. A code that Auth
       * actually REFUSED is not released: that is an answer, and the row dies
       * with it.
       */
      await prisma.authHandoff
        .updateMany({ where: { id: row.id, consumedAt: { not: null } }, data: { consumedAt: null } })
        .catch(() => undefined);
      throw new ApiError(503, "We could not sign you in. Open the link again in a moment.");
    }
    await discard();
    throw dead;
  }
  await discard();

  const user = await prisma.user.findUnique({ where: { id: row.userId } });
  if (!user || user.authId !== data.user.id) throw dead;
  if (!isUsable(user.status)) {
    securityEvent("login.refused_status", { userId: user.id, email: user.email, status: user.status });
    throw new ApiError(403, statusRefusal(user.status));
  }

  const businessProfiles = await prisma.businessProfile.count({ where: { userId: user.id } });
  securityEvent("handoff.redeemed", { userId: user.id, email: user.email });
  return { profile: toProfile(user), session: data.session, needsOnboarding: businessProfiles === 0 };
}

/**
 * Clears handoff rows nobody came back for.
 *
 * They are harmless — expired and sealed — but they are session material, and
 * session material that is kept is session material that can be stolen. Called
 * opportunistically rather than on a timer; there is no volume here worth a
 * scheduled job.
 */
export async function purgeExpiredHandoffs() {
  await prisma.authHandoff.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => undefined);
}

/** Provision Google users only after Supabase verifies their identity and email. */
export async function loginWithGoogle(accessToken: string) {
  const { data, error } = await supabaseAdmin.auth.getUser(accessToken);
  if (isAuthUnreachable(error)) {
    throw new ApiError(503, "We couldn't confirm your Google sign-in. Please try again in a moment.");
  }
  if (error || !data.user) {
    throw new ApiError(401, "Your Google sign-in has expired. Please try again.");
  }

  const authUser = data.user;
  const email = normalizeEmail(authUser.email ?? "");
  const googleIdentity = authUser.identities?.find((identity) =>
    identity.provider === "google" &&
    identity.identity_data?.email_verified === true &&
    typeof identity.identity_data?.email === "string" &&
    normalizeEmail(identity.identity_data.email) === email,
  );
  if (!googleIdentity || !authUser.email_confirmed_at || !email || email.length > 150) {
    throw new ApiError(403, "Use a Google account with a verified email address to continue.");
  }

  let user = await prisma.user.findUnique({ where: { authId: authUser.id } });
  if (!user) {
    // Email alone must never attach a different Auth identity to existing records.
    const existingEmail = await prisma.user.findUnique({ where: { email } });
    if (existingEmail && existingEmail.authId !== authUser.id) {
      throw new ApiError(409, "This email already has a FinSight account. Sign in with its existing method.");
    }
    user = existingEmail;
  }
  if (!user) {
    const metadata = googleIdentity.identity_data ?? {};
    const displayText = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 100) : "";
    const fullName = displayText(metadata.full_name || metadata.name).split(/\s+/).filter(Boolean);
    try {
      user = await prisma.user.create({
        data: {
          authId: authUser.id,
          email,
          firstName: displayText(metadata.given_name) || fullName[0] || "Business owner",
          lastName: displayText(metadata.family_name) || fullName.slice(1).join(" ").slice(0, 100),
          status: AccountStatus.ACTIVE,
        },
      });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") throw err;
      // A concurrent callback may have created this same identity; never adopt an email collision.
      user = await prisma.user.findUnique({ where: { authId: authUser.id } });
      if (!user) {
        throw new ApiError(409, "This email already has a FinSight account. Sign in with its existing method.");
      }
    }
  }

  if (user.status === AccountStatus.PENDING_VERIFICATION) {
    user = await transition(user, AccountStatus.ACTIVE, { reason: "email confirmed by Google" });
    securityEvent("register.verified", { userId: user.id, email: user.email, via: "google" });
  }
  if (!isUsable(user.status)) {
    securityEvent("login.refused_status", { userId: user.id, email: user.email, status: user.status });
    throw new ApiError(403, statusRefusal(user.status));
  }

  const businessProfiles = await prisma.businessProfile.count({ where: { userId: user.id } });
  securityEvent("login.succeeded", { userId: user.id, email: user.email, via: "google" });
  return { profile: toProfile(user), needsOnboarding: businessProfiles === 0 };
}

const SIGN_IN_UNAVAILABLE = "Sign-in is unavailable right now. Please try again in a moment.";

export async function loginUser(input: LoginInput) {
  let result: Awaited<ReturnType<ReturnType<typeof createPasswordAuthClient>["auth"]["signInWithPassword"]>>;
  try {
    result = await createPasswordAuthClient().auth.signInWithPassword({
      email: input.email,
      password: input.password,
    });
  } catch (failure) {
    if (isAuthUnreachable(failure as { status?: number; name?: string })) {
      throw new ApiError(503, SIGN_IN_UNAVAILABLE, { code: "AUTH_PROVIDER_UNAVAILABLE" });
    }
    throw failure;
  }
  const { data, error } = result;

  if (error || !data.session) {
    securityEvent("login.failed", { email: input.email, reason: error?.message ?? "no session" });
    // Auth never answered; calling the password wrong would send the owner to reset it.
    if (isAuthUnreachable(error)) {
      throw new ApiError(503, SIGN_IN_UNAVAILABLE, { code: "AUTH_PROVIDER_UNAVAILABLE" });
    }
    // Google-created accounts have no FinSight password. Every failure gets the same hint, so it reveals nothing about the address.
    throw new ApiError(
      401,
      "Invalid email or password. If you signed up with Google, use Continue with Google, or choose Forgot password? to set a password.",
    );
  }

  // `let` because the reconciliation below may re-read it after a status change.
  let user = await prisma.user.findUnique({ where: { authId: data.user.id } });
  if (!user) {
    securityEvent("login.failed", { email: input.email, reason: "no FinSight profile for auth user" });
    throw new ApiError(401, "Invalid email or password");
  }

  /*
   * SELF-HEAL: Supabase says the address is confirmed, our mirror says it is not.
   *
   * `status` is a CACHE of a fact that lives in GoTrue, and the only thing that
   * normally refreshes it is `confirmEmail` — which runs in the browser, after
   * the confirmation link redirects back into the app. Every step of that
   * return trip can fail without the address being any less confirmed: the
   * redirect URL not on Supabase's allow-list (it silently falls back to the
   * Site URL), the web app not running at WEB_APP_URL, a mail scanner spending
   * the one-time token before the owner clicks, a closed tab.
   *
   * When that happened the account was UNRECOVERABLE by design. Resending does
   * nothing, because GoTrue will not re-send a signup confirmation to an
   * address it already considers confirmed; re-registering does nothing, because
   * an existing address returns the neutral acknowledgement without sending
   * mail. Both silences are deliberate and correct, and together they left the
   * owner locked out with no path back and nothing on screen to explain it.
   *
   * Trusting `email_confirmed_at` here weakens nothing: it is the same
   * authority `confirmEmail` consults, delivered over the same admin channel,
   * and it is only read after a correct password. This is the cache catching up
   * with the truth, not a new way to become confirmed.
   */
  if (user.status === AccountStatus.PENDING_VERIFICATION && data.user.email_confirmed_at) {
    await transition(user, AccountStatus.ACTIVE, { reason: "email confirmed (reconciled at login)" });
    securityEvent("register.verified", { userId: user.id, email: user.email, via: "login reconciliation" });
    user = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  }

  /*
   * The status gate. Reached only after a correct password, so the specific
   * reason can be given — the person on the other end has already proved the
   * account is theirs.
   */
  if (!isUsable(user.status)) {
    securityEvent("login.refused_status", { userId: user.id, email: user.email, status: user.status });
    throw new ApiError(403, statusRefusal(user.status));
  }

  securityEvent("login.succeeded", { userId: user.id, email: user.email });
  return { profile: toProfile(user), session: data.session };
}

/**
 * Ends sessions for the token's owner.
 *
 * `local` is the default because "Log out" means this device. Global sign-out
 * was the old behaviour and it meant that logging out at the shop counter also
 * signed the owner out of the phone in their pocket, with nothing on screen to
 * say so. "Log out everywhere" is now a separate, deliberate action.
 */
type SessionRevocationScope = "local" | "global" | "others";

async function revokeSessions(
  accessToken: string,
  scope: SessionRevocationScope,
  detail: Record<string, unknown> = {},
): Promise<boolean> {
  // Before the call, and whatever its outcome: a revocation must never leave
  // this process still honouring the token from its verified-token cache.
  evictTokenOwner(accessToken);

  let error: { message?: string } | null;
  try {
    ({ error } = await supabaseAdmin.auth.admin.signOut(accessToken, scope));
  } catch {
    securityEvent("sessions.revoke_failed", { ...detail, scope, failureKind: "request-failed" });
    return false;
  }

  if (error) {
    securityEvent("sessions.revoke_failed", { ...detail, scope, failureKind: "provider-error" });
    return false;
  }

  securityEvent("sessions.revoked", { ...detail, scope });
  return true;
}

export async function logoutUser(accessToken: string, scope: "local" | "global" = "local") {
  const revoked = await revokeSessions(accessToken, scope);
  if (!revoked && scope === "global") {
    throw new ApiError(502, "Could not sign out everywhere right now. Please try again.");
  }
}

export async function requestPasswordRecovery(email: string, platform: ClientPlatform = "web") {
  securityEvent("recovery.requested", { email });

  /*
   * The CALLER is always told the same thing — see the controller — but the
   * failure is no longer thrown away.
   *
   * Swallowing it silently meant an expired SMTP credential or a project over
   * its mail quota looked exactly like a working system: every owner asking for
   * a reset got "check your inbox", nothing arrived, and no signal existed
   * anywhere that anything was wrong. Anonymity is owed to the visitor, not to
   * our own operations.
   */
  /*
   * STARTED HERE, NOT AWAITED HERE — and that is a property of what this
   * endpoint is, not a shortcut.
   *
   * The caller is told the same sentence whatever happens: delivered, failed
   * to send, address not registered. That is deliberate (an answer that varied
   * would be an account-enumeration oracle), and it means the response does not
   * depend on the send in any way — so waiting for the send only makes the
   * owner watch a spinner for the length of an SMTP conversation.
   *
   * That wait was not theoretical. A reset request on this route already pays
   * for two sequential DB-backed rate-limit writes before reaching this line,
   * and against a hosted Postgres those alone run to seconds; adding a mail
   * round trip on top pushed the whole request past the point where browsers
   * and proxies start abandoning it. The observed failure was a request the
   * client dropped at ~6s, which surfaced to the owner as "Network Error" on a
   * request the server was still perfectly happy to answer.
   *
   * The call is MADE synchronously — only its result is handled later — so
   * ordering against anything that observes the call is unchanged.
   *
   * `.catch` is not optional. `resetPasswordForEmail` reports mail failures in
   * `error` rather than by throwing, but the transport underneath it can still
   * reject, and an unhandled rejection here would take the process down.
   */
  void supabaseAdmin.auth
    .resetPasswordForEmail(email, { redirectTo: redirectFor(platform, "auth/reset-password") })
    .then(({ error }) => {
      if (error) {
        securityEvent("recovery.delivery_failed", { email, kind: "password-reset", reason: error.message });
      }
    })
    .catch((err: unknown) => {
      securityEvent("recovery.delivery_failed", {
        email,
        kind: "password-reset",
        reason: err instanceof Error ? err.message : "send threw",
      });
    });
}

/**
 * Finishes a reset: the new password is already set, this cleans up after it.
 *
 * The password change itself happens on the client, against the recovery token,
 * because that token is the only credential in play and it must not be sent to
 * us. What the client cannot do is revoke the sessions that existed before —
 * the whole point of a reset is often that somebody else is holding one.
 */
export async function completePasswordReset(accessToken: string) {
  const { data, error } = await supabaseAdmin.auth.getUser(accessToken);
  if (error || !data.user) {
    throw new ApiError(401, "That reset link is no longer valid.");
  }

  const user = await prisma.user.findUnique({ where: { authId: data.user.id } });
  if (!user) {
    throw new ApiError(404, "There is no FinSight profile for this account.");
  }

  /*
   * A reset also confirms the address: the link only arrives in the inbox, so
   * completing one proves the same thing the confirmation email asks for.
   * Without this, anyone who registered and then used "forgot password" instead
   * of the confirmation link would be stuck at PENDING_VERIFICATION with a
   * working password and no way in.
   */
  if (user.status === AccountStatus.PENDING_VERIFICATION) {
    await transition(user, AccountStatus.ACTIVE, { reason: "email proven by password reset" });
    securityEvent("register.verified", { userId: user.id, email: user.email });
  }

  // A Google-only account that resets now has a password; record it so Settings stops offering "Set a password".
  if (!accountHasPassword(data.user)) {
    await supabaseAdmin.auth.admin
      .updateUserById(data.user.id, { app_metadata: { finsight_has_password: true } })
      .catch(() => undefined);
  }

  const refreshSessionsRevoked = await revokeSessions(accessToken, "global", {
    userId: user.id,
    reason: "password reset",
  });
  securityEvent("password.changed", { userId: user.id, email: user.email, via: "reset" });

  return {
    message: "Your password has been changed. Log in with it to continue.",
    refreshSessionsRevoked,
  };
}

/**
 * Changes a password for someone who is already signed in.
 *
 * SESSION POLICY, applied identically here and on both clients: the session
 * doing the changing survives and every other refresh session is revoked. The
 * person who just proved they know the current password should not be thrown
 * back to a login form for having done the right thing. Already-issued access
 * JWTs remain valid until their configured expiry, as Supabase documents.
 *
 * `others` is passed explicitly rather than relied upon as a side effect of the
 * password update. The mobile client used to sign itself out on the belief that
 * Supabase revoked sessions automatically on an admin password change — it does
 * not, so that belief left every other device signed in while inconveniencing
 * the only device that was entitled to stay.
 */
export async function changePassword(
  userId: number,
  currentPassword: string,
  newPassword: string,
  accessToken: string,
) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new ApiError(404, "Profile not found");
  }

  // A valid access token alone isn't enough — a leaked or borrowed token
  // shouldn't be able to lock the real owner out of their own account.
  if (!(await verifyPassword(user.email, currentPassword))) {
    securityEvent("login.failed", { userId, email: user.email, reason: "wrong current password on change" });
    throw new ApiError(400, "Current password is incorrect");
  }

  const revoked = await revokeSessions(accessToken, "others", {
    userId,
    reason: "password change",
  });
  if (!revoked) {
    throw new ApiError(502, "Could not securely finish changing your password. Please try again.");
  }

  const { error } = await supabaseAdmin.auth.admin.updateUserById(user.authId, { password: newPassword });
  if (error) {
    throw new ApiError(400, error.message);
  }

  securityEvent("password.changed", { userId, email: user.email, via: "profile" });
}

/** How recently a session must have signed in before it may add a first password. */
export const SET_PASSWORD_MAX_SIGN_IN_AGE_SECONDS = 10 * 60;

type AuthUserPasswordView = {
  identities?: { provider: string }[] | null;
  app_metadata?: Record<string, unknown> | null;
};

/**
 * Email/password sign-ups carry an "email" identity. Google-only accounts do not,
 * and adding a password later does not add one, so that case is marked in
 * app_metadata (writable only with the service key).
 */
function accountHasPassword(authUser: AuthUserPasswordView): boolean {
  return (authUser.identities ?? []).some((identity) => identity.provider === "email")
    || authUser.app_metadata?.finsight_has_password === true;
}

async function passwordAccount(userId: number, accessToken: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new ApiError(404, "Profile not found");
  const { data, error } = await supabaseAdmin.auth.getUser(accessToken);
  if (isAuthUnreachable(error)) {
    throw new ApiError(503, "Authentication is unavailable right now. Please try again shortly.", {
      code: "AUTH_PROVIDER_UNAVAILABLE",
    });
  }
  if (error || !data.user || data.user.id !== user.authId) {
    throw new ApiError(401, "Invalid or expired session");
  }
  return { user, hasPassword: accountHasPassword(data.user) };
}

export async function getPasswordStatus(userId: number, accessToken: string) {
  const { hasPassword } = await passwordAccount(userId, accessToken);
  return { hasPassword };
}

/** Seconds-since-epoch of the newest sign-in recorded in the token's `amr` claim. */
function lastSignInAt(accessToken: string): number | null {
  try {
    // The middleware has already verified this token; only its claims are read here.
    const claims = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8"));
    const times = Array.isArray(claims.amr)
      ? claims.amr.map((entry: { timestamp?: unknown }) => entry?.timestamp).filter((t: unknown) => typeof t === "number")
      : [];
    return times.length ? Math.max(...times) : null;
  } catch {
    return null;
  }
}

/**
 * Adds a first password to an account that has none (one created with Google).
 *
 * There is no current password to prove, so a fresh sign-in stands in for it: a
 * leaked or long-lived token must not be able to plant a password the owner
 * does not know.
 */
export async function setFirstPassword(userId: number, newPassword: string, accessToken: string) {
  const { user, hasPassword } = await passwordAccount(userId, accessToken);
  if (hasPassword) {
    throw new ApiError(409, "This account already has a password. Change it with your current password instead.");
  }
  const signedInAt = lastSignInAt(accessToken);
  if (signedInAt === null || Date.now() / 1000 - signedInAt > SET_PASSWORD_MAX_SIGN_IN_AGE_SECONDS) {
    throw new ApiError(
      403,
      "For your security, sign out and sign in with Google again, then set your password within 10 minutes.",
      { code: "REAUTH_REQUIRED" },
    );
  }

  const revoked = await revokeSessions(accessToken, "others", { userId, reason: "password set" });
  if (!revoked) {
    throw new ApiError(502, "Could not securely finish setting your password. Please try again.");
  }

  const { error } = await supabaseAdmin.auth.admin.updateUserById(user.authId, {
    password: newPassword,
    app_metadata: { finsight_has_password: true },
  });
  if (error) {
    throw new ApiError(400, error.message);
  }

  securityEvent("password.changed", { userId, email: user.email, via: "first-password" });
}

/**
 * ADDITIVE ONLY. `preferences` is a new key alongside everything GET /auth/me
 * already returned; nothing was renamed or removed, because mobile ships
 * against the old shape today and has to keep working until its own change
 * lands. The sibling writers (updateProfile, updateAvatar) deliberately keep
 * returning the bare identity block — preferences are changed through
 * updatePreferences, and widening those responses would change a contract two
 * clients already depend on for no gain.
 */
export async function getProfile(userId: number) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new ApiError(404, "Profile not found");
  }
  return { ...toProfile(user), preferences: toPreferences(user) };
}

/**
 * Writes the caller's own preferences, leaving unmentioned fields untouched.
 *
 * `where: { id: userId }` is the whole authorisation story, and it is enough
 * because userId comes from the verified token rather than from the request
 * body. There is no id parameter anywhere on this surface, so a body naming
 * someone else's account has nowhere to put it.
 */
export async function updatePreferences(userId: number, input: UpdatePreferencesInput) {
  const user = await prisma.user.update({
    where: { id: userId },
    data: input,
  });
  return toPreferences(user);
}

export async function updateProfile(userId: number, input: UpdateProfileInput) {
  const user = await prisma.user.update({
    where: { id: userId },
    data: input,
  });
  return toProfile(user);
}

export async function updateAvatar(userId: number, buffer: Buffer, mimetype: string, originalname: string) {
  const validatedImage = await validatePublicImageUpload(buffer, mimetype);
  const result = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ status: AccountStatus; avatarUrl: string | null }>>(Prisma.sql`
      SELECT "User_Status" AS status, "User_AvatarURL" AS "avatarUrl"
      FROM "User"
      WHERE "User_ID" = ${userId}
      FOR UPDATE
    `);
    const existing = rows[0];
    if (!existing) throw new ApiError(404, "Profile not found");
    if (!isUsable(existing.status)) {
      throw new ApiError(403, statusRefusal(existing.status), { code: "ACCOUNT_NOT_ACTIVE" });
    }

    const avatarUrl = await uploadUserAvatar(userId, buffer, mimetype, originalname, validatedImage);
    const user = await tx.user.update({ where: { id: userId }, data: { avatarUrl } });
    return { user, previousUrl: existing.avatarUrl, avatarUrl };
  }, { timeout: PUBLIC_IMAGE_UPLOAD_TRANSACTION_TIMEOUT_MS });

  const previousPath = result.previousUrl ? publicImagePathFromUrl(result.previousUrl) : null;
  const currentPath = publicImagePathFromUrl(result.avatarUrl);
  if (result.previousUrl && previousPath && previousPath !== currentPath) {
    await deletePublicImageUrl(result.previousUrl);
  }
  // Keep whatever a later upload has since committed, too.
  const latest = await prisma.user.findUnique({ where: { id: userId }, select: { avatarUrl: true } });
  await deleteSupersededPublicImages(`users/${userId}`, [
    currentPath,
    latest?.avatarUrl ? publicImagePathFromUrl(latest.avatarUrl) : null,
  ]);
  const { user } = result;
  return toProfile(user);
}

/**
 * Starts a deletion. Does not perform one.
 *
 * WHY THIS RETURNS BEFORE ANYTHING IS DESTROYED. Deletion used to run inline:
 * storage objects, then the auth user, then the database row. Each step is
 * irreversible and the request could end between any two of them, so a dropped
 * connection or a Supabase blip left an account whose receipts had been shredded
 * but which still logged in, or an unreachable pile of records with no way to
 * sign in and remove them. Neither state is one an owner can get themselves out
 * of.
 *
 * Now the request does the two things that must be synchronous and immediate —
 * prove it is the owner, and end their access — and a retryable worker does the
 * destroying, recording how far it got so a crash resumes rather than restarts.
 */
export async function deleteAccount(userId: number, currentPassword: string): Promise<{ message: string }> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new ApiError(404, "Profile not found");
  // Self-deletion would skip the admin audit log and the last-administrator check.
  if (user.role === UserRole.ADMIN) {
    throw new ApiError(409, "Administrator accounts can't be deleted here. Remove the admin role from the server console first.");
  }

  if (!(await verifyPassword(user.email, currentPassword))) {
    securityEvent("login.failed", { userId, email: user.email, reason: "wrong password on account deletion" });
    throw new ApiError(400, "Current password is incorrect");
  }

  await transition(user, AccountStatus.DELETION_PENDING, {
    reason: "owner requested deletion",
    data: {
      deletionStage: "REQUESTED",
      deletionAttempts: 0,
      deletionLastError: null,
      deletionLeaseStartedAt: null,
      deletionHeartbeatAt: null,
      deletionWorkerId: null,
      deletionStorageManifestHash: null,
      deletionStorageCheckpoint: 0,
    },
  });
  securityEvent("account.deletion_requested", { userId, email: user.email });

  return { message: "Your account is being deleted. You have been signed out and can no longer sign in." };
}
