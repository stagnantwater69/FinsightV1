import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { X } from "lucide-react";
import { Button } from "../../components/Button";
import { DataTable, type Column } from "../../components/DataTable";
import { Field, TextInput } from "../../components/Field";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useAuth } from "../../context/AuthContext";
import { getErrorMessage } from "../../lib/errors";
import { useDebounced, useHorizontalTabKeys } from "../../lib/hooks";
import { AdminPageHeader, LoadState, StatusChip } from "./AdminApp";
import { AuditList } from "./AdminAuditPage";
import { AdminPlanTab } from "./AdminPlanTab";
import {
  adminApi,
  formatWhen,
  fullName,
  STATUS_LABEL,
  useAdminData,
  type AccountStatus,
  type AdminAccount,
  type AdminAccountDetail,
} from "./adminApi";
import { verifyCode } from "./mfa";

const SIGN_IN_LABEL: Record<string, string> = { email: "Email and password", google: "Google" };

export function AdminUsersPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const sort = params.get("sort") ?? "newest";
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim(), 300);
  const key = `${status}|${sort}|${q}`;
  const { data, loading, error, reload } = useAdminData(() => adminApi.users({ status: status || undefined, sort, q: q || undefined }), key);
  const [more, setMore] = useState<{ key: string; users: AdminAccount[]; nextCursor: number | null } | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const extra = more?.key === key ? more : null;
  const users = [...(data?.users ?? []), ...(extra?.users ?? [])];
  const nextCursor = extra ? extra.nextCursor : (data?.nextCursor ?? null);

  function setParam(name: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  }

  async function loadMore() {
    if (nextCursor === null || loadingMore) return;
    setMoreError(null);
    setLoadingMore(true);
    const pageKey = key;
    try {
      const page = await adminApi.users({ status: status || undefined, sort, q: q || undefined, cursor: nextCursor });
      // Appended only to the list it was asked for; a filter changed meanwhile drops it.
      setMore((prev) => {
        const base = prev?.key === pageKey ? prev.users : [];
        return { key: pageKey, users: [...base, ...page.users], nextCursor: page.nextCursor };
      });
    } catch (err) {
      setMoreError(getErrorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  }

  const columns: Column<AdminAccount>[] = [
    {
      key: "name",
      header: "Name",
      width: "grow",
      cell: (user) => (
        <button type="button" onClick={() => setOpenId(user.id)} className="min-h-tap text-left font-semibold text-brand-700 hover:underline">
          {fullName(user)}
          {user.role === "ADMIN" ? <span className="ml-2 text-xs font-bold text-tone-info">Admin</span> : null}
        </button>
      ),
    },
    { key: "email", header: "Email", cell: (user) => <span className="break-all text-ink-700">{user.email}</span> },
    { key: "status", header: "Status", cell: (user) => <StatusChip status={user.status} label={STATUS_LABEL[user.status]} /> },
    { key: "profiles", header: "Businesses", align: "right", cell: (user) => <span className="figure">{user.businessProfileCount}</span> },
    { key: "joined", header: "Joined", cell: (user) => <span className="text-ink-500">{new Date(user.createdAt).toLocaleDateString("en-PH", { dateStyle: "medium" })}</span> },
  ];

  return (
    <>
      <AdminPageHeader title="Users">
        Account details only. Administrators can't see anyone's sales, expenses, receipts, chats or business names.
      </AdminPageHeader>
      <div className="mb-4 flex flex-wrap gap-2">
        <label className="sr-only" htmlFor="user-search">Search by name or email</label>
        <TextInput id="user-search" type="search" placeholder="Search name or email" value={search} onChange={(event) => setSearch(event.target.value)} className="max-w-sm flex-1" />
        <label className="sr-only" htmlFor="user-status">Status</label>
        <select id="user-status" value={status} onChange={(event) => setParam("status", event.target.value)} className="min-h-tap rounded-lg border border-control-edge bg-paper px-3 text-sm text-ink-800">
          <option value="">All statuses</option>
          {(Object.keys(STATUS_LABEL) as AccountStatus[]).map((value) => (
            <option key={value} value={value}>{STATUS_LABEL[value]}</option>
          ))}
        </select>
        <label className="sr-only" htmlFor="user-sort">Sort</label>
        <select id="user-sort" value={sort} onChange={(event) => setParam("sort", event.target.value)} className="min-h-tap rounded-lg border border-control-edge bg-paper px-3 text-sm text-ink-800">
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="name">Last name A to Z</option>
        </select>
      </div>
      <LoadState loading={false} error={error} onRetry={reload} />
      {!error ? (
        <DataTable
          rows={users}
          columns={columns}
          getRowKey={(user) => String(user.id)}
          loading={loading && !data}
          caption="FinSight accounts"
          paginate={false}
          empty={<p className="py-8 text-center text-sm text-ink-500">{q || status ? "No accounts match." : "No accounts yet."}</p>}
          mobileRow={(user) => (
            <button type="button" onClick={() => setOpenId(user.id)} className="flex w-full items-start justify-between gap-3 py-1 text-left">
              <span className="min-w-0">
                <span className="block font-semibold text-ink-900">{fullName(user)}</span>
                <span className="block break-all text-sm text-ink-500">{user.email}</span>
              </span>
              <StatusChip status={user.status} label={STATUS_LABEL[user.status]} />
            </button>
          )}
        />
      ) : null}
      {moreError ? <p role="alert" className="mt-2 text-sm text-tone-danger">{moreError}</p> : null}
      {nextCursor !== null && data ? (
        <div className="mt-3 flex justify-center">
          <Button type="button" variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Show more accounts"}
          </Button>
        </div>
      ) : null}
      <UserDrawer userId={openId} onClose={() => setOpenId(null)} onChanged={() => { setMore(null); reload(); }} />
    </>
  );
}

function UserDrawer({ userId, onClose, onChanged }: { userId: number | null; onClose: () => void; onChanged: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { profile } = useAuth();
  const [tab, setTab] = useState<"account" | "plan" | "history">("account");
  const [changing, setChanging] = useState(false);
  const { data, loading, error, reload } = useAdminData(
    () => (userId === null ? Promise.resolve(null) : adminApi.user(userId)),
    String(userId),
  );
  // The answer to a status change, shown until the drawer closes; reopening always refetches.
  const [fresh, setFresh] = useState<AdminAccountDetail | null>(null);
  const user = fresh?.id === userId ? fresh : data;
  const onTabKeys = useHorizontalTabKeys();

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (userId !== null && !node.open) {
      setTab("account");
      setFresh(null);
      node.showModal();
    }
    if (userId === null && node.open) node.close();
  }, [userId]);

  const canChange = user && user.id !== profile?.id && (user.status === "ACTIVE" || user.status === "SUSPENDED");

  return (
    <dialog
      ref={dialog}
      aria-label="Account details"
      onCancel={(event) => {
        event.preventDefault();
        if (!changing) onClose();
      }}
      className="m-0 ml-auto h-full max-h-none w-full max-w-xl bg-paper-50 p-0 text-ink-900 shadow-lg backdrop:bg-ink-900/40 motion-safe:animate-slide-up"
    >
      <div className="flex items-center justify-between gap-2 border-b border-paper-200 bg-paper px-5 py-3">
        <h2 className="min-w-0 truncate text-lg font-bold">{user ? fullName(user) : "Account"}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="grid h-11 w-11 place-items-center rounded-lg text-ink-500 hover:bg-paper-100">
          <X aria-hidden className="h-5 w-5" />
        </button>
      </div>
      <div className="px-5 py-4">
        <LoadState loading={loading && !user} error={error} onRetry={reload} />
        {user ? (
          <>
            <div role="tablist" aria-label="Account sections" onKeyDown={onTabKeys} className="mb-4 flex gap-1 border-b border-paper-200">
              {(["account", "plan", "history"] as const).map((name) => (
                <button
                  key={name}
                  role="tab"
                  type="button"
                  id={`admin-tab-${name}`}
                  aria-controls="admin-tabpanel"
                  aria-selected={tab === name}
                  tabIndex={tab === name ? 0 : -1}
                  onClick={() => setTab(name)}
                  className={`min-h-tap border-b-2 px-3 text-sm font-semibold ${tab === name ? "border-brand-600 text-ink-900" : "border-transparent text-ink-500 hover:text-ink-800"}`}
                >
                  {name === "account" ? "Account" : name === "plan" ? "Plan & usage" : `History (${user.history.length})`}
                </button>
              ))}
            </div>
            <div role="tabpanel" id="admin-tabpanel" aria-labelledby={`admin-tab-${tab}`}>
            {tab === "account" ? (
              <>
                <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-5 gap-y-2 text-sm">
                  <dt className="font-semibold text-ink-500">Email</dt>
                  <dd className="break-all">{user.email}</dd>
                  <dt className="font-semibold text-ink-500">Status</dt>
                  <dd><StatusChip status={user.status} label={STATUS_LABEL[user.status]} /></dd>
                  <dt className="font-semibold text-ink-500">Role</dt>
                  <dd>{user.role === "ADMIN" ? "Administrator" : "Business owner"}</dd>
                  <dt className="font-semibold text-ink-500">Signs in with</dt>
                  <dd>{user.signInMethods === null ? "Couldn't check right now" : user.signInMethods.map((method) => SIGN_IN_LABEL[method] ?? method).join(", ") || "Not set"}</dd>
                  <dt className="font-semibold text-ink-500">Businesses</dt>
                  <dd className="figure">{user.businessProfileCount}</dd>
                  <dt className="font-semibold text-ink-500">Joined</dt>
                  <dd>{formatWhen(user.createdAt)}</dd>
                  <dt className="font-semibold text-ink-500">Account id</dt>
                  <dd className="figure">{user.id}</dd>
                </dl>
                <p className="mt-4 rounded-lg bg-paper-100 p-3 text-sm text-ink-600">
                  This account's records, receipts and chats are private to its owner and are not shown here.
                </p>
                {canChange ? (
                  <div className="mt-5 flex justify-end">
                    <Button type="button" variant={user.status === "ACTIVE" ? "danger" : "brand"} onClick={() => setChanging(true)}>
                      {user.status === "ACTIVE" ? "Suspend account" : "Reactivate account"}
                    </Button>
                  </div>
                ) : user.id === profile?.id ? (
                  <p className="mt-4 text-sm text-ink-500">You can't change the status of your own account.</p>
                ) : null}
              </>
            ) : tab === "plan" ? (
              <AdminPlanTab userId={user.id} name={fullName(user)} />
            ) : (
              <AuditList entries={user.history} empty="No administrator has changed this account." showTarget={false} />
            )}
            </div>
            {changing ? (
              <StatusDialog
                user={user}
                onClose={() => setChanging(false)}
                onDone={(updated) => {
                  setFresh(updated);
                  setChanging(false);
                  onChanged();
                }}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </dialog>
  );
}

function StatusDialog({ user, onClose, onDone }: { user: AdminAccountDetail; onClose: () => void; onDone: (user: AdminAccountDetail) => void }) {
  const suspending = user.status === "ACTIVE";
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ reason?: string; code?: string; form?: string }>({});
  const toast = useToast();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const digits = code.replace(/\s/g, "");
    const next = {
      reason: reason.trim().length < 5 ? "Give a reason of at least 5 characters. It is kept in the audit log." : undefined,
      code: digits.length !== 6 ? "Enter the 6-digit code from your authenticator." : undefined,
    };
    setErrors(next);
    if (next.reason || next.code) return;
    setBusy(true);
    try {
      await verifyCode(digits);
      const updated = await adminApi.setStatus(user.id, suspending ? "SUSPENDED" : "ACTIVE", reason.trim());
      toast(suspending ? `${fullName(user)} is suspended and signed out everywhere.` : `${fullName(user)} can sign in again.`);
      onDone(updated);
    } catch (err) {
      setErrors({ form: getErrorMessage(err) });
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} busy={busy} title={suspending ? `Suspend ${fullName(user)}?` : `Reactivate ${fullName(user)}?`}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-ink-600">
          {suspending
            ? "They are signed out on every device and can't sign in until an administrator reactivates the account. Their records are kept."
            : "They can sign in again straight away with their usual method."}
        </p>
        <Field label="Reason" htmlFor="status-reason" error={errors.reason} hint="Kept in the audit log.">
          <textarea
            id="status-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            rows={3}
            className="w-full rounded-lg border border-control-edge bg-paper px-3 py-2 text-base text-ink-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          />
        </Field>
        <Field label="Authenticator code" htmlFor="status-code" error={errors.code} hint="Confirms it's you making this change.">
          {/* A plain field, not CodeInput: that one submits on the sixth digit, and this change must wait for the button. */}
          <TextInput
            id="status-code"
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            disabled={busy}
            inputMode="numeric"
            autoComplete="one-time-code"
            className="max-w-[10rem] tracking-[0.3em]"
          />
        </Field>
        {errors.form ? <p role="alert" className="text-sm text-tone-danger">{errors.form}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant={suspending ? "danger" : "brand"} disabled={busy}>
            {busy ? "Saving…" : suspending ? "Suspend account" : "Reactivate account"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
