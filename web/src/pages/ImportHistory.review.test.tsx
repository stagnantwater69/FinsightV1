// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { ImportHistory } from "./ImportHistory";
import type { BusinessProfile, CsvImportReview, ImportBatchSummary, ImportReviewRecord } from "../lib/types";

/**
 * History â†’ review: every "Needs review" import says why and offers a fix,
 * and Delete appears only after the owner confirms a duplicate.
 */

const profile = { id: 1, name: "Sari-sari", timezone: "Asia/Manila" } as unknown as BusinessProfile;

type Params = Record<string, unknown> | undefined;
let getHandlers: Record<string, (params: Params) => unknown>;
const posted: { url: string; body: unknown }[] = [];
const confirmDeletion = vi.fn();
const deleteRequest = vi.fn();

vi.mock("../lib/api", () => ({
  api: {
    get: async (url: string, config?: { params?: Params }) => {
      const handler = getHandlers[url];
      if (!handler) throw new Error(`unmocked GET ${url}`);
      return { data: handler(config?.params) };
    },
    post: async (url: string, body: unknown) => {
      posted.push({ url, body });
      const { expenseIds = [], salesIds = [] } = body as { expenseIds?: number[]; salesIds?: number[] };
      return { data: { resolved: expenseIds.length + salesIds.length, duplicate: false, largeExpense: false } };
    },
    patch: async () => ({ data: {} }),
    delete: (...args: unknown[]) => deleteRequest(...args),
  },
}));
vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: profile, loading: false, error: null, refresh: async () => undefined }),
}));
vi.mock("../components/Toast", () => ({ useToast: () => () => {} }));
vi.mock("../components/ConfirmDialog", () => ({ useConfirm: () => confirmDeletion }));

function record(over: Partial<ImportReviewRecord>): ImportReviewRecord {
  return {
    id: 1, type: "expense", businessProfileId: 1, date: "2026-03-04", description: "Rice", vendor: null, amount: 100,
    source: "CSV_UPLOAD", reviewStatus: "Needs Review", duplicateStatus: "Not a Duplicate", duplicateOfRecordId: null,
    largeExpenseFlag: false, createdAt: "2026-03-04T00:00:00.000Z", ...over,
  };
}

const original = record({ id: 10, source: "MANUAL_ENTRY" });
const copy = record({ id: 11, duplicateStatus: "Flagged", duplicateOfRecordId: 10 });

const batch: ImportBatchSummary = {
  id: 7, title: "March books", uploadDate: "2026-03-05", status: "Needs Review", processingStatus: "COMPLETE", sourceRecord: null,
  review: { summary: "1 possible duplicate and 1 invalid date", possibleDuplicates: 1, largeExpenses: 0, skippedRows: 1, duplicateImport: null },
};

const review: CsvImportReview = {
  batch: { id: 7, title: "March books", uploadDate: "2026-03-05", status: "Needs Review", processingStatus: "COMPLETE" },
  possibleDuplicates: [{ record: copy, match: original }],
  possibleDuplicateCount: 1,
  largeExpenses: [],
  largeExpenseCount: 0,
  skippedRows: [{ row: 4, reason: 'Invalid date: "soon"', cells: { date: "soon", description: "Oil", amount: "200", vendor: "", category: "" } }],
  skippedRowsTruncated: false,
  sourceAvailable: true,
  duplicateImport: null,
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/records/history?tab=csv"]}>
      <ImportHistory />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  posted.length = 0;
  confirmDeletion.mockReset().mockResolvedValue(true);
  deleteRequest.mockReset().mockResolvedValue({ data: null });
  localStorage.clear();
  getHandlers = {
    "/records/csv-imports/batches": () => ({ items: [batch], totalCount: 1, nextCursor: null }),
    "/records/csv-imports/batches/7/review": () => review,
  };
});

describe("import history review", () => {
  it("opens deletion confirmation directly and deletes only the copy after approval", async () => {
    renderPage();
    expect(await screen.findByText("1 possible duplicate and 1 invalid date")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete duplicate/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Review issues, March books" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Existing entry");
    expect(within(dialog).queryByRole("button", { name: "Delete duplicate" })).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Row 4/)).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Confirm duplicate" }));
    expect(confirmDeletion).toHaveBeenCalledWith(expect.objectContaining({ title: "Delete this duplicate?", confirmLabel: "Delete duplicate" }));
    await waitFor(() => expect(posted).toHaveLength(1));
    // Only the flagged copy is sent: the original it matched is never part of the request.
    expect(posted[0]).toEqual({
      url: "/records/duplicates/resolve",
      body: { businessProfileId: 1, action: "discard", expenseIds: [11], salesIds: [] },
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Delete duplicate, March books" })).not.toBeInTheDocument());
  });

  it("keeps both without deleting anything", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Review issues, March books" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("button", { name: "Keep both" }));
    await waitFor(() => expect(posted[0]).toMatchObject({ body: { action: "keep", expenseIds: [11] } }));
  });

  it("retries a skipped row with the owner's correction", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Review issues, March books" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("button", { name: "Edit row 4" }));
    const date = await within(dialog).findByLabelText("Date");
    await userEvent.clear(date);
    await userEvent.type(date, "2026-03-02");
    await userEvent.click(within(dialog).getByRole("button", { name: "Import row" }));
    await waitFor(() => expect(posted[0]).toEqual({
      url: "/records/csv-imports/batches/7/skipped-rows/4/retry",
      body: { businessProfileId: 1, date: "2026-03-02", description: "Oil", amount: "200", vendor: "", category: "" },
    }));
  });

  it("keeps skipped rows compact and clears only the approved row from review", async () => {
    const [first] = review.skippedRows;
    const second = { ...first!, row: 5, cells: null };
    let skippedRows = [first!, second];
    getHandlers["/records/csv-imports/batches/7/review"] = () => ({ ...review, skippedRows });
    deleteRequest.mockImplementation(async () => {
      skippedRows = [first!];
      return { data: null };
    });
    confirmDeletion.mockResolvedValueOnce(false);
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Review issues, March books" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText("Row 4", { exact: true })).toBeInTheDocument();
    expect(dialog.queryByLabelText("Date")).not.toBeInTheDocument();
    const deleteRow = dialog.getByRole("button", { name: "Delete row 5" });
    await userEvent.click(deleteRow);
    expect(deleteRequest).not.toHaveBeenCalled();
    await userEvent.click(deleteRow);
    expect(deleteRequest).toHaveBeenCalledWith("/records/csv-imports/batches/7/skipped-rows/5", {
      params: { businessProfileId: 1 }, serverStateScope: { businessProfileId: 1 },
    });
    await waitFor(() => expect(dialog.queryByText("Row 5", { exact: true })).not.toBeInTheDocument());
    expect(dialog.getByText("Row 4", { exact: true })).toBeInTheDocument();
    expect(posted).toHaveLength(0);
  });

  it("keeps comparison and source visible when the owner confirms a duplicate import", async () => {
    const sameFile = { ...batch, sourceRecord: { id: 11, type: "expense" }, review: { summary: "Same file as an earlier import and 1 possible duplicate", possibleDuplicates: 1, largeExpenses: 0, skippedRows: 0, duplicateImport: { id: 3, title: "March books", uploadDate: "2026-03-01" } } };
    getHandlers["/records/csv-imports/batches"] = () => ({ items: [sameFile], totalCount: 1, nextCursor: null });
    getHandlers["/records/csv-imports/batches/7/undo"] = () => ({ records: 1, editedRecords: 0, status: "Completed" });
    confirmDeletion.mockResolvedValue(false);
    const footprint = { title: "March books", expenses: 1, sales: 0, expenseTotal: 100, salesTotal: 0, firstDate: "2026-03-04", lastDate: "2026-03-04" };
    getHandlers["/records/csv-imports/batches/7/review"] = () => ({
      ...review,
      skippedRows: [],
      duplicateImport: { earlier: { ...footprint, id: 3, uploadDate: "2026-03-01" }, current: { ...footprint, id: 7, uploadDate: "2026-03-05" } },
    });
    renderPage();
    const compare = await screen.findByRole("button", { name: "Compare duplicates, March books" });
    const history = screen.getByRole("table", { name: "CSV import history" });
    expect(within(history).getByRole("link", { name: "View import source for March books" })).toBeInTheDocument();
    expect(within(history).getByRole("button", { name: "Delete import, March books" })).toBeInTheDocument();
    expect(within(history).queryByText("Duplicate confirmed")).not.toBeInTheDocument();
    await userEvent.click(compare);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Same file imported twice");
    await userEvent.click(within(dialog).getAllByRole("button", { name: "Confirm duplicate" })[0]!);
    expect(confirmDeletion).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: "Delete import" }), expect.any(AbortSignal));
    expect(posted).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(await screen.findByRole("button", { name: "Delete import, March books" })).toBeInTheDocument();
    expect(within(history).getByText("Duplicate confirmed")).toBeInTheDocument();
    expect(compare).toBeInTheDocument();
    expect(within(history).getByRole("link", { name: "View import source for March books" })).toBeInTheDocument();
  });
});
