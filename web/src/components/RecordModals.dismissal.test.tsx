// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AddExpenseModal, type DuplicateExpenseSeed } from "./AddExpenseModal";
import { AddSalesModal } from "./AddSalesModal";
import { ConfirmProvider } from "./ConfirmDialog";
import { todayIso } from "../lib/dates";

/**
 * Closing and reopening the Records add/edit popups.
 *
 * Escape, the backdrop and Close used to close a popup with a save in flight.
 * The close reset the form, the save's `finally` then saw a different form and
 * never cleared `submitting`, so the next open showed a stuck "Saving…". These
 * tests pin the fix: dismissal is blocked while saving, pending state belongs to
 * the request that set it, a request from an earlier open is ignored, and a form
 * with changes asks before it is thrown away while an untouched one does not.
 */

if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute("open"); };
}

const TZ = "Asia/Manila";
const TODAY = todayIso(TZ);

type Recovery = {
  loading: boolean; busy: boolean; frozen: boolean; corrupt: boolean; pending: unknown; deferredDraft: unknown;
  error: string | null; ownerId: number; checkedRecords: boolean;
  save: ReturnType<typeof vi.fn>; setCheckedRecords: () => void; resolveAfterChecking: () => void;
};

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  toast: vi.fn(),
  refresh: vi.fn(async () => {}),
  selected: {} as Record<string, unknown>,
  recovery: {} as Recovery,
}));

vi.mock("../lib/api", () => ({ api: { get: mocks.get, patch: mocks.patch } }));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ profile: { id: 17 } }) }));
vi.mock("../lib/useManualRecordCreate", () => ({ useManualRecordCreate: () => mocks.recovery }));
vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: mocks.selected, refresh: mocks.refresh }),
}));
vi.mock("../context/ExpenseCategoryContext", () => ({ useExpenseCategories: () => ({
  categories: [{ id: 2, name: "Packaging" }], loading: false, recentCategoryIds: [], rememberCategory: vi.fn(),
}) }));
vi.mock("./Toast", () => ({ useToast: () => mocks.toast }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const SAVED_RECORD = { id: 50, type: "expense", amount: 120, description: "Rice", date: TODAY };

beforeEach(() => {
  mocks.get.mockReset();
  mocks.patch.mockReset();
  mocks.toast.mockReset();
  mocks.selected = { id: 1, timezone: TZ };
  mocks.recovery = {
    loading: false, busy: false, frozen: false, corrupt: false, pending: null, deferredDraft: null,
    error: null, ownerId: 17, checkedRecords: false,
    save: vi.fn(async () => SAVED_RECORD), setCheckedRecords: () => {}, resolveAfterChecking: () => {},
  };
});

type Kind = "expense" | "sales";
type Props = { open?: boolean; recordId?: number; businessProfileId?: number; duplicateFrom?: DuplicateExpenseSeed };

function harness(kind: Kind) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const element = ({ open = true, recordId, businessProfileId = 1, duplicateFrom }: Props = {}): ReactElement => (
    <MemoryRouter>
      <ConfirmProvider>
        {kind === "expense" ? (
          <AddExpenseModal businessProfileId={businessProfileId} open={open} onClose={onClose} onSaved={onSaved} recordId={recordId} duplicateFrom={duplicateFrom} />
        ) : (
          <AddSalesModal businessProfileId={businessProfileId} open={open} onClose={onClose} onSaved={onSaved} recordId={recordId} duplicateFrom={duplicateFrom} />
        )}
      </ConfirmProvider>
    </MemoryRouter>
  );
  return { onClose, onSaved, element };
}

const saveLabel = (kind: Kind) => (kind === "expense" ? "Save expense" : "Save sale");
const formDialog = () => screen.getAllByRole("dialog").find((d) => !d.classList.contains("confirm-dialog"))!;

async function fillValid(kind: Kind, user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/^Amount/), "120");
  if (kind === "expense") {
    await user.type(screen.getByLabelText(/^Description/), "Rice");
    await user.selectOptions(screen.getByLabelText(/^Category/), "2");
  }
}

describe.each<Kind>(["expense", "sales"])("%s popup dismissal", (kind) => {
  it("ignores Escape, the backdrop and Close while a save is pending", async () => {
    const user = userEvent.setup();
    const save = deferred<typeof SAVED_RECORD>();
    mocks.recovery.save = vi.fn(() => save.promise);
    const h = harness(kind);
    render(h.element());
    await fillValid(kind, user);
    await user.click(screen.getByRole("button", { name: saveLabel(kind) }));
    expect(await screen.findByRole("button", { name: "Saving…" })).toBeDisabled();

    const close = within(formDialog()).getByRole("button", { name: "Close" });
    expect(close).toBeDisabled();
    fireEvent.click(close);
    fireEvent(formDialog(), new Event("cancel", { cancelable: true }));
    fireEvent.click(formDialog());
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(h.onClose).not.toHaveBeenCalled();
    expect(screen.queryByText("Discard changes?")).not.toBeInTheDocument();

    await act(async () => { save.resolve(SAVED_RECORD); });
    await waitFor(() => expect(h.onClose).toHaveBeenCalledTimes(1));
    expect(mocks.toast).toHaveBeenCalledTimes(1);
  });

  it("is not stuck on Saving… after a forced close mid-save, and the stale save does nothing to the reopened form", async () => {
    const user = userEvent.setup();
    const save = deferred<typeof SAVED_RECORD>();
    mocks.recovery.save = vi.fn(() => save.promise);
    const h = harness(kind);
    const view = render(h.element());
    await fillValid(kind, user);
    await user.click(screen.getByRole("button", { name: saveLabel(kind) }));
    await screen.findByRole("button", { name: "Saving…" });

    // The parent closes it (navigation, business switch) and the owner opens it again.
    view.rerender(h.element({ open: false }));
    view.rerender(h.element({ open: true }));
    expect(await screen.findByRole("button", { name: saveLabel(kind) })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Saving…" })).not.toBeInTheDocument();

    await act(async () => { save.resolve(SAVED_RECORD); });
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(h.onClose).not.toHaveBeenCalled();
    expect(h.onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: saveLabel(kind) })).toBeEnabled();
  });

  it("closes an untouched form without asking", async () => {
    const user = userEvent.setup();
    const h = harness(kind);
    render(h.element());
    await user.click(within(formDialog()).getByRole("button", { name: "Close" }));
    expect(h.onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Discard changes?")).not.toBeInTheDocument();
  });

  it("asks before discarding a changed form, and Keep editing keeps it", async () => {
    const user = userEvent.setup();
    const h = harness(kind);
    render(h.element());
    await user.type(screen.getByLabelText(/^Amount/), "75");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Discard changes?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(h.onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/^Amount/)).toHaveValue(75);

    fireEvent(formDialog(), new Event("cancel", { cancelable: true }));
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    expect(h.onClose).toHaveBeenCalledTimes(1);
  });

  it("asks when only the recorded-balance answer changed", async () => {
    const user = userEvent.setup();
    mocks.selected = { id: 1, timezone: TZ, availableFundsBaselineAt: "2026-01-01T00:00:00.000Z", availableFundsBaselineDate: TODAY };
    const h = harness(kind);
    render(h.element());
    await user.click(screen.getByLabelText("Yes, it was already included"));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Discard changes?")).toBeInTheDocument();
    expect(h.onClose).not.toHaveBeenCalled();
  });

  it("counts fields restored by a recovery as changes once that recovery is cleared", async () => {
    const user = userEvent.setup();
    const body = { businessProfileId: 1, date: TODAY, description: "Restored entry", amount: 310, categoryId: 2, idempotencyKey: "k-1" };
    const h = harness(kind);
    const view = render(h.element());
    // The stored recovery is read asynchronously after the popup opens.
    mocks.recovery = { ...mocks.recovery, pending: { version: 1, body, dispatchCount: 1 } };
    view.rerender(h.element());
    expect(await screen.findByDisplayValue("Restored entry")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry original save" })).toBeInTheDocument();

    // A definite rejection clears the stored recovery but leaves its values in the form.
    mocks.recovery = { ...mocks.recovery, pending: null };
    view.rerender(h.element());
    expect(screen.getByDisplayValue("Restored entry")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Discard changes?")).toBeInTheDocument();
    expect(h.onClose).not.toHaveBeenCalled();
  });

  it("does not let earlier typed amount text judge an amount set by a reopen or duplicate", async () => {
    const user = userEvent.setup();
    const h = harness(kind);
    const view = render(h.element());
    await fillValid(kind, user);
    await user.clear(screen.getByLabelText(/^Amount/));
    await user.type(screen.getByLabelText(/^Amount/), "1.000");
    await user.click(screen.getByRole("button", { name: saveLabel(kind) }));
    expect(await screen.findByText("Use up to 2 decimal places, like 1250.50.")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Amount/)).toHaveFocus();
    view.rerender(h.element({ open: false }));
    view.rerender(h.element({ duplicateFrom: { description: "Rice", vendor: "", categoryId: 2, amount: 1 } }));
    expect(await screen.findByLabelText(/^Amount/)).toHaveValue(1);
    await user.click(screen.getByRole("button", { name: saveLabel(kind) }));
    expect(screen.queryByText("Use up to 2 decimal places, like 1250.50.")).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.recovery.save).toHaveBeenCalledTimes(1));
    expect(mocks.recovery.save.mock.calls[0][0]).toMatchObject({ amount: 1 });
  });
});

describe.each<Kind>(["expense", "sales"])("edit %s popup loading", (kind) => {
  const url = kind === "expense" ? "/records/expenses/9" : "/records/sales/9";
  const record = (description: string, amount = 240) => ({
    data: { id: 9, type: kind, businessProfileId: 1, date: "2026-03-04T00:00:00.000Z", categoryId: 2, description, vendor: null, amount, origin: null },
  });

  it("keeps fields and Save disabled until the record loads, and Try again reloads it", async () => {
    const user = userEvent.setup();
    mocks.get.mockRejectedValueOnce(new Error("Network down")).mockResolvedValueOnce(record("Paper bags"));
    const h = harness(kind);
    render(h.element({ recordId: 9 }));

    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByLabelText(/^Amount/)).toBeDisabled();
    expect(screen.getByLabelText(/^Description/)).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    fireEvent.submit(screen.getByRole("button", { name: "Save changes" }).closest("form")!);
    expect(mocks.patch).not.toHaveBeenCalled();

    await user.click(tryAgain);
    expect(await screen.findByDisplayValue("Paper bags")).toBeEnabled();
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(mocks.get.mock.calls.every(([u]) => u === url)).toBe(true);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("ignores a response that arrives after a close and reopen or a business switch", async () => {
    const first = deferred<ReturnType<typeof record>>();
    const second = deferred<ReturnType<typeof record>>();
    const third = deferred<ReturnType<typeof record>>();
    mocks.get.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);
    const h = harness(kind);
    const view = render(h.element({ recordId: 9 }));
    view.rerender(h.element({ recordId: 9, open: false }));
    view.rerender(h.element({ recordId: 9 }));
    view.rerender(h.element({ recordId: 9, businessProfileId: 2 }));
    expect(mocks.get).toHaveBeenCalledTimes(3);

    await act(async () => { third.resolve(record("Current business", 99)); });
    expect(await screen.findByDisplayValue("Current business")).toBeInTheDocument();
    await act(async () => {
      second.resolve(record("Earlier open", 11));
      first.resolve(record("First open", 22));
    });
    expect(screen.getByDisplayValue("Current business")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Amount/)).toHaveValue(99);
  });
});
