// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ profile: { id: 17 } }) }));
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { Records } from "./Records";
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

vi.mock("../lib/api", () => ({
  api: {
    get: async (url: string, config?: { params?: { recordType: string } }) => {
      if (url === "/records/search") return { data: { items: records, nextCursor: null } };
      if (url === "/records/flagged/count") return { data: { expenses: 2, sales: 0, total: 2 } };
      if (url === "/records/source") {
        sourceRequests.push(config?.params);
        if (config?.params?.recordType === "sales") return {
          data: {
            kind: "csv_import", sourceId: 81, title: "owner.csv", nextCursor: null, files: [],
            selectedRecord: records[3],
            records: [{ ...records[3], type: "expense" }],
          },
        };
        return {
          data: {
            kind: "receipt_scan", sourceId: 40, title: "Hardware shop", nextCursor: null,
            files: [{ label: "Receipt page 1", url: "https://files.example/receipt.jpeg" }],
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
vi.mock("../context/BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ selected: profile }) }));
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

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/records"]}>
      <Records />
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
  it("opens the exact scan with its other records and original receipt", async () => {
    const user = userEvent.setup();
    renderPage();
    const [trigger] = await screen.findAllByRole("button", { name: "View source for Freezer repair" });
    await user.click(trigger!);
    const dialog = within(screen.getByRole("dialog", { name: "Source details" }));
    const selected = (await dialog.findByText("Expense · Selected record")).closest("tr");
    expect(selected).toHaveAttribute("aria-current", "true");
    expect(selected).toHaveTextContent("₱8,000.00");
    expect(dialog.getByText("Equipment")).toBeVisible();
    expect(dialog.getByRole("img", { name: "Receipt page 1" })).toBeVisible();
    expect(dialog.getByRole("link", { name: "Open Receipt page 1" })).toHaveAttribute("href", "https://files.example/receipt.jpeg");
    expect(sourceRequests).toEqual([{ businessProfileId: 1, recordType: "expense", recordId: 1 }]);
    expect(screen.queryByRole("button", { name: "View source for Ice" })).not.toBeInTheDocument();
  });

  it("distinguishes sales from expenses with the same ID and says when the CSV is missing", async () => {
    const user = userEvent.setup();
    renderPage();
    const [trigger] = await screen.findAllByRole("button", { name: "View source for CSV item" });
    await user.click(trigger!);
    const dialog = within(screen.getByRole("dialog", { name: "Source details" }));
    const table = await dialog.findByRole("table", { name: "Records from this source" });
    expect(table.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    expect(table.querySelector('[aria-current="true"]')).toHaveTextContent("Sale · Selected record");
    expect(dialog.getAllByText("₱50.50")).toHaveLength(2);
    expect(dialog.getByText("The original file is unavailable.")).toBeVisible();
    expect(sourceRequests).toEqual([{ businessProfileId: 1, recordType: "sales", recordId: 1 }]);
  });
});
