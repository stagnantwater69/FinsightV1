import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "../../components/Button";
import { CodeInput } from "../../components/CodeInput";
import { Field } from "../../components/Field";
import { useAuth } from "../../context/AuthContext";
import { getErrorMessage } from "../../lib/errors";
import { mfaState, startEnrolment, verifyCode, type MfaState } from "./mfa";

type Enrolment = Awaited<ReturnType<typeof startEnrolment>>;

/**
 * Nothing under /admin renders until this session has passed a second factor.
 * The API refuses without aal2 anyway; this is where the admin gets one.
 */
export function MfaGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<MfaState | "loading" | "error">("loading");
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { logout } = useAuth();

  useEffect(() => {
    mfaState().then(setState, (err: unknown) => {
      setError(getErrorMessage(err));
      setState("error");
    });
  }, []);

  useEffect(() => {
    if (state !== "enrol" || enrolment) return;
    startEnrolment().then(setEnrolment, (err: unknown) => setError(getErrorMessage(err)));
  }, [state, enrolment, attempt]);

  if (state === "verified") return <>{children}</>;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || code.replace(/\s/g, "").length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      await verifyCode(code.replace(/\s/g, ""), enrolment?.factorId);
      setState("verified");
    } catch (err) {
      setError(getErrorMessage(err));
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  const enrolling = state === "enrol";
  return (
    <main className="flex min-h-screen items-start justify-center bg-paper-50 px-4 py-12 sm:items-center">
      <div className="w-full max-w-md rounded-xl border border-paper-200 bg-paper p-6 shadow-sm">
        <p className="text-sm font-semibold text-brand-700">FinSight administrator</p>
        <h1 className="mt-1 text-2xl font-bold text-ink-900">
          {enrolling ? "Set up your authenticator" : "Enter your authenticator code"}
        </h1>
        {state === "loading" ? (
          <p role="status" className="mt-4 text-sm text-ink-500">Checking your sign-in…</p>
        ) : state === "error" ? (
          <p role="alert" className="mt-4 text-sm text-tone-danger">{error ?? "We couldn't check your sign-in."} Reload the page to try again.</p>
        ) : (
          <form onSubmit={submit} className="mt-4 space-y-4">
            {enrolling ? (
              <>
                <p className="text-sm text-ink-600">
                  Admin pages need a second step at every sign-in. Scan this code with an authenticator app such as
                  Google Authenticator or Microsoft Authenticator, then type the 6-digit code it shows.
                </p>
                {enrolment ? (
                  <div className="flex flex-col items-center gap-2">
                    <img src={enrolment.qrCode} alt="QR code for your authenticator app" className="h-44 w-44 rounded-lg bg-white p-2" />
                    <p className="text-xs text-ink-500">
                      Can't scan? Enter this key instead: <code className="break-all font-semibold text-ink-700">{enrolment.secret}</code>
                    </p>
                  </div>
                ) : !error ? (
                  <div className="skeleton mx-auto h-44 w-44" aria-label="Preparing your QR code" />
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    fullWidth
                    onClick={() => {
                      setError(null);
                      setAttempt((n) => n + 1);
                    }}
                  >
                    Try setting up again
                  </Button>
                )}
              </>
            ) : (
              <p className="text-sm text-ink-600">Open your authenticator app and type the 6-digit code for FinSight.</p>
            )}
            <Field label="6-digit code" htmlFor="admin-totp" error={error}>
              <CodeInput
                id="admin-totp"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                disabled={busy || (enrolling && !enrolment)}
                autoComplete="one-time-code"
              />
            </Field>
            <Button type="submit" variant="brand" fullWidth disabled={busy || (enrolling && !enrolment)}>
              {busy ? "Checking…" : enrolling ? "Turn on and continue" : "Continue"}
            </Button>
          </form>
        )}
        <button
          type="button"
          onClick={() => void logout()}
          className="mt-4 min-h-tap text-sm font-semibold text-ink-600 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
        >
          Sign out
        </button>
      </div>
    </main>
  );
}
