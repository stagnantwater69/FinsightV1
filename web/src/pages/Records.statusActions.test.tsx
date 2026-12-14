// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ profile: { id: 17 } }) }));
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { Records } from "./Records";
import { RecordSource } from "./RecordSource";
import { RECORD_SOURCE_PATH } from "../lib/recordSource";
import type { BusinessProfile, RecordItem } from "../lib/types";

/** The status column is where the owner acts: "Check" explains and confirms, "Repeat?" compares. */

const profile = {
  id: 1,
  name: "Sari-sari",
  availableFunds: 50000,
  expectedMonthlyExpenses: 20000,
  largeExpenseThresholdPercent: 25,
} as unknown as BusinessProfile;

const base = {
  type: "expense",
  businessProfileId: 1,
  date: "2026-10-17T00:00:00.000Z",
  categoryId: 1,
  source: "MANUAL_ENTRY",
  largeExpenseFlag: false,
  reviewStatus: "Reviewed",
  duplicateStatus: "Not Checked",
} as const;

const records = [
  { ...base, id: 1, description: "Freezer repair", amount: 8000, source: "RECEIPT_SCAN", receiptScanId: 40, largeExpenseFlag: true, reviewStatus: "Needs Review" },
  { ...base, id: 2, description: "Rice sacks", amount: 900, duplicateStatus: "Flagged" },
  { ...base, id: 3, description: "Ice", amount: 60 },
  { ...base, id: 1, type: "sales", description: "CSV item", amount: 50.5, source: "CSV_UPLOAD", importBatchId: 81 },
] as unknown as RecordItem[];

const patches: { url: string; body: unknown }[] = [];
const compared: unknown[] = [];
const sourceRequests: unknown[] = [];
const importedSale = { ...records[3], categoryId: undefined };
const importedExpense = { ...records[3], type: "expense", categoryId: 1 };

vi.mock("../lib/api", () => ({
  api: {
    get: async (url: string, config?: { params?: { recordType?: string; importBatchId?: number } }) => {
      if (url === "/records/search" && config?.params?.importBatchId === 81) {
        return { data: { items: [importedExpense, importedSale], totalCount: 2 } };
      }
      if (url === "/records/search") return { data: { items: records, nextCursor: null } };
      if (url === "/records/flagged/count") return { data: { expenses: 2, sales: 0, total: 2 } };
      if (url === "/records/expenses/1") return {
        data: {
          ...records[0],
          vendor: "Hardware shop",
          origin: {
            kind: "receipt_scan",
            scanId: 40,
            items: [
              { id: 20, lineNumber: 2, name: "Door gasket", quantity: 2, unitPrice: 4000, amount: 8000, categoryName: "Repairs" },
            ],
            otherLines: [
              { lineNumber: 1, name: "Measuring tape", quantity: null, unitPrice: null, amount: 350, recordId: 4 },
            ],
            siblings: [{ id: 4, description: "Equipment", amount: 350, categoryId: 2, categoryName: "Tools" }],
          },
        },
      };
      if (url === "/records/source") {
        sourceRequests.push(config?.params);
        if (config?.params?.recordType === "sales") return {
          data: {
            kind: "csv_import", sourceId: 81, title: "owner.csv", nextCursor: null, files: [],
            selectedRecord: importedSale, records: [], selectedPosition: 1,
            csvSummary: {
              totalRows: 2, mixedTypes: true, firstDate: base.date, lastDate: base.date,
              categories: [{ id: 1, name: "Inventory" }],
            },
          },
        };
        return {
          data: {
            kind: "receipt_scan", sourceId: 40, title: "Hardware shop", nextCursor: null,
            files: [
              { label: "Receipt page 1", url: "https://files.example/receipt.jpeg" },
              { label: "Receipt page 2", url: "https://files.example/receipt-2.jpeg" },
            ],
            selectedRecord: records[0],
            records: [{ ...records[0], id: 4, description: "Equipment" }],
          },
        };
      }
      throw new Error(`unmocked GET ${url}`);
    },
    post: async () => ({ data: {} }),
    patch: async (url: string, body: unknown) => {
      patches.push({ url, body });
      return { data: {} };
    },
    delete: async () => ({ data: {} }),
  },
}));
vi.mock("../context/BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ selected: profile, profiles: [profile], selectProfile: vi.fn() }) }));
vi.mock("../context/ExpenseCategoryContext", () => ({ useExpenseCategories: () => ({ categories: [] }) }));
vi.mock("../components/Toast", () => ({ useToast: () => () => {} }));
vi.mock("../components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("../components/AddExpenseModal", () => ({ AddExpenseModal: () => null }));
vi.mock("../components/AddSalesModal", () => ({ AddSalesModal: () => null }));
vi.mock("../components/DuplicateReviewModal", () => ({
  DuplicateReviewModal: ({ open, recordId }: { open: boolean; recordId: number | null }) => {
    if (open) compared.push(recordId);
    return null;
  },
}));

function renderPage(entry = "/records") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/records" element={<Records />} />
        <Route path={RECORD_SOURCE_PATH} element={<RecordSource />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  patches.length = 0;
  compared.length = 0;
  sourceRequests.length = 0;
});

describe("clickable record statuses", () => {
  it("explains a Check with the owner's own threshold and confirms it in place", async () => {
    const user = userEvent.setup();
    renderPage();

    const [check] = await screen.findAllByRole("button", { name: /Needs your review: why Freezer repair/ });
    await user.click(check!);
    expect(screen.getByText(/large-expense threshold of/)).toHaveTextContent("₱5,000.00");

    const popup = check!.parentElement!;
    await user.click(within(popup).getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(patches).toEqual([{ url: "/records/expenses/1", body: { reviewStatus: "Reviewed" } }]));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Needs your review: why Freezer repair/ })).not.toBeInTheDocument(),
    );
  });

  it("opens the compare window from Repeat?", async () => {
    const user = userEvent.setup();
    renderPage();

    const [repeat] = await screen.findAllByRole("button", { name: /Possible duplicate: compare Rice sacks/ });
    await user.click(repeat!);
    expect(compared).toContain(2);
  });

  it("leaves Confirmed as plain text", async () => {
    renderPage();
    await screen.findAllByText("Ice");
    expect(screen.queryByRole("button", { name: /(review: why|compare) Ice/ })).not.toBeInTheDocument();
  });
});

describe("record source details", () => {
  it.each([
    ["Receipt scan for Freezer repair", "/records/source/1/expense/1?type=expense", "Hardware shop"],
    ["CSV upload for CSV item", "/records/source/1/sales/1?type=expense", "owner.csv"],
  ])("opens %s inside FinSight and keeps the ledger filter on return", async (name, href, title) => {
    const user = userEvent.setup();
    renderPage("/records?type=expense");
    const [sourceLink] = await screen.findAllByRole("link", { name: new RegExp(name) });
    expect(sourceLink).toHaveAttribute("href", href);
    expect(screen.queryByRole("link", { name: /for Ice/ })).not.toBeInTheDocument();
    expect(sourceRequests).toEqual([]);

    await user.click(sourceLink!);
    expect(await screen.findByRole("heading", { name: title })).toBeVisible();
    const recordsLink = screen.getByRole("link", { name: "Records" });
    expect(recordsLink).toHaveAttribute("href", "/records?type=expense");
    await user.click(recordsLink);
    expect((await screen.findAllByRole("link", { name: new RegExp(name) }))[0]).toHaveAttribute("href", href);
  });

  it("filters individual receipt items and opens the current original page", async () => {
    const user = userEvent.setup();
    renderPage("/records/source/1/expense/1?type=expense");
    const details = within(screen.getByRole("region", { name: "Source details" }));
    const selectedCategory = await details.findByRole("button", { name: /Repairs \(1\)/ });
    expect(selectedCategory).toHaveAttribute("aria-pressed", "true");
    expect(selectedCategory).toHaveTextContent("₱8,000.00");
    expect(details.getByRole("rowheader", { name: "Door gasket" })).toBeVisible();
    expect(details.queryByRole("rowheader", { name: "Measuring tape" })).not.toBeInTheDocument();
    await user.click(details.getByRole("button", { name: /Tools \(1\)/ }));
    expect(details.getByRole("rowheader", { name: "Measuring tape" })).toBeVisible();
    await user.click(details.getByRole("button", { name: "All (2)" }));
    const items = details.getByRole("table", { name: "Receipt items in line order" });
    const summary = within(details.getByRole("region", { name: "Receipt summary" }));
    expect(summary.getByText("Hardware shop")).toBeVisible();
    expect(summary.getByText("Freezer repair")).toBeVisible();
    expect(summary.getByText("Oct 17, 2026")).toBeVisible();
    expect(summary.getByText("₱8,350.00")).toBeVisible();
    expect(within(items).getAllByRole("columnheader").map((column) => column.textContent)).toEqual(["Item", "Qty", "Price", "Category"]);
    const [first, second] = within(items).getAllByRole("rowheader");
    expect(first).toHaveTextContent("Measuring tape");
    expect(first?.closest("tr")).toHaveTextContent("Tools");
    expect(second).toHaveTextContent("Door gasket");
    expect(second?.closest("tr")).toHaveAttribute("aria-current", "true");
    expect(second?.closest("tr")).toHaveTextContent("₱8,000.00");
    expect(second?.closest("tr")).toHaveTextContent("Repairs");
    expect(details.queryByText("Equipment")).not.toBeInTheDocument();
    expect(details.getByRole("img", { name: "Receipt page 1" })).toBeVisible();
    expect(details.getByRole("button", { name: "Zoom in" })).toBeVisible();
    expect(details.getByRole("button", { name: "Rotate right" })).toBeVisible();
    expect(details.getByRole("link", { name: "Open original receipt page 1" })).toHaveAttribute("href", "https://files.example/receipt.jpeg");
    await user.click(details.getByRole("tab", { name: "View page 2 of 2" }));
    expect(details.getByRole("link", { name: "Open original receipt page 2" })).toHaveAttribute("href", "https://files.example/receipt-2.jpeg");
    expect(screen.getByRole("link", { name: "Records" })).toHaveAttribute("href", "/records?type=expense");
    expect(sourceRequests).toEqual([{ businessProfileId: 1, recordType: "expense", recordId: 1, csvReview: "true", csvSort: "date_desc" }]);
  });

  it("shows imported rows by type and says when the CSV is missing", async () => {
    renderPage("/records/source/1/sales/1");
    const details = within(screen.getByRole("region", { name: "Source details" }));
    const table = await details.findByRole("table", { name: "Records imported from this CSV" });
    expect(details.getByRole("heading", { name: "Imported rows" })).toBeVisible();
    expect(within(table).getByRole("columnheader", { name: "Type" })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: "Category" })).toBeInTheDocument();
    expect(await within(table).findByRole("cell", { name: "Inventory" })).toBeVisible();
    const selected = table.querySelector('[aria-current="true"]') as HTMLElement;
    expect(within(selected).getByRole("cell", { name: "—" })).toBeVisible();
    expect(table.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    expect(table.querySelector('[aria-current="true"]')).toHaveTextContent("Selected record");
    expect(within(table).getAllByText("₱50.50")).toHaveLength(2);
    expect(details.getByText("The original file is unavailable.")).toBeVisible();
    expect(sourceRequests).toEqual([{ businessProfileId: 1, recordType: "sales", recordId: 1, csvReview: "true", csvSort: "date_desc" }]);
  });

  it("does not request the source of a business the owner cannot access", async () => {
    renderPage("/records/source/2/sales/1");
    expect(await screen.findByRole("alert")).toHaveTextContent("This record source is unavailable.");
    expect(sourceRequests).toEqual([]);
  });
});
