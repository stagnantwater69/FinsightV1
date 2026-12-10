import type { Request } from "express";
import { logger } from "../config/logger";
import { prisma } from "../config/prisma";

/**
 * The one place authentication and account-lifecycle events are recorded.
 *
 * WHY A SEPARATE HELPER rather than calling `logger.info` at each site. Two
 * things have to be true of these records and neither survives being
 * hand-rolled twenty times:
 *
 *   1. THE SHAPE MUST BE STABLE. These lines are what an incident is
 *      reconstructed from — "was this address being sprayed, or did one owner
 *      forget their password" is answerable only if every event carries the
 *      same fields under the same names. A free-form message per call site is
 *      unqueryable.
 *   2. NO SECRETS, EVER. Passwords, access tokens and reset links must never
 *      reach a log that gets shipped, tailed in a terminal, or pasted into a
 *      ticket. Funnelling every event through one function means there is one
 *      place to audit that rule rather than one per call.
 *
 * Emails ARE recorded. They are the only identifier that connects an event to
 * a person before a session exists, and without them a spray across a hundred
 * accounts is indistinguishable from a hundred unrelated typos. They are
 * personal data, so log retention is an operational decision, not this file's.
 */
export type SecurityEvent =
  | "login.succeeded"
  | "login.failed"
  | "login.refused_status"
  | "register.started"
  | "register.rejected"
  | "register.rolled_back"
  | "register.verified"
  /**
   * A registration from a known throwaway inbox. NOT a refusal — see the note
   * on `registerSchema`. Informational, and only interesting in bulk: one a
   * month is noise, a hundred in an afternoon is account farming.
   */
  | "register.disposable_domain"
  | "verification.resent"
  | "recovery.requested"
  | "recovery.delivery_failed"
  | "password.changed"
  | "sessions.revoked"
  | "sessions.revoke_failed"
  /**
   * The web → mobile session handoff. `issued` is a browser asking for a code,
   * `redeemed` is the app spending one, `failed` is a code that could not be
   * turned back into a session — which is either an expired refresh token or
   * somebody guessing, and the two are told apart by volume.
   */
  | "handoff.issued"
  | "handoff.redeemed"
  | "handoff.failed"
  | "account.status_changed"
  | "admin.refused_role"
  | "admin.role_changed"
  | "account.deletion_requested"
  | "account.deletion_stage"
  | "account.deletion_completed"
  | "account.deletion_failed"
  | "ratelimit.exhausted"
  /**
   * `requireAuth` could not reach Supabase Auth to check a token, and answered
   * 503 rather than ending the session. A burst means Auth is down, not that
   * anyone is guessing.
   */
  | "auth.verify_failed";

interface SecurityEventDetail {
  /** The FinSight profile id, when one is known. */
  userId?: number;
  /** The address the event concerns. Normalized by the caller. */
  email?: string;
  /** Correlates with the `x-request-id` header echoed to the client. */
  requestId?: string;
  /** Client address as Express resolved it — only meaningful once trust proxy is right. */
  ip?: string;
  /** Anything event-specific: a status transition, a limiter name, a stage. */
  [key: string]: unknown;
}

/**
 * Emits one structured security event.
 *
 * Deliberately at `warn` for the failure-shaped events even though none of them
 * is an application error: they are the lines someone should be able to filter
 * to during an incident without wading through request logs.
 */
export function securityEvent(event: SecurityEvent, detail: SecurityEventDetail = {}): void {
  const failure =
    event.endsWith("failed") ||
    event.endsWith(".rejected") ||
    event.endsWith(".exhausted") ||
    event.endsWith(".refused_status") ||
    event.endsWith(".rolled_back");
  logger[failure ? "warn" : "info"]({ securityEvent: event, ...detail }, `security: ${event}`);
  recordSecurityEvent(event, detail.userId);
}

/**
 * The events the admin Security page counts. Only these reach the database,
 * and only their name and user id: emails and IPs stay in the log.
 */
export const RECORDED_SECURITY_EVENTS = [
  "login.failed",
  "login.refused_status",
  "register.rolled_back",
  "recovery.delivery_failed",
  "sessions.revoke_failed",
  "handoff.failed",
  "account.deletion_failed",
  "admin.role_changed",
] as const satisfies readonly SecurityEvent[];

const RECORDED: ReadonlySet<SecurityEvent> = new Set(RECORDED_SECURITY_EVENTS);

function recordSecurityEvent(event: SecurityEvent, userId: number | undefined): void {
  if (!RECORDED.has(event)) return;
  // Best effort: the log line above is the record of truth, and a failed
  // count must never fail the request that raised it.
  void Promise.resolve()
    .then(() => prisma.securityEventRecord.create({ data: { event, userId: userId ?? null } }))
    .catch(() => undefined);
}

/** Pulls the correlating fields off a request so call sites do not repeat them. */
export function requestContext(req: Request): Pick<SecurityEventDetail, "requestId" | "ip" | "userId"> {
  // `id` is attached by pino-http's genReqId (see app.ts) rather than by
  // Express, so it is read defensively instead of assumed onto the type.
  const id = (req as Request & { id?: unknown }).id;
  return {
    requestId: typeof id === "string" ? id : undefined,
    ip: req.ip,
    userId: req.user?.id,
  };
}
