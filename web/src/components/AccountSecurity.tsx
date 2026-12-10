import { useEffect, useRef, useState, type FormEvent } from "react";
import { KeyRound, MonitorSmartphone } from "lucide-react";
import { api } from "../lib/api";
import { getErrorMessage, getFieldErrors } from "../lib/errors";
import {
  isValid,
  validateChangePassword,
  validateResetPassword,
  MIN_PASSWORD_LENGTH,
  type ChangePasswordField,
  type FieldErrors,
} from "../lib/authValidation";
import { Callout, Card } from "./ui";
import { Button } from "./Button";
import { Field, FormError, PasswordInput } from "./Field";
import { useConfirm } from "./ConfirmDialog";

/** Change password and sign out of every device: shared by the owner Profile and the admin My account page. */
export function SessionsPanel({
  onLogOutEverywhere,
}: {
  onLogOutEverywhere: () => Promise<void>;
}) {
  const confirm = useConfirm();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestPending = useRef(false);

  async function handleClick() {
    if (requestPending.current) return;
    requestPending.current = true;
    const confirmed = await confirm({
      title: "Log out on all devices?",
      body: "This browser will sign out now. Other devices will need your password again after their current access expires.",
      confirmLabel: "Log out everywhere",
      cancelLabel: "Cancel",
    });
    if (!confirmed) {
      requestPending.current = false;
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onLogOutEverywhere();
    } catch {
      setError(
        "FinSight couldn't confirm that your other devices' refresh sessions were revoked. You're still signed in here. Check your connection and try again.",
      );
    } finally {
      requestPending.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Card className="flex h-full flex-col p-5 sm:p-6">
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center text-ink-500">
          <MonitorSmartphone size={20} aria-hidden />
        </span>
        <div>
          <h3 className="text-lg font-semibold text-ink-900">
            Sessions and devices
          </h3>
          <p className="max-w-[65ch] text-sm leading-relaxed text-ink-500">
            Protect your account when a phone or computer is no longer in your
            control.
          </p>
        </div>
      </div>

      <div className="mt-5 rounded-xl bg-paper-100 p-4">
        <p className="text-sm font-medium text-ink-800">
          This browser stays signed in
        </p>
        <p className="mt-1 text-sm leading-relaxed text-ink-600">
          Logging out normally only ends this session. Use the action below to
          stop other devices from renewing their sessions and sign out this browser.
        </p>
      </div>

      {error ? (
        <div className="mt-5">
          <FormError>{error}</FormError>
        </div>
      ) : null}

      <div className="flex shrink-0 justify-end pt-5">
        <Button
          variant="secondary"
          className="w-full sm:w-auto"
          disabled={submitting}
          onClick={() => void handleClick()}
        >
          {submitting ? "Signing out…" : "Log out on all devices"}
        </Button>
      </div>
    </Card>
  );
}

const emptyPasswordForm = {
  currentPassword: "",
  newPassword: "",
  confirmPassword: "",
};

export function SecurityPanel() {
  const [form, setForm] = useState(emptyPasswordForm);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<
    FieldErrors<ChangePasswordField>
  >({});
  const [success, setSuccess] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  // Google-created accounts have no password yet; they set one without a current password.
  const [hasPassword, setHasPassword] = useState(true);
  const changePasswordButtonRef = useRef<HTMLButtonElement>(null);
  const passwordFormRef = useRef<HTMLFormElement>(null);
  const restoreTriggerFocusRef = useRef(false);

  useEffect(() => {
    let alive = true;
    api
      .get<{ hasPassword: boolean }>("/auth/password")
      .then(({ data }) => {
        if (alive) setHasPassword(data.hasPassword);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (isEditing) {
      passwordFormRef.current
        ?.querySelector<HTMLInputElement>(hasPassword ? "#currentPassword" : "#newPassword")
        ?.focus();
      return;
    }

    if (restoreTriggerFocusRef.current) {
      restoreTriggerFocusRef.current = false;
      changePasswordButtonRef.current?.focus();
    }
  }, [isEditing, hasPassword]);

  function beginEditing() {
    setSuccess(false);
    setIsEditing(true);
  }

  function cancelEditing() {
    setForm(emptyPasswordForm);
    setError(null);
    setFieldErrors({});
    restoreTriggerFocusRef.current = true;
    setIsEditing(false);
  }

  function update<K extends keyof typeof form>(key: K, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
    setSuccess(false);
    setFieldErrors((prev) =>
      prev[key as ChangePasswordField] ? { ...prev, [key]: undefined } : prev,
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(false);

    /*
      Through `validateChangePassword` rather than the two `if`s that used to
      sit here.
      
      Those checked the confirmation and the same-as-current case and showed
      both as one line at the bottom of the form — so "these do not match"
      appeared nowhere near the box that did not match. They also missed the
      length rule entirely, which meant a seven-character password cost a
      round trip that re-verifies the CURRENT password before failing.
    */
    const invalid = hasPassword ? validateChangePassword(form) : validateResetPassword(form);
    if (!isValid(invalid)) {
      setFieldErrors(invalid);
      return;
    }
    setFieldErrors({});

    setSubmitting(true);
    try {
      if (hasPassword) {
        await api.post("/auth/change-password", {
          currentPassword: form.currentPassword,
          newPassword: form.newPassword,
        });
      } else {
        await api.post("/auth/set-password", { newPassword: form.newPassword });
        setHasPassword(true);
      }
      setForm(emptyPasswordForm);
      setSuccess(true);
      restoreTriggerFocusRef.current = true;
      setIsEditing(false);
    } catch (err) {
      // A wrong current password comes back as a message, not a field error —
      // the server will not say which field it was about, so it stays at form
      // level where it does not claim to.
      const fromServer = getFieldErrors(err);
      setFieldErrors(fromServer);
      setError(isValid(fromServer) ? getErrorMessage(err) : null);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card className="flex h-full min-w-0 flex-col p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center text-ink-500">
            <KeyRound size={20} aria-hidden />
          </span>
          <div>
            <h3 className="text-lg font-semibold text-ink-900">Password</h3>
            <p className="mt-1 text-sm leading-relaxed text-ink-500">
              {hasPassword
                ? "Change your password securely using your current password."
                : "You sign in with Google. Set a password to also sign in with your email."}
            </p>
          </div>
        </div>
      </div>

      {success ? (
        <div className="mt-5">
          <Callout tone="brand">
            Password saved. You're still signed in here, and any other devices
            have been signed out.
          </Callout>
          <span className="sr-only" aria-live="polite">
            Password saved successfully.
          </span>
        </div>
      ) : null}

      {!isEditing && !success ? (
        <div className="mt-5 rounded-xl bg-paper-100 p-4">
          <p className="text-sm font-medium text-ink-800">
            {hasPassword ? "Password protection" : "No password yet"}
          </p>
          <p className="mt-1 text-sm leading-relaxed text-ink-600">
            {hasPassword
              ? "Changing your password keeps this browser signed in and signs out your other devices."
              : "Google sign-in keeps working after you add a password. Setting one signs out your other devices."}
          </p>
        </div>
      ) : null}

      {!isEditing ? (
        <div className="mt-auto flex justify-end pt-5">
          <Button
            ref={changePasswordButtonRef}
            type="button"
            variant="secondary"
            onClick={beginEditing}
          >
            {hasPassword ? "Change password" : "Set a password"}
          </Button>
        </div>
      ) : null}

      {isEditing ? (
        <form
          ref={passwordFormRef}
          onSubmit={handleSubmit}
          className="mt-6 flex flex-col gap-5 border-t border-paper-200 pt-6"
        >
          {hasPassword ? (
            <Field
              label="Current password"
              htmlFor="currentPassword"
              required
              error={fieldErrors.currentPassword}
            >
              <PasswordInput
                id="currentPassword"
                autoComplete="current-password"
                value={form.currentPassword}
                onChange={(e) => update("currentPassword", e.target.value)}
              />
            </Field>
          ) : null}
          <Field
            label="New password"
            htmlFor="newPassword"
            required
            hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
            error={fieldErrors.newPassword}
          >
            <PasswordInput
              id="newPassword"
              autoComplete="new-password"
              value={form.newPassword}
              onChange={(e) => update("newPassword", e.target.value)}
            />
          </Field>
          <Field
            label="Confirm new password"
            htmlFor="confirmPassword"
            required
            error={fieldErrors.confirmPassword}
          >
            <PasswordInput
              id="confirmPassword"
              autoComplete="new-password"
              value={form.confirmPassword}
              onChange={(e) => update("confirmPassword", e.target.value)}
            />
          </Field>

          {error ? <FormError>{error}</FormError> : null}
          {/*
          States the session policy, because the owner cannot otherwise tell
          what just happened to their other devices — and the policy is the
          same on mobile, so the wording is too. This browser keeps its session
          deliberately: the person who just proved they know the current
          password should not be thrown back to a login form for it.
        */}
          <div className="flex flex-col-reverse justify-end gap-3 border-t border-paper-200 pt-5 sm:flex-row">
            <Button type="button" variant="ghost" onClick={cancelEditing}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={submitting}
              className="w-full sm:w-auto"
            >
              {submitting ? "Saving…" : hasPassword ? "Change password" : "Set password"}
            </Button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}
