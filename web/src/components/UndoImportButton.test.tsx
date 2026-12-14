// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "./ConfirmDialog";
import { UndoImportButton } from "./UndoImportButton";

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn() }));
vi.mock("../lib/api", () => ({ api: { get: mocks.get, post: mocks.post } }));
vi.mock("./Toast", () => ({ useToast: () => mocks.toast }));

function renderButton(onUndone = vi.fn()) {
  render(
    <ConfirmProvider>
      <UndoImportButton batchId={7} businessProfileId={3} onUndone={onUndone} />
    </ConfirmProvider>,
  );
  return onUndone;
}

describe("UndoImportButton", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps edited records unless the owner ticks the box", async () => {
    mocks.get.mockResolvedValue({ data: { records: 5, editedRecords: 2, status: "Completed" } });
    mocks.post.mockResolvedValue({ data: { deleted: 3, kept: 2, status: "Partly undone" } });
    const onUndone = renderButton();

    await userEvent.click(screen.getByRole("button", { name: "Undo this import" }));
    expect(await screen.findByText(/deletes 3 records/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Undo import" }));

    await waitFor(() => expect(onUndone).toHaveBeenCalled());
    expect(mocks.post).toHaveBeenCalledWith(
      "/records/csv-imports/batches/7/undo",
      { includeEdited: false },
      { serverStateScope: { businessProfileId: 3 } },
    );
  });

  it("sends includeEdited when the box is ticked", async () => {
    mocks.get.mockResolvedValue({ data: { records: 5, editedRecords: 2, status: "Completed" } });
    mocks.post.mockResolvedValue({ data: { deleted: 5, kept: 0, status: "Undone" } });
    renderButton();

    await userEvent.click(screen.getByRole("button", { name: "Undo this import" }));
    await userEvent.click(await screen.findByRole("checkbox", { name: /Also delete the 2 records I edited/ }));
    await userEvent.click(screen.getByRole("button", { name: "Undo import" }));

    await waitFor(() => expect(mocks.post).toHaveBeenCalled());
    expect(mocks.post.mock.calls[0][1]).toEqual({ includeEdited: true });
  });

  it("says so instead of asking when nothing is left", async () => {
    mocks.get.mockResolvedValue({ data: { records: 0, editedRecords: 0, status: "Undone" } });
    renderButton();

    await userEvent.click(screen.getByRole("button", { name: "Undo this import" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "This import has no records left to remove.");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("can mark a finished import with no saved records as undone from History", async () => {
    mocks.get.mockResolvedValue({ data: { records: 0, editedRecords: 0, status: "Needs Review" } });
    mocks.post.mockResolvedValue({ data: { deleted: 0, kept: 0, status: "Undone" } });
    const onUndone = vi.fn();
    render(
      <ConfirmProvider>
        <UndoImportButton batchId={7} businessProfileId={3} onUndone={onUndone} label="Delete import" title="Delete this import?" allowEmpty />
      </ConfirmProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete import" }));
    expect(await screen.findByText(/marks the import as Undone/)).toBeVisible();
    await userEvent.click(screen.getAllByRole("button", { name: "Delete import" }).at(-1)!);
    await waitFor(() => expect(onUndone).toHaveBeenCalledWith({ deleted: 0, kept: 0, status: "Undone" }));
  });

  it.each(["unmount", "batch change", "business change"])("ignores a preview that resolves after %s", async (change) => {
    const preview = { data: { records: 5, editedRecords: 0, status: "Completed" } };
    let resolvePreview!: (result: typeof preview) => void;
    mocks.get.mockReturnValue(new Promise<typeof preview>((resolve) => { resolvePreview = resolve; }));
    const onUndone = vi.fn();
    const { rerender } = render(
      <ConfirmProvider><UndoImportButton batchId={7} businessProfileId={3} onUndone={onUndone} /></ConfirmProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Undo this import" }));
    expect(mocks.get).toHaveBeenCalled();
    rerender(
      <ConfirmProvider>{change === "unmount" ? null : (
        <UndoImportButton batchId={change === "batch change" ? 8 : 7}
          businessProfileId={change === "business change" ? 4 : 3} onUndone={onUndone} />
      )}</ConfirmProvider>,
    );
    await act(async () => { resolvePreview(preview); });

    expect(screen.queryByRole("dialog", { name: "Undo this import?" })).toBeNull();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("identifies the import and closes the confirmation if the button unmounts", async () => {
    mocks.get.mockResolvedValue({ data: { records: 5, editedRecords: 0, status: "Completed" } });
    const { rerender } = render(
      <ConfirmProvider>
        <UndoImportButton batchId={7} businessProfileId={3} importTitle="December sales" onUndone={vi.fn()} />
      </ConfirmProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Undo this import, December sales" }));
    expect(await screen.findByRole("dialog", { name: "Undo this import?" })).toHaveTextContent("December sales");

    rerender(<ConfirmProvider>{null}</ConfirmProvider>);

    expect(screen.queryByRole("dialog", { name: "Undo this import?" })).toBeNull();
    expect(mocks.post).not.toHaveBeenCalled();
  });
});
