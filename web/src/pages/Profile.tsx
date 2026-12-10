import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight,
  Building2,
  Camera,
  Mail,
  Pencil,
  Settings2,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useBusinessProfiles } from "../context/BusinessProfileContext";
import { api } from "../lib/api";
import { getErrorMessage, getFieldErrors } from "../lib/errors";
import {
  digitsOnly,
  isValid,
  validateProfileDetails,
  MAX_NAME_LENGTH,
  MAX_PHONE_LENGTH,
  type FieldErrors,
  type ProfileDetailsField,
} from "../lib/authValidation";
import { Callout, Card, PageHead } from "../components/ui";
import { Button, ButtonLink } from "../components/Button";
import {
  Field,
  FormError,
  TextInput,
  PasswordInput,
} from "../components/Field";
import { AvatarUpload } from "../components/Avatar";
import { useConfirm } from "../components/ConfirmDialog";
import { SkeletonPanel } from "../components/Skeleton";
import { useToast } from "../components/Toast";
import { SecurityPanel, SessionsPanel } from "../components/AccountSecurity";
import { clearManualRecordRecoveryForOwner } from "../lib/manualRecordCreate";
import { captureServerStateAccount, serverStateAccountMatches } from "../lib/serverStateCache";

export function Profile() {
  const { profile, updateProfile, uploadAvatar, logout, logoutEverywhere } =
    useAuth();
  const {
    profiles,
    loading: businessesLoading,
    error: businessesError,
  } = useBusinessProfiles();
  const [form, setForm] = useState({
    firstName: profile?.firstName ?? "",
    middleName: profile?.middleName ?? "",
    lastName: profile?.lastName ?? "",
    phoneNumber: profile?.phoneNumber ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [profileFieldErrors, setProfileFieldErrors] = useState<
    FieldErrors<ProfileDetailsField>
  >({});
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const profileFormRef = useRef<HTMLFormElement>(null);

  if (!profile) {
    return (
      <div>
        <PageHead
          title="My profile"
          subtitle="Manage your personal account details and sign-in security."
        />
        <div className="skeleton mb-6 h-24 rounded-2xl" aria-hidden />
        <div className="grid gap-6 lg:grid-cols-2">
          <SkeletonPanel lines={5} />
          <SkeletonPanel lines={5} />
        </div>
        <span className="sr-only" aria-live="polite">
          Loading your profile…
        </span>
      </div>
    );
  }

  const fullName = [profile.firstName, profile.middleName, profile.lastName]
    .filter(Boolean)
    .join(" ");
  const businessCount = profiles.length;

  function update<K extends keyof typeof form>(key: K, value: string) {
    setForm((f) => ({ ...f, [key]: value }));
    setSaved(false);
    setProfileFieldErrors((current) =>
      current[key as ProfileDetailsField]
        ? { ...current, [key]: undefined }
        : current,
    );
  }

  function beginEditing() {
    setForm({
      firstName: profile!.firstName,
      middleName: profile!.middleName ?? "",
      lastName: profile!.lastName,
      phoneNumber: profile!.phoneNumber ?? "",
    });
    setError(null);
    setSaved(false);
    setProfileFieldErrors({});
    setIsEditing(true);
  }

  function cancelEditing() {
    setError(null);
    setProfileFieldErrors({});
    setIsEditing(false);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);

    const invalid = validateProfileDetails(form);
    if (!isValid(invalid)) {
      setProfileFieldErrors(invalid);
      requestAnimationFrame(() => {
        profileFormRef.current
          ?.querySelector<HTMLElement>('[aria-invalid="true"]')
          ?.focus();
      });
      return;
    }
    setProfileFieldErrors({});

    setSubmitting(true);
    try {
      await updateProfile({
        firstName: form.firstName.trim(),
        middleName: form.middleName.trim() || null,
        lastName: form.lastName.trim(),
        phoneNumber: form.phoneNumber.trim() || null,
      });
      setSaved(true);
      setIsEditing(false);
      requestAnimationFrame(() => editButtonRef.current?.focus());
    } catch (err) {
      const fromServer = getFieldErrors(err) as FieldErrors<ProfileDetailsField>;
      setProfileFieldErrors(fromServer);
      setError(isValid(fromServer) ? getErrorMessage(err) : null);
      if (!isValid(fromServer)) {
        requestAnimationFrame(() => {
          profileFormRef.current
            ?.querySelector<HTMLElement>('[aria-invalid="true"]')
            ?.focus();
        });
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="w-full">
      <PageHead
        title="My profile"
        subtitle="Manage your personal account details and sign-in security."
      />

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(17rem,19rem)_minmax(0,1fr)] xl:gap-6">
        {/* `min-w-0`: as a grid item this defaults to min-width:auto and would
            not shrink below the identity card's min-content width, scrolling
            the page sideways at a 200px viewport (400px at 200% zoom). */}
        <aside className="min-w-0 xl:sticky xl:top-[calc(var(--topbar-h)+1.5rem)]">
          <Card className="p-5 sm:p-6">
            <div className="border-b border-paper-200 pb-6">
              <AvatarUpload
                photoUrl={profile.avatarUrl}
                label={fullName}
                onUpload={uploadAvatar}
                layout="stacked"
                shape="circle"
                size="xl"
                buttonIcon={<Camera size={16} aria-hidden />}
                details={
                  <div>
                    <h2 className="break-words font-display text-xl font-semibold leading-snug text-ink-900">
                      {fullName}
                    </h2>
                    <p className="mt-1 break-all text-sm text-ink-500">
                      {profile.email}
                    </p>
                  </div>
                }
              />
            </div>

              <dl className="divide-y divide-paper-200">
                <div className="flex items-start gap-3 py-4">
                  <Mail
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-brand-700"
                  />
                  <div className="min-w-0">
                    <dt className="text-xs font-semibold text-ink-500">
                      Email address
                    </dt>
                    <dd className="mt-1 break-all text-sm font-medium text-ink-800">
                      {profile.email}
                    </dd>
                  </div>
                </div>
                <div className="flex items-start gap-3 py-4">
                  <Building2
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-brand-700"
                  />
                  <div>
                    <dt className="text-xs font-semibold text-ink-500">
                      Businesses
                    </dt>
                    <dd className="mt-1 text-sm font-medium text-ink-800">
                      {businessesLoading
                        ? "Loading…"
                        : businessesError
                          ? "Unavailable"
                          : `${businessCount} active business ${businessCount === 1 ? "profile" : "profiles"}`}
                    </dd>
                  </div>
                </div>
              </dl>

              {/* Account preferences live on their own screen so identity and
                  security actions stay focused here. */}
              <ButtonLink
                to="/account-settings"
                variant="secondary"
                fullWidth
                className="mt-5 justify-between"
              >
                <span className="inline-flex items-center gap-2">
                  <Settings2 size={16} aria-hidden />
                  Account settings
                </span>
                <ArrowUpRight size={16} aria-hidden />
              </ButtonLink>
          </Card>
        </aside>

        <div className="min-w-0 space-y-8">
          <Card className="flex min-w-0 flex-col p-5 sm:p-6">
            <div className="mb-6 flex flex-wrap items-start justify-between gap-4 border-b border-paper-200 pb-5">
              <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center text-ink-500">
                  <UserRound size={20} aria-hidden />
                </span>
                <div>
                  <h2 className="text-lg font-semibold text-ink-900">
                    Personal details
                  </h2>
                  <p className="mt-1 text-sm leading-relaxed text-ink-500">
                    {isEditing
                      ? "Update the details associated with your account."
                      : "Your contact information and account identity."}
                  </p>
                </div>
              </div>
              <Button
                ref={editButtonRef}
                type="button"
                variant="secondary"
                size="sm"
                onClick={isEditing ? cancelEditing : beginEditing}
              >
                {isEditing ? null : <Pencil size={16} aria-hidden />}
                {isEditing ? "Cancel" : "Edit profile"}
              </Button>
            </div>
            {isEditing ? (
              <form
                ref={profileFormRef}
                onSubmit={handleSubmit}
                className="flex flex-1 flex-col gap-5"
                noValidate
              >
                <div className="grid gap-5 sm:grid-cols-2">
                  <Field
                    label="First name"
                    htmlFor="firstName"
                    required
                    error={profileFieldErrors.firstName}
                  >
                    <TextInput
                      id="firstName"
                      required
                      maxLength={MAX_NAME_LENGTH}
                      autoComplete="given-name"
                      value={form.firstName}
                      onChange={(e) => update("firstName", e.target.value)}
                    />
                  </Field>
                  <Field
                    label="Last name"
                    htmlFor="lastName"
                    required
                    error={profileFieldErrors.lastName}
                  >
                    <TextInput
                      id="lastName"
                      required
                      maxLength={MAX_NAME_LENGTH}
                      autoComplete="family-name"
                      value={form.lastName}
                      onChange={(e) => update("lastName", e.target.value)}
                    />
                  </Field>
                </div>
                <div className="grid gap-5 sm:grid-cols-2">
                  <Field
                    label="Middle name"
                    htmlFor="middleName"
                    optional
                    error={profileFieldErrors.middleName}
                  >
                    <TextInput
                      id="middleName"
                      maxLength={MAX_NAME_LENGTH}
                      autoComplete="additional-name"
                      value={form.middleName}
                      onChange={(e) => update("middleName", e.target.value)}
                    />
                  </Field>
                  <Field
                    label="Phone number"
                    htmlFor="phoneNumber"
                    optional
                    error={profileFieldErrors.phoneNumber}
                  >
                    <TextInput
                      id="phoneNumber"
                      type="tel"
                      maxLength={MAX_PHONE_LENGTH}
                      autoComplete="tel"
                      value={form.phoneNumber}
                      onChange={(e) => update("phoneNumber", digitsOnly(e.target.value))}
                    />
                  </Field>
                </div>
                <div className="rounded-xl bg-paper-100 px-4 py-3">
                  <p className="text-xs font-semibold text-ink-600">
                    Email address
                  </p>
                  <p className="mt-1 break-all text-sm font-medium text-ink-800">
                    {profile.email}
                  </p>
                  <p className="mt-1 text-xs text-ink-600">
                    Contact support to change your sign-in email.
                  </p>
                </div>
                {error ? <FormError>{error}</FormError> : null}
                <div className="mt-auto flex justify-end border-t border-paper-200 pt-5">
                  <Button
                    type="submit"
                    disabled={submitting}
                    className="w-full sm:w-auto"
                  >
                    {submitting ? "Saving…" : "Save changes"}
                  </Button>
                </div>
              </form>
            ) : (
              <div>
                {saved ? (
                  <Callout tone="brand">Profile updated.</Callout>
                ) : null}
                <span className="sr-only" aria-live="polite">
                  {saved ? "Profile updated." : ""}
                </span>
                <dl
                  className={`grid gap-x-8 sm:grid-cols-2 ${saved ? "mt-5" : ""}`}
                >
                  <ProfileDetail label="First name" value={profile.firstName} />
                  <ProfileDetail label="Last name" value={profile.lastName} />
                  <ProfileDetail
                    label="Middle name"
                    value={profile.middleName}
                  />
                  <ProfileDetail
                    label="Phone number"
                    value={profile.phoneNumber}
                  />
                  <ProfileDetail
                    label="Email address"
                    value={profile.email}
                    wide
                  />
                </dl>
              </div>
            )}
          </Card>

          <section aria-labelledby="account-security-heading">
            <div className="mb-5 flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center text-ink-500">
                <ShieldCheck size={20} aria-hidden />
              </span>
              <div>
                <h2
                  id="account-security-heading"
                  className="text-lg font-semibold text-ink-900"
                >
                  Account security
                </h2>
                <p className="mt-1 text-sm leading-relaxed text-ink-500">
                  Update your password and control access from other devices.
                </p>
              </div>
            </div>
            <div className="grid items-stretch gap-5 [grid-template-columns:repeat(auto-fit,minmax(min(22rem,100%),1fr))]">
              <SecurityPanel />
              <SessionsPanel onLogOutEverywhere={logoutEverywhere} />
            </div>
          </section>

          <section
            aria-labelledby="danger-zone-heading"
            className="overflow-hidden rounded-2xl border border-edge-danger bg-paper"
          >
            <div className="px-5 pt-4 sm:px-6">
              <div>
                <h2
                  id="danger-zone-heading"
                  className="text-sm font-semibold text-tone-danger"
                >
                  Danger zone
                </h2>
                <p className="mt-1 text-sm leading-relaxed text-ink-600">
                  Actions here permanently affect your account and its data.
                </p>
              </div>
            </div>
            <DeleteAccountPanel key={profile.id} ownerId={profile.id} onDeleted={logout} />
          </section>
        </div>
      </div>
    </div>
  );
}

function ProfileDetail({
  label,
  value,
  wide = false,
}: {
  label: string;
  value: string | null | undefined;
  wide?: boolean;
}) {
  const hasValue = Boolean(value?.trim());

  return (
    <div
      className={`border-b border-paper-200 py-4 ${wide ? "sm:col-span-2" : ""}`}
    >
      <dt className="text-xs font-semibold text-ink-500">{label}</dt>
      <dd
        className={`mt-1 break-words text-sm font-medium ${hasValue ? "text-ink-900" : "text-ink-500"}`}
      >
        {hasValue ? value : "Not provided"}
      </dd>
    </div>
  );
}

/**
 * "Log out on all devices", as its own deliberate action.
 *
 * It used to be the ONLY behaviour: every ordinary log-out signed the owner out
 * globally, so tapping "Log out" on a phone at the market silently ended the
 * session on the tablet behind the counter, with nothing on either screen to
 * explain it. Ordinary log-out is now local, and the destructive version lives
 * here where it has room to say what it does — and where someone who has just
 * realised a device was stolen can find it.
 */
function DeleteAccountPanel({ ownerId, onDeleted }: { ownerId: number; onDeleted: () => Promise<void> }) {
  const confirm = useConfirm();
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const deletedOwner = useRef<number | null>(null);
  const requestPending = useRef(false);
  const activeOwner = useRef(ownerId);
  activeOwner.current = ownerId;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  /*
   * The last native window.confirm() in the app, and the one that mattered
   * most: an OS-grey box was carrying the only irreversible decision FinSight
   * offers. ConfirmDialog focuses Cancel by default on a danger tone, so a
   * hurried Enter keypress no longer lands on "delete everything".
   */
  async function removeAccount() {
    if (requestPending.current || (!deletedOwner.current && !password)) return;
    const capturedOwner = deletedOwner.current ?? ownerId;
    const account = captureServerStateAccount();
    const isCurrent = () => mounted.current && activeOwner.current === capturedOwner && (!account || serverStateAccountMatches(account));
    requestPending.current = true;
    setError(null);
    try {
      if (!deletedOwner.current) {
        const confirmed = await confirm({
          title: "Delete your account?",
          body: (
            <>
              This permanently removes{" "}
              <strong>
                every business, record, receipt image, import, and sign-in
                credential
              </strong>{" "}
              on this account. It cannot be undone and nothing can be recovered
              afterwards.
            </>
          ),
          confirmLabel: "Delete my account",
          cancelLabel: "Keep my account",
          tone: "danger",
        });
        if (!confirmed || !isCurrent()) return;
        setSubmitting(true);
        await api.delete("/auth/me", { data: { currentPassword: password }, manualCreateAccount: account });
        deletedOwner.current = capturedOwner;
        if (isCurrent()) setDeleted(true);
      } else {
        setSubmitting(true);
      }
      let cleanupFailed = false;
      await clearManualRecordRecoveryForOwner(capturedOwner).catch(() => { cleanupFailed = true; });
      if (!isCurrent()) return;
      if (cleanupFailed) toast("Your account is deleted. This browser could not clear its saved recovery.");
      await onDeleted();
    } catch (err) {
      if (mounted.current && activeOwner.current === capturedOwner
        && (isCurrent() || (deletedOwner.current === capturedOwner && captureServerStateAccount() === null))) setError(deletedOwner.current
        ? "Your account is deleted. This browser could not finish signing out. Try Finish sign out below."
        : getErrorMessage(err));
    } finally {
      requestPending.current = false;
      if (mounted.current && activeOwner.current === capturedOwner) setSubmitting(false);
    }
  }

  return (
    <div className="border-t border-edge-danger bg-paper/75 p-5 sm:px-6">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="mb-1 text-lg font-semibold text-tone-danger">
            Delete account
          </h2>
          <p className="max-w-[65ch] text-sm leading-relaxed text-ink-500">
            Permanently removes every business, record, receipt image, import,
            and sign-in credential.
          </p>
        </div>
        <Button
          type="button"
          variant="danger"
          className="w-full shrink-0 sm:w-auto"
          disabled={deleted || submitting}
          onClick={() => {
            setIsExpanded((open) => !open);
            setError(null);
            if (isExpanded) setPassword("");
          }}
        >
          {isExpanded ? "Cancel" : "Delete account"}
        </Button>
      </div>

      {isExpanded ? (
        <form
          className="mt-6 border-t border-edge-danger pt-6"
          onSubmit={(event) => {
            event.preventDefault();
            void removeAccount();
          }}
        >
          <div className="ml-auto max-w-xl space-y-4">
            {/*
            No client-side rule beyond "type something": the only thing that can
            judge this password is the server, and the button is already disabled
            until the box has content. Inventing a length check here would refuse
            to attempt a deletion that would have worked.
          */}
            <Field label="Current password" htmlFor="deletePassword" required>
              <PasswordInput
                id="deletePassword"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                disabled={deleted || submitting}
              />
            </Field>
            {error ? <FormError>{error}</FormError> : null}
            {deleted ? <p role="status" className="text-sm text-ink-700">Your account is deleted. Finish signing out of this browser below.</p> : null}
            <div className="flex justify-end">
              <Button
                type="submit"
                variant="danger"
                className="w-full sm:w-auto"
                disabled={(!deleted && !password) || submitting}
              >
                {submitting ? deleted ? "Signing out…" : "Deleting…" : deleted ? "Finish sign out" : "Delete my account"}
              </Button>
            </div>
          </div>
        </form>
      ) : null}
    </div>
  );
}

