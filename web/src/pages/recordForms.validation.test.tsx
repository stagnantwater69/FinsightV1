// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AddExpense } from "./AddExpense";
import { AddSalesRecord } from "./AddSalesRecord";
import { EditExpense } from "./EditExpense";
import { EditSalesRecord } from "./EditSalesRecord";

/**
 * The routed add/edit record pages validate in code, not with the browser's
 * tooltip: the form is noValidate, each error sits under its field and is
 * linked to it (aria-invalid + aria-describedby), and Save moves focus to the
 * first invalid field in the shared Amount, Description, Category, Date order,
 * which is also the order the fields appear in (as on mobile).
 */

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), save: vi.fn() }));
vi.mock("../lib/api", () => ({ api: { get: mocks.get, post: mocks.post, patch: mocks.patch } }));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ profile: { id: 17 } }) }));
vi.mock("../lib/useManualRecordCreate", () => ({ useManualRecordCreate: () => ({
  loading: false, busy: false, frozen: false, corrupt: false, pending: null, deferredDraft: null, error: null, ownerId: 17, save: mocks.save,
}) }));
vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: { id: 1, name: "Store", timezone: "Asia/Manila" }, refresh: async () => {} }),
}));
vi.mock("../context/ExpenseCategoryContext", () => ({ useExpenseCategories: () => ({
  categories: [{ id: 2, name: "Supplies" }], loading: false, recentCategoryIds: [], rememberCategory: vi.fn(),
}) }));
vi.mock("../components/Toast", () => ({ useToast: () => vi.fn() }));

const RECORD = {
  id: 7, date: "2026-03-04T00:00:00.000Z", description: "Rice sack", vendor: "Puregold", amount: 1250, categoryId: 2,
  origin: null, duplicateStatus: null, reviewStatus: null,
};

beforeEach(() => {
  mocks.get.mockReset().mockImplementation(async (url: string) => {
    // The expense has lost its category, so Category is one of the invalid fields on every expense page.
    if (url === "/records/expenses/7") return { data: { ...RECORD, categoryId: null } };
    if (url === "/records/sales/7") return { data: RECORD };
    throw new Error(`unmocked GET ${url}`);
  });
  mocks.post.mockReset();
  mocks.patch.mockReset();
  mocks.save.mockReset();
});

type Page = { name: string; kind: "expense" | "sales"; edit: boolean; ui: ReactElement };
const PAGES: Page[] = [
  { name: "AddExpense", kind: "expense", edit: false, ui: <AddExpense /> },
  { name: "EditExpense", kind: "expense", edit: true, ui: <EditExpense /> },
  { name: "AddSalesRecord", kind: "sales", edit: false, ui: <AddSalesRecord /> },
  { name: "EditSalesRecord", kind: "sales", edit: true, ui: <EditSalesRecord /> },
];

async function renderPage(page: Page) {
  render(
    <MemoryRouter initialEntries={["/form/7"]}>
      <Routes>
        <Route path="/form/:id" element={page.ui} />
      </Routes>
    </MemoryRouter>,
  );
  // Wait for the edit pages' record to arrive; the add pages render at once.
  await screen.findByLabelText(/^Amount/);
  if (page.edit) await screen.findByDisplayValue(RECORD.description);
}

const control = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

function expectLinkedError(label: RegExp, message: string) {
  const input = control(label);
  expect(input, `${label}`).toHaveAttribute("aria-invalid", "true");
  const ids = (input.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  const described = ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
  expect(described, `${label} is described by its error`).toContain(message);
}

function submit() {
  fireEvent.submit(control(/^Amount/).closest("form")!);
}

describe.each(PAGES)("$name", (page) => {
  const expense = page.kind === "expense";
  const order = expense ? [/^Amount/, /^Description/, /^Vendor/, /^Category/, /^Date/] : [/^Amount/, /^Description/, /^Date/];

  it("lays the fields out in the shared order and leaves validation to the page", async () => {
    await renderPage(page);
    expect(control(/^Amount/).closest("form")).toHaveAttribute("novalidate");
    const nodes = order.map(control);
    for (let i = 1; i < nodes.length; i++) {
      expect(
        nodes[i - 1].compareDocumentPosition(nodes[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${order[i - 1]} comes before ${order[i]}`,
      ).toBeTruthy();
    }
  });

  it("shows linked inline errors and focuses the first invalid field, in order", async () => {
    const user = userEvent.setup();
    await renderPage(page);
    await user.clear(control(/^Amount/));
    await user.clear(control(/^Description/));
    fireEvent.change(control(/^Date/), { target: { value: "" } });

    submit();
    expect(control(/^Amount/)).toHaveFocus();
    expectLinkedError(/^Amount/, "Enter the amount.");
    expectLinkedError(/^Description/, expense ? "Describe what this expense was for." : "Describe this sale.");
    expectLinkedError(/^Date/, `Enter the date of this ${expense ? "expense" : "sale"}.`);
    if (expense) expectLinkedError(/^Category/, "Choose a category for this expense.");

    await user.type(control(/^Amount/), "1.000");
    submit();
    expect(control(/^Amount/)).toHaveFocus();
    expectLinkedError(/^Amount/, "Use up to 2 decimal places, like 1250.50.");

    await user.clear(control(/^Amount/));
    await user.type(control(/^Amount/), "120");
    submit();
    expect(control(/^Description/)).toHaveFocus();

    await user.type(control(/^Description/), "Stock");
    submit();
    if (expense) {
      expect(control(/^Category/)).toHaveFocus();
      await user.selectOptions(control(/^Category/), "2");
      submit();
    }
    expect(control(/^Date/)).toHaveFocus();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.patch).not.toHaveBeenCalled();
  });
});
