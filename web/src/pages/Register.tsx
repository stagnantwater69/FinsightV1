import { useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { suggestEmail } from "../lib/emailSuggestion";
import { GoogleSignInButton } from "../components/GoogleSignInButton";
import { AuthLayout } from "../components/AuthLayout";
import { Button } from "../components/Button";
import { Field, FormError, TextInput, PasswordInput } from "../components/Field";
import { getErrorMessage, getFieldErrors } from "../lib/errors";
import { digitsOnly, isValid, validateRegister, MAX_SUFFIX_LENGTH, MIN_PASSWORD_LENGTH, type FieldErrors, type RegisterField } from "../lib/authValidation";
import { focusFirstInvalidField } from "../lib/formFocus";
import { IconCheck } from "../components/icons";

const GOOD = { color: "rgb(var(--sev-good-ink))" };

/** Live length check under the password, so the 12-character rule is met while typing rather than discovered on submit. */
function PasswordLengthMeter({ value }: { value: string }) {
  const done = value.length >= MIN_PASSWORD_LENGTH;
  const left = MIN_PASSWORD_LENGTH - value.length;
  // Nothing on screen until typing starts; screen readers still get the rule.
  if (!value) return <p id="password-rule" className="sr-only">At least {MIN_PASSWORD_LENGTH} characters.</p>;
  return (
    <div id="password-rule" className="mt-2">
      <div aria-hidden className="h-1 overflow-hidden rounded-full bg-ink-200">
        <div
          className={`h-full rounded-full transition-[width] duration-200 ${done ? "" : "bg-ink-500"}`}
          style={{ width: `${Math.min(value.length / MIN_PASSWORD_LENGTH, 1) * 100}%`, ...(done ? { background: GOOD.color } : null) }}
        />
      </div>
      {done ? (
        <p role="status" className="mt-1.5 flex items-center gap-1 text-xs" style={GOOD}>
          <IconCheck aria-hidden className="h-3.5 w-3.5" />
          {MIN_PASSWORD_LENGTH}+ characters
        </p>
      ) : (
        <p className="mt-1.5 text-xs text-ink-600">
          {left} more character{left === 1 ? "" : "s"}
        </p>
      )}
    </div>
  );
}

export function Register() {
  const formRef = useRef<HTMLFormElement>(null);
  const { register } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    firstName: "",
    middleName: "",
    lastName: "",
    suffix: "",
    email: "",
    phoneNumber: "",
    password: "",
    confirmPassword: "",
  });
  const [error, setError] = useState<string | null>(null);
  /**
   * Per-field messages, from this form's checks or from the server's.
   *
   * Populated on submit and cleared per field as it is edited. Checking while
   * someone types would mark an email invalid halfway through typing it,
   * which is a form arguing with a person who is doing nothing wrong.
   */
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<RegisterField>>({});
  const [submitting, setSubmitting] = useState(false);
  /** A likely domain typo, offered under the field. Never blocks submission. */
  const [emailSuggestion, setEmailSuggestion] = useState<string | null>(null);

  function update<K extends keyof typeof form>(key: K, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
    // Once a field has been marked, correcting it clears the mark straight
    // away rather than making the owner submit again to find out.
    setFieldErrors((prev) => (prev[key as RegisterField] ? { ...prev, [key]: undefined } : prev));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const invalid = validateRegister(form);
    if (!isValid(invalid)) {
      setFieldErrors(invalid);
      focusFirstInvalidField(formRef.current);
      return;
    }
    setFieldErrors({});

    setSubmitting(true);
    try {
      const suffix = form.suffix.trim();
      await register({
        email: form.email,
        password: form.password,
        firstName: form.firstName,
        middleName: form.middleName || undefined,
        lastName: form.lastName,
        ...(suffix ? { suffix } : {}),
        phoneNumber: form.phoneNumber.trim() || undefined,
      });
      setForm((current) => ({ ...current, password: "", confirmPassword: "" }));
      navigate("/auth/confirm", { state: { email: form.email.trim(), codeSent: true } });
    } catch (err) {
      // Fields the server rejected go under those fields; everything else —
      // an address already registered, a network failure — has no field to
      // sit under and stays a form-level message.
      const fromServer = getFieldErrors(err);
      setFieldErrors(fromServer);
      if (!isValid(fromServer)) focusFirstInvalidField(formRef.current);
      if (!isValid(fromServer)) setError(null);
      else setError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      eyebrow="Get started"
      title="Create your account"
      subtitle="Track your business finances with FinSight."
      heroTitle="Set up your account in minutes."
      heroBody="Create your FinSight account, then add your first business profile — a store, a branch, or any income source you want to monitor."
      points={[
        "Create your owner account",
        "Add a business profile and set your available funds",
        "Start recording expenses and sales",
      ]}
      footnote="Your records stay organised per business profile."
      showBack
    >
      <GoogleSignInButton disabled={submitting} />
      <form ref={formRef} onSubmit={handleSubmit} className="space-y-4" noValidate>
        {/* Stacks below `sm`: at 320px two side-by-side name fields leave
            about 130px each, which is not enough for a long surname to be
            readable while typing. */}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="First name" htmlFor="firstName" required error={fieldErrors.firstName}>
            <TextInput
              autoComplete="given-name"
              value={form.firstName}
              onChange={(e) => update("firstName", e.target.value)}
            />
          </Field>
          <Field label="Last name" htmlFor="lastName" required error={fieldErrors.lastName}>
            <TextInput
              autoComplete="family-name"
              value={form.lastName}
              onChange={(e) => update("lastName", e.target.value)}
            />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Suffix" htmlFor="suffix" optional error={fieldErrors.suffix}>
            <TextInput
              autoComplete="honorific-suffix"
              maxLength={MAX_SUFFIX_LENGTH}
              value={form.suffix}
              onChange={(e) => update("suffix", e.target.value)}
            />
          </Field>
          <Field label="Middle name" htmlFor="middleName" optional error={fieldErrors.middleName}>
            <TextInput
              autoComplete="additional-name"
              value={form.middleName}
              onChange={(e) => update("middleName", e.target.value)}
            />
          </Field>
        </div>
        <Field label="Email" htmlFor="email" required error={fieldErrors.email}>
          <TextInput
            type="email"
            autoComplete="email"
            value={form.email}
            onChange={(e) => {
              update("email", e.target.value);
              // Editing invalidates the previous guess; blur re-evaluates.
              setEmailSuggestion(null);
            }}
            /*
             * On blur, not on change — the same reasoning as `fieldErrors`
             * above: second-guessing an address halfway through typing is a
             * form arguing with someone who is doing nothing wrong.
             */
            onBlur={(e) => setEmailSuggestion(suggestEmail(e.target.value))}
          />
          {emailSuggestion ? (
            /*
             * A suggestion, never a rejection. `owner@gmail.co` is a valid
             * address (.co is Colombia) and no validator will refuse it — but
             * it is almost always a slip for .com, and the cost is silent:
             * registration succeeds, the confirmation email goes somewhere
             * unread, and nothing on screen explains the wait.
             */
            <p className="mt-1.5 text-xs text-ink-600">
              Did you mean{" "}
              <button
                type="button"
                className="link"
                onClick={() => {
                  update("email", emailSuggestion);
                  setEmailSuggestion(null);
                }}
              >
                {emailSuggestion}
              </button>
              ?
            </p>
          ) : null}
        </Field>
        <Field label="Phone number" htmlFor="phoneNumber" optional error={fieldErrors.phoneNumber}>
          <TextInput
            type="tel"
            autoComplete="tel"
            value={form.phoneNumber}
            onChange={(e) => update("phoneNumber", digitsOnly(e.target.value))}
          />
        </Field>
        <Field
          label="Password"
          htmlFor="password"
          required
          error={fieldErrors.password}
        >
          <PasswordInput
            autoComplete="new-password"
            value={form.password}
            onChange={(e) => update("password", e.target.value)}
            aria-describedby={fieldErrors.password ? undefined : "password-rule"}
          />
          {fieldErrors.password ? null : <PasswordLengthMeter value={form.password} />}
        </Field>
        {/* A mistyped password here is not a small mistake: the account it
            creates cannot be logged into, and the way out is a reset link sent
            to an address that may have been mistyped in the same sitting. */}
        <Field label="Confirm password" htmlFor="confirmPassword" required error={fieldErrors.confirmPassword}>
          <PasswordInput
            autoComplete="new-password"
            value={form.confirmPassword}
            onChange={(e) => update("confirmPassword", e.target.value)}
          />
          {form.confirmPassword && !fieldErrors.confirmPassword ? (
            form.confirmPassword === form.password ? (
              <p className="mt-1.5 flex items-center gap-1 text-xs" style={GOOD}>
                <IconCheck aria-hidden className="h-3.5 w-3.5" />
                Passwords match
              </p>
            ) : (
              <p className="mt-1.5 text-xs text-ink-600">Doesn't match yet</p>
            )
          ) : null}
        </Field>
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" fullWidth disabled={submitting}>
          {submitting ? "Creating account…" : "Create account"}
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-ink-500">
        Already have an account?{" "}
        <Link to="/login" className="tap-inline link-action">
          Log in
        </Link>
      </p>
    </AuthLayout>
  );
}
