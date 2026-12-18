import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { announcePlanLimit, planLimitFromBody } from "./planLimit";
import { API_BASE_URL, supabase } from "./supabase";
import {
  invalidateServerStateForMutation,
  type ServerStateMutationScope,
} from "./serverStateCache";

/**
 * The single HTTP client for the mobile app.
 *
 * It talks to the SAME backend as the web app — same /api/v1 routes, same
 * validation, same ownership rules. No business logic is reimplemented here;
 * every figure the app displays is computed server-side, which is what keeps
 * the two clients from ever disagreeing about a number.
 *
 * Deliberately fetch-based rather than axios: axios adds a dependency for
 * features (interceptors, transforms) that amount to a few lines here.
 *
 * TWO TRANSPORTS, and the split is not arbitrary. JSON goes over `fetch`;
 * file uploads go over XMLHttpRequest, because Expo's `fetch` cannot send a
 * React Native `{ uri }` form part at all. See `uploadRequest`.
 */

export class ApiError extends Error {
  status: number;
  /** Stable server code and structured response used by guarded review flows. */
  code?: string;
  responseBody?: unknown;
  /**
   * Per-field messages, when the server rejected specific fields.
   *
   * The API answers a failed `zod` parse with
   * `{ error: "Validation failed", details: flatten() }`. That was being
   * collapsed into one sentence — "Please check the highlighted fields and
   * try again" — while nothing on screen was highlighted, which sends the
   * owner hunting for a marker the app never drew. Carried here so a form can
   * put each message under the field it belongs to.
   *
   * Empty for every other kind of failure, so a caller can read it without
   * first asking what went wrong.
   */
  fieldErrors: Record<string, string>;

  constructor(
    status: number,
    message: string,
    fieldErrors: Record<string, string> = {},
    code?: string,
    responseBody?: unknown,
  ) {
    super(message);
    this.status = status;
    this.fieldErrors = fieldErrors;
    this.code = code;
    this.responseBody = responseBody;
  }
}

/** Pulls `details.fieldErrors` out of a rejected response body. */
function fieldErrorsFrom(body: unknown): Record<string, string> {
  const details = (body as { details?: { fieldErrors?: Record<string, string[]> } } | undefined)?.details;
  if (!details?.fieldErrors) return {};
  const out: Record<string, string> = {};
  for (const [field, messages] of Object.entries(details.fieldErrors)) {
    // The first only: zod can report several for one field, and stacking them
    // under an input turns a correction into a reading task.
    const first = messages?.[0];
    if (typeof first === "string" && first) out[field] = first;
  }
  return out;
}

/** The field messages on an error, or `{}` for anything else. */
export function getFieldErrors(err: unknown): Record<string, string> {
  return err instanceof ApiError ? err.fieldErrors : {};
}

/**
 * Endpoints where a 401 means "those credentials are wrong", not "your
 * session ended".
 *
 * THE BUG THIS FIXES. `toError` used to rewrite the message on EVERY 401 to
 * "Your session has expired. Please log in again." — including the 401 that
 * `POST /auth/login` returns for a bad password. On the login screen that
 * sentence is nonsense: there is no session yet. Worse, it hid the two
 * messages the server actually sends, which are the only things that say what
 * to do:
 *
 *   - "Invalid email or password"
 *   - "No FinSight profile for this account" — the account exists in Supabase
 *     Auth but its FinSight profile row does not, or the two point at
 *     different ids. Nothing the owner types will fix that, and being told
 *     their session expired sends them round the same loop for ever.
 *
 * Mirrors web's own CREDENTIAL_ENDPOINTS list, which has always had this
 * right — this is the client that drifted.
 */
const CREDENTIAL_ENDPOINTS = ["/auth/login", "/auth/register", "/auth/change-password", "/auth/recover-password"];

function isCredentialCheck(path: string): boolean {
  return CREDENTIAL_ENDPOINTS.some((endpoint) => path.startsWith(endpoint));
}

/**
 * Why a session ended, when the server ended it for us.
 *
 * - `expired` — a 401 on a request that HAD a session. The token is dead or
 *   the FinSight profile behind it is gone; signing in again fixes it.
 * - `account-not-active` — `requireAuth` answered 403 with
 *   `code: "ACCOUNT_NOT_ACTIVE"` (suspended or still pending confirmation).
 *   Signing in again does NOT fix it, and telling the owner it will is what
 *   produces a loop between the login form and a refusal.
 */
export type SessionEndReason = "expired" | "account-not-active";

type SessionEndedHandler = (reason: SessionEndReason) => void;

let sessionEndedHandler: SessionEndedHandler | null = null;

/**
 * Registered once by AuthProvider.
 *
 * THE BUG THIS FIXES. A dead session used to produce a sentence and nothing
 * else: `toError` rewrote the message to "Your session has expired. Please log
 * in again." and the app stayed exactly where it was — on the authenticated
 * shell, with a token the server has already refused, every subsequent screen
 * failing the same way. Nothing anywhere read the 403/ACCOUNT_NOT_ACTIVE code
 * either, so a suspended account behaved identically to a network blip.
 *
 * The transport cannot navigate — it has no access to React state or the
 * navigator — so it hands the fact up to AuthProvider, which clears the
 * session; App.tsx renders AuthStack the moment there is no profile. Same
 * arrangement web uses (`setSessionExpiredHandler` in web/src/lib/api.ts).
 */
export function setSessionEndedHandler(handler: SessionEndedHandler | null) {
  sessionEndedHandler = handler;
}

/**
 * Reports a server-ended session, if this failure is one.
 *
 * Shared by both transports so `fetch` and XHR cannot disagree about what ends
 * a session. Returns nothing; the error is still thrown to the caller, which
 * still gets to show its own message.
 */
function reportSessionEnd(status: number, path: string, code: string | undefined) {
  // Only a request that HAD a session to lose. Login, register, change-password
  // and recover-password all answer 401 for "those credentials are wrong",
  // which must not sign anyone out — see CREDENTIAL_ENDPOINTS.
  if (status === 401 && !isCredentialCheck(path)) {
    sessionEndedHandler?.("expired");
    return;
  }
  /*
   * Matched on the CODE, never the status alone. Plenty of legitimate 403s mean
   * "that record is not yours", and ending the session on those would sign
   * people out for opening the wrong thing.
   */
  if (status === 403 && code === "ACCOUNT_NOT_ACTIVE") sessionEndedHandler?.("account-not-active");
}

/** The `code` field on a rejected response body, when it has one. */
function codeFrom(body: unknown): string | undefined {
  const code = (body as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * The stored session's access token, or none when there is no session.
 *
 * THROWS rather than returning nothing when a session IS stored but its
 * refresh could not reach Supabase — the usual state for a moment after the
 * app comes back from the background. Sending the request without a token
 * earned a 401 that signed the owner out and deleted a refresh token that was
 * still good; failing it as a connection problem leaves them signed in.
 */
async function sessionToken(): Promise<string | undefined> {
  const { data, error } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token && error && isAuthRetryableFetchError(error)) {
    throw networkError(new Error("Could not refresh the session"));
  }
  return token;
}

function bearer(token: string | undefined): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

type SessionRecovery = { kind: "refreshed"; token: string } | { kind: "unreachable" } | { kind: "refused" };

let recovering: Promise<SessionRecovery> | null = null;
let sessionGeneration = 0;
const sessionRequests = new Set<() => void>();

/** Account changes cancel client work; an abort does not undo a server commit. */
export function invalidateApiSessionRequests(): void {
  sessionGeneration += 1;
  chatSelection?.controller.abort();
  chatSelection = undefined;
  recovering = null;
  for (const cancel of sessionRequests) cancel();
  sessionRequests.clear();
}

function assertRequestCurrent(generation: number, signal?: AbortSignal): void {
  if (generation !== sessionGeneration || signal?.aborted) {
    throw networkError(new Error("The request was cancelled"));
  }
}

function waitWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(networkError(new Error("The request was cancelled")));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * What a 401 on a session-backed request should lead to.
 *
 * A 401 is not proof the session is over: the access token may have expired
 * while the app was in the background, or another request may already have
 * refreshed it. So the stored refresh token gets one chance, and the owner is
 * signed out only when Supabase REFUSES it — which is also what a revoked
 * session ("log out everywhere", a password change) produces, so revocation
 * still ends the session here.
 *
 * Shared across concurrent 401s so a screen that loads several things at once
 * does not spend the refresh token once per request. Mirrors web's api.ts.
 */
async function recoverSession(rejectedToken: string, generation: number): Promise<SessionRecovery> {
  let result: Awaited<ReturnType<typeof supabase.auth.getSession>>;
  try {
    result = await supabase.auth.getSession();
  } catch {
    return { kind: "unreachable" };
  }
  assertRequestCurrent(generation);
  const { data } = result;
  const current = data.session?.access_token;
  if (current && current !== rejectedToken) return { kind: "refreshed", token: current };

  if (recovering) return recovering;
  const pending = supabase.auth
    .refreshSession()
    .then(
      ({ data: refreshed, error }): SessionRecovery => {
        if (refreshed.session) return { kind: "refreshed", token: refreshed.session.access_token };
        return error && isAuthRetryableFetchError(error) ? { kind: "unreachable" } : { kind: "refused" };
      },
      (err: unknown): SessionRecovery =>
        isAuthRetryableFetchError(err) ? { kind: "unreachable" } : { kind: "refused" },
    )
    .finally(() => {
      if (recovering === pending) recovering = null;
    });
  recovering = pending;
  return pending;
}

/** A 401 that a refresh might fix: sent with the stored session, not yet retried. */
function recoverable(status: number, path: string, token: string | undefined, retried: boolean | undefined) {
  return status === 401 && !isCredentialCheck(path) && token !== undefined && !retried;
}

function buildUrl(path: string, query?: Record<string, string | number | boolean | undefined>) {
  const url = new URL(API_BASE_URL.replace(/\/$/, "") + path);
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  }
  return url.toString();
}

type ApiQuery = Record<string, string | number | boolean | undefined>;

export interface ApiMutationOptions {
  cacheScope?: ServerStateMutationScope;
  signal?: AbortSignal;
  query?: ApiQuery;
  headers?: Record<string, string>;
  /** Overrides JSON_REQUEST_TIMEOUT_MS for a call that should give up sooner (login). */
  timeoutMs?: number;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    "aborted" in value &&
    "addEventListener" in value &&
    typeof (value as AbortSignal).addEventListener === "function"
  );
}

function isMutationOptions(value: unknown): value is ApiMutationOptions {
  if (!value || typeof value !== "object" || isAbortSignal(value)) return false;
  return ["cacheScope", "signal", "query", "headers", "timeoutMs"].some((key) => key in value);
}

function normalizeMutationOptions(
  value?: AbortSignal | ApiMutationOptions,
): ApiMutationOptions {
  if (!value) return {};
  return isAbortSignal(value) ? { signal: value } : value;
}

function retrySeconds(value: unknown): number | null {
  if (typeof value === "string" && /^\d+$/.test(value.trim())) value = Number(value.trim());
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function rateLimitMessage(header: unknown, responseBody: unknown): string {
  let seconds = retrySeconds(header);
  if (seconds === null && typeof header === "string" && /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(header.trim())) {
    const deadline = Date.parse(header.trim());
    if (Number.isFinite(deadline)) seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  }
  const body = responseBody as { retryAfterSeconds?: unknown; error?: unknown } | undefined;
  if (seconds === null && typeof body?.retryAfterSeconds === "number") {
    seconds = retrySeconds(body.retryAfterSeconds);
  }
  if (seconds !== null) return `Too many requests. Try again in ${seconds}s.`;
  return typeof body?.error === "string" && body.error
    ? body.error
    : "Too many requests. Please wait a moment and try again.";
}

/**
 * Turns a failure into something an owner can act on.
 *
 * A mobile app fails in ways a browser tab mostly doesn't — no signal, a
 * captive-portal wifi, a backend that isn't reachable from the phone's network
 * even though it is from the laptop. "Network request failed" is true and
 * useless, so those get a message that says what to check.
 */
async function toError(res: Response, path: string, generation: number, signal: AbortSignal, reportSessionFailure = true): Promise<ApiError> {
  let message = `Request failed (${res.status})`;
  let fieldErrors: Record<string, string> = {};
  let code: string | undefined;
  let responseBody: unknown;
  try {
    const body = await waitWithSignal(res.json(), signal);
    responseBody = body;
    fieldErrors = fieldErrorsFrom(body);
    code = codeFrom(body);
    if (typeof body?.error === "string") message = body.error;
    if (Object.keys(fieldErrors).length > 0) {
      // The fields carry their own messages now, so the form-level line no
      // longer has to stand in for them.
      message = "Some details need fixing.";
    }
  } catch {
    // Non-JSON body — keep the status-based message.
  }
  assertRequestCurrent(generation, signal);
  // Only on a request that HAD a session to lose. See CREDENTIAL_ENDPOINTS.
  if (reportSessionFailure) {
    if (res.status === 401 && !isCredentialCheck(path)) {
      message = "Your session has expired. Please log in again.";
    }
  }
  // The message above is what THIS caller shows; this is what ends the session
  // app-wide. Both are needed — a screen mid-request still has an error to
  // render while the shell swaps itself for the login form.
  if (reportSessionFailure) reportSessionEnd(res.status, path, code);
  // 503 is the server saying a dependency is briefly away and naming which —
  // more useful than the generic 5xx line, which would flatten it into
  // "the server had a problem with that" and imply the request was at fault.
  if (res.status >= 500 && res.status !== 503) {
    message = "FinSight's server had a problem with that. Please try again in a moment.";
  }
  if (res.status === 429) {
    message = rateLimitMessage(res.headers?.get?.("Retry-After"), responseBody);
  }
  const planLimit = planLimitFromBody(res.status, responseBody);
  if (planLimit) announcePlanLimit(planLimit);
  return new ApiError(res.status, message, fieldErrors, code, responseBody);
}

function networkError(err: unknown): ApiError {
  const detail = err instanceof Error ? err.message : "";
  if (detail === "The request timed out" || detail === "The upload timed out") {
    return new ApiError(0, "The request timed out. Please try again.");
  }
  if (detail === "The request was cancelled" || detail === "The upload was cancelled") {
    return new ApiError(0, "The request was cancelled. Please try again when you're ready.");
  }
  return new ApiError(0, "Couldn't reach FinSight. Check your connection and try again in a moment.");
}

/**
 * How long a JSON call may take before the client stops waiting.
 *
 * WHAT BREAKS WITHOUT IT. `fetch` has no timeout of its own, so a half-open
 * connection leaves the promise pending for ever, and nothing downstream can
 * recover: `pollUntilRead` re-checks its ceiling only between polls, so one
 * stalled GET pins the receipt screen on "Reading receipt…" past the
 * three-minute limit meant to end it.
 *
 * Lower than uploadRequest's 120s because nothing here sends a photograph;
 * these are the same calls web runs under axios' 90s ceiling.
 */
const JSON_REQUEST_TIMEOUT_MS = 90_000;

/**
 * A signal that aborts when the caller's does, or when `ms` elapses.
 *
 * Kept separate from the caller's signal so a timeout can be told apart from
 * a cancellation: both reach `fetch` as the same AbortError, and only one of
 * them is worth reporting as "timed out".
 */
function withTimeout(signal: AbortSignal | undefined, ms: number) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  const forward = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", forward, { once: true });
  return {
    signal: controller.signal,
    abort: () => controller.abort(),
    timedOut: () => timedOut,
    release: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", forward);
    },
  };
}

interface ChatSelection {
  businessProfileId: number | null;
  revision: number;
  controller: AbortController;
  ready?: Promise<string>;
}

let chatSelection: ChatSelection | undefined;
let chatClientKey: string | undefined;
let chatRevision = 0;
const CHAT_PATH = /^\/ai\/(?:conversations|ask|history|starters|send-requests)(?:\/|$)/;

function activateSelection(selection: ChatSelection): Promise<string> {
  // Concurrent list, starter and message requests share one activation. A retry keeps its revision.
  return selection.ready ??= (async () => {
    const crypto = await import("expo-crypto");
    const clientKey = chatClientKey ??= crypto.randomUUID();
    const { businessProfileId, revision, controller } = selection;
    await request<void>("POST", "/ai/selection", {
      body: { clientKey, revision, businessProfileId },
      signal: controller.signal,
    });
    return clientKey;
  })().catch((error) => {
    selection.ready = undefined;
    throw error;
  });
}

export function selectChatBusiness(businessProfileId: number | null): void {
  if (chatSelection?.businessProfileId === businessProfileId) return;
  chatSelection?.controller.abort();
  chatSelection = { businessProfileId, revision: ++chatRevision, controller: new AbortController() };
  void activateSelection(chatSelection).catch(() => undefined);
}

async function request<T>(method: string, path: string, opts: {
  body?: unknown;
  query?: ApiQuery;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  cacheScope?: ServerStateMutationScope;
  /**
   * A specific token to authenticate with, instead of the stored session.
   *
   * Needed by exactly two callers: confirming an email address and finishing a
   * password reset. Both are driven by a token that arrived in a deep link and
   * that must NOT become the app's session — the whole point of handling those
   * links deliberately is that a link in an inbox does not sign anyone in. So
   * the token is passed for the one request that needs it and is never stored.
   */
  authToken?: string;
  /** The stored-session token to send, set only on the one retry after a refresh. */
  retryToken?: string;
  requestGeneration?: number;
  selectionRetried?: boolean;
  /** Return the body as text instead of parsing JSON (the CSV export). */
  rawText?: boolean;
  onHeaders?: (headers: Headers) => void;
  timeoutMs?: number;
} = {}): Promise<T> {
  const generation = opts.requestGeneration ?? sessionGeneration;
  // The clock covers reading the body too: a connection can stall after the
  // headers arrive, which looks identical to a hang from the screen's side.
  const deadline = withTimeout(opts.signal, opts.timeoutMs ?? JSON_REQUEST_TIMEOUT_MS);
  sessionRequests.add(deadline.abort);
  const selection = CHAT_PATH.test(path) ? chatSelection : undefined;
  try {
    assertRequestCurrent(generation, deadline.signal);
    let query = opts.query;
    if (CHAT_PATH.test(path)) {
      const business = query?.businessProfileId ?? (opts.body as { businessProfileId?: number } | undefined)?.businessProfileId;
      if (!selection || selection.businessProfileId === null || selection.businessProfileId !== business) {
        throw new ApiError(409, "Choose a business before opening this chat.");
      }
      selection.controller.signal.addEventListener("abort", deadline.abort, { once: true });
      const clientKey = await waitWithSignal(activateSelection(selection), deadline.signal);
      assertRequestCurrent(generation, deadline.signal);
      query = { ...query, clientKey, revision: selection.revision };
    }
    // A link token is never swapped for the stored session's token.
    let token: string | undefined;
    try {
      token = opts.authToken ? undefined : (opts.retryToken ?? (await waitWithSignal(sessionToken(), deadline.signal)));
    } catch (err) {
      throw deadline.timedOut() ? networkError(new Error("The request timed out")) : err instanceof ApiError ? err : networkError(err);
    }
    assertRequestCurrent(generation, deadline.signal);
    let res: Response;
    try {
      res = await fetch(buildUrl(path, query), {
        method,
        signal: deadline.signal,
        headers: {
          ...opts.headers,
          ...(opts.authToken ? { Authorization: `Bearer ${opts.authToken}` } : bearer(token)),
          "Content-Type": "application/json",
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch (err) {
      throw deadline.timedOut() ? networkError(new Error("The request timed out")) : networkError(err);
    }

    assertRequestCurrent(generation, deadline.signal);

    if (recoverable(res.status, path, token, opts.retryToken !== undefined)) {
      const recovery = await waitWithSignal(recoverSession(token!, generation), deadline.signal);
      assertRequestCurrent(generation, deadline.signal);
      if (recovery.kind === "refreshed") return request<T>(method, path, { ...opts, retryToken: recovery.token, requestGeneration: generation });
      if (recovery.kind === "unreachable") throw networkError(new Error("Could not refresh the session"));
    }
    if (!res.ok) {
      const error = await toError(res, path, generation, deadline.signal, !opts.authToken);
      if (selection && selection === chatSelection && error.status === 404 && error.code === "CHAT_SELECTION_INVALID" && !opts.selectionRetried) {
        selection.ready = undefined;
        return request<T>(method, path, { ...opts, selectionRetried: true, requestGeneration: generation });
      }
      throw error;
    }
    if (res.status === 204) {
      invalidateServerStateForMutation(method, path, opts.body, opts.cacheScope);
      return undefined as T;
    }

    let text: string;
    try {
      text = await waitWithSignal(res.text(), deadline.signal);
    } catch (err) {
      throw deadline.timedOut() ? networkError(new Error("The request timed out")) : networkError(err);
    }
    assertRequestCurrent(generation, deadline.signal);
    const data = (opts.rawText ? text : text ? JSON.parse(text) : undefined) as T;
    opts.onHeaders?.(res.headers);
    invalidateServerStateForMutation(method, path, opts.body, opts.cacheScope, data);
    return data;
  } catch (err) {
    throw deadline.timedOut() ? networkError(new Error("The request timed out")) : err;
  } finally {
    selection?.controller.signal.removeEventListener("abort", deadline.abort);
    sessionRequests.delete(deadline.abort);
    deadline.release();
  }
}

/**
 * Uploads go through XMLHttpRequest, not `fetch`. This is not a stylistic
 * preference — `fetch` cannot send them at all.
 *
 * WHAT BREAKS. Expo installs its own WinterCG `fetch` over the global, and
 * that implementation builds the multipart body in JavaScript. Its converter
 * handles a string, a `Blob`, or something with `bytes()`, and its own source
 * says the rest out loud: *"`uri` is not supported for React Native's
 * FormData."* Everything in this app appends the React Native way —
 * `{ uri, name, type }`, the shape ImagePicker, expo-camera, the image
 * manipulator and DocumentPicker all hand back — so every upload died on
 * `Unsupported FormDataPart implementation`: receipt scans, the readability
 * check, edge detection, profile photos, CSV imports.
 *
 * WHY XHR IS THE RIGHT ANSWER RATHER THAN A WORKAROUND. React Native's own
 * networking understands `{ uri }` parts natively and streams the file from
 * disk. Expo's converter would first read every byte into the JS heap: a
 * long receipt is up to eight photographs at quality 0.9, which is tens of
 * megabytes marshalled through the bridge for a request that never needed to
 * hold any of it in memory. Converting the files to Blobs to satisfy `fetch`
 * would have bought the crash back for a slower upload.
 *
 * Only uploads move. Every JSON call above stays on `fetch`, where none of
 * this applies.
 */
function uploadRequest<T>(
  path: string,
  formData: FormData,
  options: ApiMutationOptions = {},
  retryToken?: string,
  generation = sessionGeneration,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    void (async () => {
      const deadline = withTimeout(options.signal, 120_000);
      sessionRequests.add(deadline.abort);
      const cleanup = () => {
        sessionRequests.delete(deadline.abort);
        deadline.release();
      };
      let token: string | undefined;
      try {
        assertRequestCurrent(generation, deadline.signal);
        token = retryToken ?? (await waitWithSignal(sessionToken(), deadline.signal));
        assertRequestCurrent(generation, deadline.signal);
      } catch (err) {
        cleanup();
        throw deadline.timedOut() ? networkError(new Error("The upload timed out")) : err instanceof ApiError ? err : networkError(err);
      }
      const headers = bearer(token);
      let xhr: XMLHttpRequest;
      try { xhr = new XMLHttpRequest(); } catch (err) { cleanup(); throw networkError(err); }
      const signal = deadline.signal;
      // Already cancelled before the request could start — the same failure
      // `xhr.onabort` reports, so it must arrive in the same shape. A bare
      // Error here reached callers as something with no `status`, and code
      // that branches on ApiError treated one abort differently from the other
      // depending only on how quickly the signal fired.
      if (signal?.aborted) throw networkError(new Error("The upload was cancelled"));
      const abort = () => xhr.abort();
      signal?.addEventListener("abort", abort, { once: true });
      const detach = () => { signal.removeEventListener("abort", abort); cleanup(); };
      try {
        xhr.open("POST", buildUrl(path));
        // Stalled uploads leave locally captured pages available for retry.
        xhr.timeout = 120_000;
        for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
      } catch (err) { detach(); throw networkError(err); }
      // Content-Type is deliberately unset: XHR derives it from the FormData
      // along with the multipart boundary, and setting it by hand produces a
      // body the server cannot split.

      xhr.onload = () => {
        detach();
        try { assertRequestCurrent(generation, signal); } catch (err) { reject(err); return; }
        const status = xhr.status;
        const text = xhr.responseText;

        // See `request`: one refresh and one retry before a 401 ends the session.
        if (recoverable(status, path, token, retryToken !== undefined)) {
          // Keep cancellation active while the shared refresh is pending.
          const recoveryDeadline = withTimeout(options.signal, 120_000);
          sessionRequests.add(recoveryDeadline.abort);
          void waitWithSignal(recoverSession(token!, generation), recoveryDeadline.signal).then((recovery) => {
            assertRequestCurrent(generation, recoveryDeadline.signal);
            if (recovery.kind === "refreshed") {
              uploadRequest<T>(path, formData, options, recovery.token, generation).then(resolve, reject);
            } else if (recovery.kind === "unreachable") {
              reject(networkError(new Error("Could not refresh the session")));
            } else {
              settle(status, text);
            }
          }).catch(reject).finally(() => {
            sessionRequests.delete(recoveryDeadline.abort);
            recoveryDeadline.release();
          });
          return;
        }
        settle(status, text);
      };

      const settle = (status: number, text: string) => {
        try { assertRequestCurrent(generation, options.signal); } catch (err) { reject(err); return; }
        if (status >= 200 && status < 300) {
          try {
            const data = (text ? JSON.parse(text) : undefined) as T;
            invalidateServerStateForMutation("POST", path, undefined, options.cacheScope, data);
            resolve(data);
          } catch {
            reject(new ApiError(status, "FinSight sent back a response that could not be read."));
          }
          return;
        }

        /*
         * The same messages `toError` produces, reached the same way — from
         * the body's `error` field first, then the status. Kept in step with
         * it by hand because that one reads a `Response` and this has an
         * XHR; a shared helper taking both would be more indirection than
         * the six lines it saves.
         */
        let message = `Request failed (${status})`;
        let fieldErrors: Record<string, string> = {};
        let code: string | undefined;
        let responseBody: unknown;
        try {
          const body = JSON.parse(text);
          responseBody = body;
          fieldErrors = fieldErrorsFrom(body);
          code = codeFrom(body);
          if (typeof body?.error === "string") message = body.error;
          if (Object.keys(fieldErrors).length > 0) message = "Some details need fixing.";
        } catch {
          // Non-JSON body — keep the status-based message.
        }
        if (status === 401 && !isCredentialCheck(path)) {
          message = "Your session has expired. Please log in again.";
        }
        reportSessionEnd(status, path, code);
        // See toError: a 503 carries a more specific reason than this line.
        if (status >= 500 && status !== 503) {
          message = "FinSight's server had a problem with that. Please try again in a moment.";
        }
        if (status === 429) {
          message = rateLimitMessage(xhr.getResponseHeader?.("Retry-After"), responseBody);
        }
        // Receipt uploads come through here, not toError, and are the commonest plan limit.
        const planLimit = planLimitFromBody(status, responseBody);
        if (planLimit) announcePlanLimit(planLimit);
        reject(new ApiError(status, message, fieldErrors, code, responseBody));
      };

      xhr.onerror = () => { detach(); reject(networkError(new Error("Network request failed"))); };
      xhr.ontimeout = () => { detach(); reject(networkError(new Error("The upload timed out"))); };
      xhr.onabort = () => { detach(); reject(networkError(new Error("The upload was cancelled"))); };

      try {
        xhr.send(formData);
      } catch (err) {
        detach();
        reject(networkError(err));
      }
    })().catch(reject);
  });
}

export const api = {
  get: <T>(
    path: string,
    query?: ApiQuery,
    signal?: AbortSignal,
    options?: number | { timeoutMs?: number; onHeaders: (headers: Headers) => void },
  ) => request<T>("GET", path, {
    query, signal,
    timeoutMs: typeof options === "number" ? options : options?.timeoutMs,
    onHeaders: typeof options === "object" ? options?.onHeaders : undefined,
  }),
  getText: (path: string, query?: ApiQuery, signal?: AbortSignal) =>
    request<string>("GET", path, { query, signal, rawText: true }),
  /*
   * `signal` is on every verb, not just GET and upload. A screen that blurs
   * mid-confirm calls operation.cancel(), and without a signal here the
   * request it cancelled carried on to completion — the abort stopped the
   * state update, never the call.
   */
  post: <T>(path: string, body?: unknown, options?: AbortSignal | ApiMutationOptions) =>
    request<T>("POST", path, { body, ...normalizeMutationOptions(options) }),
  /** Whole-resource replacement — used by the operating-schedule endpoint, which takes exactly seven entries at once rather than one field at a time (that's what `patch` is for). */
  put: <T>(path: string, body?: unknown, options?: AbortSignal | ApiMutationOptions) =>
    request<T>("PUT", path, { body, ...normalizeMutationOptions(options) }),
  /** POST authenticated by a one-off token from an auth deep link — see `authToken`. */
  postWithToken: <T>(path: string, authToken: string, body?: unknown) =>
    request<T>("POST", path, { body, authToken }),
  // `query` is exposed here because some PATCH endpoints are scoped by one
  // rather than by a path id — /notifications/read-all takes the business
  // profile that way. `request` already supported it.
  patch: <T>(
    path: string,
    body?: unknown,
    queryOrOptions?: ApiQuery | ApiMutationOptions,
    signal?: AbortSignal,
  ) =>
    request<T>("PATCH", path, {
      body,
      ...(isMutationOptions(queryOrOptions)
        ? { ...queryOrOptions, signal: queryOrOptions.signal ?? signal }
        : { query: queryOrOptions, signal }),
    }),
  delete: <T>(
    path: string,
    body?: unknown,
    headersOrOptions?: Record<string, string> | ApiMutationOptions,
    signal?: AbortSignal,
  ) =>
    request<T>("DELETE", path, {
      body,
      ...(isMutationOptions(headersOrOptions)
        ? { ...headersOrOptions, signal: headersOrOptions.signal ?? signal }
        : { headers: headersOrOptions, signal }),
    }),
  upload: <T>(path: string, formData: FormData, options?: AbortSignal | ApiMutationOptions) =>
    uploadRequest<T>(path, formData, normalizeMutationOptions(options)),
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "Something went wrong. Please try again.";
}
