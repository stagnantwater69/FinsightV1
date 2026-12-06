import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { supabase } from "../lib/supabaseClient";
import { api, setSessionExpiredHandler } from "../lib/api";
import { pageReload } from "../lib/pageReload";
import { beginServerStateSession, endServerStateSession } from "../lib/serverStateCache";
import { clearChatSendRecovery } from "../lib/chatSendRecovery";
import { clearReceiptReviewDrafts } from "../lib/receiptReviewDraft";
import type { LoginInput, Profile, RegisterInput, UpdateProfileInput, UserPreferences } from "../lib/types";
import { AuthContext } from "./authContextCore";

export interface AuthContextValue {
  profile: Profile | null;
  loading: boolean;
  /** True when the session ended on its own rather than by the user logging out. */
  sessionExpired: boolean;
  login: (input: LoginInput) => Promise<void>;
  /**
   * Installs a session this app did NOT get from the login form.
   *
   * The email-confirmation link already carries a proved-identity token pair,
   * and the backend hands back the profile alongside it — so asking that
   * person to type their password again would be asking them to re-prove
   * something they just proved. This is the only other door in: it takes
   * credentials the caller has already verified against the backend and
   * finishes the sign-in exactly as `login` does.
   */
  adoptSession: (input: { accessToken: string; refreshToken: string; profile: Profile }) => Promise<void>;
  /**
   * Returns what to tell the visitor; it does NOT sign them in.
   *
   * Registration is now only a request: the account is pending until its
   * address is confirmed, so there is no session to install and the caller's
   * job is to render a "check your email" state rather than to navigate into
   * the app.
   */
  register: (input: RegisterInput) => Promise<{ message: string }>;
  logout: () => Promise<void>;
  /** Revokes every refresh session and clears this browser after confirmation. */
  logoutEverywhere: () => Promise<void>;
  updateProfile: (input: UpdateProfileInput) => Promise<void>;
  uploadAvatar: (file: File) => Promise<void>;
  /**
   * Account-level preferences — the settings screen, the dashboard greeting
   * and the product tour all read these, and they all read THIS copy.
   *
   * Never null: an account whose preferences have not arrived yet reads as the
   * defaults, so no caller has to branch on a loading state to decide whether
   * to render. `preferencesLoaded` exists for the one caller that genuinely
   * must wait — the tour, which cannot safely reconcile local progress against
   * an answer it does not have yet.
   */
  preferences: UserPreferences;
  preferencesLoaded: boolean;
  /**
   * Writes a PARTIAL preference change, optimistically.
   *
   * Applied in memory first so a switch moves under the finger, then sent; a
   * failure puts the previous value back and rethrows, so the caller can say
   * so. The partial is not a convenience — the tour and the settings toggles
   * write different fields from different places, and a whole-object write
   * from either would clobber the other.
   */
  updatePreferences: (patch: Partial<UserPreferences>) => Promise<void>;
}

/**
 * What an account looks like before its preferences arrive, and what a brand
 * new one gets. The mascot greeting defaults ON: it is the dashboard's opening
 * line today, and a preference that has not loaded yet must not read as "the
 * owner turned this off".
 */
export const DEFAULT_PREFERENCES: UserPreferences = {
  showDashboardMascotMessage: true,
  tourStatus: null,
  tourStep: null,
  tourAlwaysShow: false,
};

interface AccountSessionGuard {
  generation: number;
  userId: number | null;
}

// A cold start on a waking server or a flaky connection gets two more tries
// before it gives up and shows the login screen.
const PROFILE_RETRY_DELAYS_MS = [500, 1500];

function retryableProfileError(err: unknown): boolean {
  // Shape check rather than importing axios here, which grows the entry chunk.
  const failure = err as { isAxiosError?: boolean; response?: { status?: number } } | null;
  if (!failure?.isAxiosError) return false;
  const status = failure.response?.status;
  return status === undefined || status === 408 || status === 429 || status >= 500;
}

async function fetchProfile(isCurrent: () => boolean): Promise<Profile | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const { data } = await api.get<Profile>("/auth/me");
      return data;
    } catch (err) {
      const delay = PROFILE_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !retryableProfileError(err)) return null;
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (!isCurrent()) return null;
    }
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  // `null` is "not loaded", which is why this is not simply seeded with the
  // defaults — the tour has to be able to tell the two apart.
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const sessionGenerationRef = useRef(0);
  const expectedUserIdRef = useRef<number | null>(null);
  const accountRequestControllersRef = useRef(new Set<AbortController>());
  // The Supabase user this tab holds a session for, and whether this tab is
  // installing one itself. Another tab signing in as someone else swaps the
  // shared stored session under this one; that shows up here as an event for
  // a different user.
  const authUserIdRef = useRef<string | null>(null);
  const installingSessionRef = useRef(false);

  const replaceExpectedAccount = useCallback((userId: number | null): AccountSessionGuard => {
    for (const controller of accountRequestControllersRef.current) controller.abort();
    accountRequestControllersRef.current.clear();
    const generation = ++sessionGenerationRef.current;
    expectedUserIdRef.current = userId;
    return { generation, userId };
  }, []);

  const captureExpectedAccount = useCallback((): AccountSessionGuard => ({
    generation: sessionGenerationRef.current,
    userId: expectedUserIdRef.current,
  }), []);

  const accountIsCurrent = useCallback((guard: AccountSessionGuard): boolean => (
    sessionGenerationRef.current === guard.generation && expectedUserIdRef.current === guard.userId
  ), []);

  const beginAccountRequest = useCallback((): AbortController => {
    const controller = new AbortController();
    accountRequestControllersRef.current.add(controller);
    return controller;
  }, []);

  const finishAccountRequest = useCallback((controller: AbortController) => {
    accountRequestControllersRef.current.delete(controller);
  }, []);

  /*
   * Clearing `profile` is what performs the redirect: ProtectedRoute renders
   * <Navigate to="/login"> the moment there is no profile, so the expiry is
   * handled once here instead of at every call site, and it stays a
   * client-side navigation.
   */
  const signedInRef = useRef(false);
  signedInRef.current = profile !== null;

  useEffect(() => {
    setSessionExpiredHandler(() => {
      // Only announce an expiry to someone who was actually signed in. A 401
      // during the initial profile fetch is just "not logged in", and telling a
      // first-time visitor their session expired would be a lie.
      if (signedInRef.current) setSessionExpired(true);
      clearChatSendRecovery();
      clearReceiptReviewDrafts();
      replaceExpectedAccount(null);
      endServerStateSession();
      setProfile(null);
      setPreferences(null);
      void supabase.auth.signOut({ scope: "local" });
    });
    return () => setSessionExpiredHandler(null);
  }, [replaceExpectedAccount]);

  useEffect(() => {
    let active = true;
    const bootstrapGuard = replaceExpectedAccount(null);
    endServerStateSession();

    /*
     * `loading` MUST end up false on every path, including the failing ones.
     *
     * It gates the whole app: `/` renders null while loading and ProtectedRoute
     * renders "Loading…", so a rejected getSession() — an unreachable Supabase
     * project, a corrupt token in localStorage — used to leave the entire site
     * blank forever with nothing on screen to say why. Treating a failed
     * session read as "signed out" is the honest outcome: we could not
     * establish who the user is, so the app should offer them the login screen
     * rather than hang.
     */
    supabase.auth
      .getSession()
      .then(async ({ data }) => {
        if (!active || !accountIsCurrent(bootstrapGuard)) return;
        if (data.session) {
          authUserIdRef.current = data.session.user?.id ?? null;
          const me = await fetchProfile(() => active && accountIsCurrent(bootstrapGuard));
          if (!active || !accountIsCurrent(bootstrapGuard) || !me) return;
          replaceExpectedAccount(me.id);
          beginServerStateSession(me.id);
          setProfile(me);
          // A failed /auth/me leaves `profile` null and the app on the login
          // screen, so there is nothing to hold preferences for.
          setPreferences(me.preferences ?? DEFAULT_PREFERENCES);
        }
      })
      .catch((err) => {
        console.error("Could not read the stored session:", err);
        if (active && accountIsCurrent(bootstrapGuard)) setProfile(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const { data: subscription } = supabase.auth.onAuthStateChange((event, session) => {
      const nextAuthUserId = session?.user?.id ?? null;
      if (
        nextAuthUserId
        && (event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "USER_UPDATED")
      ) {
        if (installingSessionRef.current || authUserIdRef.current === null) {
          authUserIdRef.current = nextAuthUserId;
        } else if (nextAuthUserId !== authUserIdRef.current) {
          // Another tab signed in as a different account. Drop everything this
          // tab holds for the old one and start over as the new one.
          authUserIdRef.current = nextAuthUserId;
          replaceExpectedAccount(null);
          endServerStateSession();
          setProfile(null);
          setPreferences(null);
          pageReload.run();
        }
        return;
      }
      if (event === "SIGNED_OUT") {
        authUserIdRef.current = null;
        clearChatSendRecovery();
        clearReceiptReviewDrafts();
        replaceExpectedAccount(null);
        endServerStateSession();
        setProfile(null);
        setPreferences(null);
      }
    });

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, [accountIsCurrent, replaceExpectedAccount]);

  /*
   * The shared tail of every sign-in, whatever proved the identity.
   *
   * Shared rather than copied because the ORDER matters and is easy to get
   * subtly wrong on a second write: the Supabase session has to be in place
   * before `profile` is set, or a route guard can wave the owner through a
   * render earlier than api.ts has a bearer token to send.
   */
  async function installSession(
    tokens: { accessToken: string; refreshToken: string },
    nextProfile: Profile
  ) {
    const previousUserId = expectedUserIdRef.current;
    const installGuard = replaceExpectedAccount(nextProfile.id);
    endServerStateSession();
    installingSessionRef.current = true;
    try {
      const result = await supabase.auth.setSession({
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken,
      });
      if (result?.error) throw result.error;
      if (result?.data?.session?.user?.id) authUserIdRef.current = result.data.session.user.id;
    } catch (err) {
      if (accountIsCurrent(installGuard)) {
        replaceExpectedAccount(previousUserId);
        if (previousUserId === null) endServerStateSession();
        else beginServerStateSession(previousUserId);
      }
      throw err;
    } finally {
      installingSessionRef.current = false;
    }
    if (!accountIsCurrent(installGuard)) return;
    beginServerStateSession(nextProfile.id);
    setSessionExpired(false);
    setPreferences(null);
    setProfile(nextProfile);
    /*
     * POST /auth/login answers with the identity block only — preferences ride
     * on GET /auth/me. Fetched here rather than widening the login response,
     * because mobile ships against that response's current shape.
     *
     * Deliberately not awaited: nothing on the first screen after sign-in is
     * blocked on a preference, and making the owner wait an extra round trip
     * to get past the login form would be paying for the wrong thing. Callers
     * that must wait check `preferencesLoaded`.
     */
    const preferencesController = beginAccountRequest();
    void api
      .get<Profile>("/auth/me", { signal: preferencesController.signal })
      .then(({ data: me }) => {
        if (accountIsCurrent(installGuard) && me.id === installGuard.userId) {
          setPreferences(me.preferences ?? DEFAULT_PREFERENCES);
        }
      })
      .catch(() => {
        if (accountIsCurrent(installGuard)) setPreferences(DEFAULT_PREFERENCES);
      })
      .finally(() => finishAccountRequest(preferencesController));
  }

  async function login(input: LoginInput) {
    const { data } = await api.post<{ profile: Profile; session: { access_token: string; refresh_token: string } }>(
      "/auth/login",
      input
    );
    await installSession(
      { accessToken: data.session.access_token, refreshToken: data.session.refresh_token },
      data.profile
    );
  }

  async function adoptSession(input: { accessToken: string; refreshToken: string; profile: Profile }) {
    await installSession({ accessToken: input.accessToken, refreshToken: input.refreshToken }, input.profile);
  }

  async function register(input: RegisterInput) {
    const { data } = await api.post<{ message: string }>("/auth/register", { ...input, platform: "web" });
    return data;
  }

  async function logout() {
    clearChatSendRecovery();
    clearReceiptReviewDrafts();
    replaceExpectedAccount(null);
    endServerStateSession();
    // Local scope: this browser only. "Log out everywhere" is a separate,
    // deliberate action — see below.
    await api.post("/auth/logout").catch(() => undefined);
    if (expectedUserIdRef.current !== null) return;
    await supabase.auth.signOut({ scope: "local" });
    if (expectedUserIdRef.current !== null) return;
    setSessionExpired(false);
    setProfile(null);
    setPreferences(null);
  }

  async function logoutEverywhere() {
    const previousUserId = expectedUserIdRef.current;
    const logoutGuard = replaceExpectedAccount(null);
    endServerStateSession();
    // Do not clear this browser until the server confirms remote revocation.
    try {
      await api.post("/auth/logout-all");
    } catch (err) {
      if (accountIsCurrent(logoutGuard)) {
        replaceExpectedAccount(previousUserId);
        if (previousUserId !== null) beginServerStateSession(previousUserId);
      }
      throw err;
    }
    if (!accountIsCurrent(logoutGuard)) return;
    clearChatSendRecovery();
    clearReceiptReviewDrafts();
    // Remote revocation is authoritative, so local cleanup is best-effort.
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    if (expectedUserIdRef.current !== null) return;
    setSessionExpired(false);
    setProfile(null);
    setPreferences(null);
  }

  async function updateProfile(input: UpdateProfileInput) {
    const account = captureExpectedAccount();
    if (account.userId === null) return;
    const controller = beginAccountRequest();
    try {
      const { data } = await api.patch<Profile>("/auth/me", input, { signal: controller.signal });
      if (account.userId !== null && accountIsCurrent(account) && data.id === account.userId) {
        setProfile(data);
      }
    } finally {
      finishAccountRequest(controller);
    }
  }

  /*
   * IDENTITY IS PART OF THE CONTRACT HERE, not an optimisation.
   *
   * Consumers put this function in dependency arrays — TourContext builds its
   * `persist` callback from it, and an effect calls that callback whenever it
   * changes. Declared as a plain function it was a NEW function on every
   * render of this provider, and it sets state on this provider, so the two
   * fed each other: persist → setPreferences → re-render → new
   * updatePreferences → new persist → the effect fires again. On the dashboard
   * with the guided tour open that ran until React gave up with "Maximum
   * update depth exceeded" (surfacing inside the recharts panels, which were
   * only the deepest thing subscribed), while firing a PATCH per turn of the
   * loop.
   *
   * So: `useCallback` with no dependencies, and the rollback value read from a
   * ref rather than closed over, because a dependency on `preferences` would
   * change identity on every write and rebuild exactly the same cycle.
   */
  const preferencesRef = useRef<UserPreferences | null>(null);
  preferencesRef.current = preferences;

  const updatePreferences = useCallback(async (patch: Partial<UserPreferences>) => {
    const account = captureExpectedAccount();
    if (account.userId === null) return;
    const controller = beginAccountRequest();
    const previous = preferencesRef.current;
    setPreferences((prev) => ({ ...(prev ?? DEFAULT_PREFERENCES), ...patch }));
    try {
      const { data } = await api.patch<UserPreferences>("/auth/me/preferences", patch, {
        signal: controller.signal,
      });
      // The response is the whole preferences object, not the echo of the
      // patch — so this also picks up anything another device changed.
      if (accountIsCurrent(account)) setPreferences(data);
    } catch (err) {
      if (accountIsCurrent(account)) setPreferences(previous);
      throw err;
    } finally {
      finishAccountRequest(controller);
    }
  }, [accountIsCurrent, beginAccountRequest, captureExpectedAccount, finishAccountRequest]);

  async function uploadAvatar(file: File) {
    const account = captureExpectedAccount();
    if (account.userId === null) return;
    const controller = beginAccountRequest();
    const formData = new FormData();
    formData.append("file", file);
    try {
      const { data } = await api.post<Profile>("/auth/me/avatar", formData, {
        headers: { "Content-Type": "multipart/form-data" },
        signal: controller.signal,
      });
      if (account.userId !== null && accountIsCurrent(account) && data.id === account.userId) {
        setProfile(data);
      }
    } finally {
      finishAccountRequest(controller);
    }
  }

  return (
    <AuthContext.Provider
      value={{
        profile,
        loading,
        sessionExpired,
        login,
        adoptSession,
        register,
        logout,
        logoutEverywhere,
        updateProfile,
        uploadAvatar,
        preferences: preferences ?? DEFAULT_PREFERENCES,
        preferencesLoaded: preferences !== null,
        updatePreferences,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
