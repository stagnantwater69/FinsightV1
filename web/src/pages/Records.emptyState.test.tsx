// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ profile: { id: 17 } }) }));
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { Records } from "./Records";
import type { BusinessProfile } from "../lib/types";
import { invalidateServerState } from "../lib/serverStateCache";

/**
 * WHAT THIS FILE GUARDS: a brand-new business gets ONE invitation, not a
 * filter bar over an empty set and three ways to add the same record.
 *
 * "No records at all" and "no records matched" are different pages, not two
 * captions. When the business genuinely has nothing, the search box, Type
 * select and "More filters" toggle are controls over an empty set — and they
 * make the empty state ambiguous, because the owner cannot tell whether a
 * filter is hiding their rows. The secondary add-strip and the header's own
 * add button stand down too, so "add an expense" stops appearing three times
 * in two different colours on the one screen whose job is to get the first
 * record in.
 *
 * The moment there is anything to filter, all of it comes back.
 */

const profile = {
  id: 1,
  name: "Sari-sari",
  availableFunds: 50000,
  expectedMonthlyExpenses: 20000,
} as unknown as BusinessProfile;
let selected = profile;

let getHandlers: Record<string, () => unknown>;
const post = vi.fn();
const gets: { url: string; params: Record<string, unknown> | undefined }[] = [];

function ok<T>(data: T) {
  return () => ({ data });
}

vi.mock("../lib/api", () => ({
  api: {
    get: async (url: string, config?: { params?: Record<string, unknown> }) => {
      gets.push({ url, params: config?.params });
      const handler = getHandlers[url];
      if (!handler) throw new Error(`unmocked GET ${url}`);
      return handler();
    },
    post: (...args: unknown[]) => post(...args),
    patch: async () => ({ data: {} }),
    delete: async () => ({ data: {} }),
  },
}));

vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected }),
}));
vi.mock("../context/ExpenseCategoryContext", () => ({
  useExpenseCategories: () => ({ categories: [] }),
}));
vi.mock("../components/Toast", () => ({ useToast: () => () => {} }));
vi.mock("../components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
// The create/edit popups are their own screens with their own fetches — this
// file is about the page head, so they stay out of the way.
vi.mock("../components/AddExpenseModal", () => ({ AddExpenseModal: () => null }));
vi.mock("../components/AddSalesModal", () => ({ AddSalesModal: () => null }));
vi.mock("../components/DuplicateReviewModal", () => ({ DuplicateReviewModal: () => null }));

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/records"]}>
      <Records />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  selected = profile;
  post.mockReset();
  gets.length = 0;
  getHandlers = {
    "/records/search": ok({ items: [], nextCursor: null }),
    "/records/flagged/count": ok({ expenses: 3, sales: 1, total: 4 }),
  };
});

const oneRecord = {
  type: "expense",
  id: 7,
  date: "2026-09-01T00:00:00.000Z",
  description: "Coffee beans",
  amount: 1200,
  categoryId: null,
  vendor: null,
  source: "MANUAL",
  reviewStatus: "Reviewed",
  duplicateStatus: "None",
};

describe("Records when the business has nothing yet", () => {
  it("shows one invitation and hides the filter bar", async () => {
    renderPage();

    // The invitation, with the mascot rather than the `compact` text-only variant.
    expect(await screen.findByText("No sales or expenses yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add your first expense" })).toBeInTheDocument();

    // No controls over an empty set.
    expect(screen.queryByLabelText("Search")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Type")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /More filters/ })).not.toBeInTheDocument();
    // ...and no empty table underneath it.
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("offers each way in exactly once", async () => {
    renderPage();
    await screen.findByText("No sales or expenses yet");

    // One primary. The header's "+ Add expense" and the secondary add-strip
    // both stand down while the empty state is carrying the same actions.
    expect(screen.queryByRole("button", { name: "+ Add expense" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Add sales" }).nextElementSibling)
      .toBe(screen.getByRole("button", { name: "+ Add funds" }));
    expect(screen.getAllByRole("button", { name: /expense/i })).toHaveLength(1);

    // Receipt and CSV are still reachable — once each, from the empty state.
    expect(screen.getAllByRole("link", { name: /receipt/i })).toHaveLength(1);
    expect(screen.getAllByRole("link", { name: /CSV/i })).toHaveLength(1);
  });

  it("brings the toolbar and the add actions back as soon as there is a record", async () => {
    getHandlers["/records/search"] = ok({ items: [oneRecord], nextCursor: null });
    renderPage();

    expect(await screen.findByRole("table")).toBeInTheDocument();
    expect(screen.getByLabelText("Search")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Add expense" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Add sales" }).nextElementSibling)
      .toBe(screen.getByRole("button", { name: "+ Add funds" }));
    expect(screen.queryByText("No sales or expenses yet")).not.toBeInTheDocument();
  });

  it("keeps Add funds after Add sales in More and closes a draft on business change", async () => {
    const user = userEvent.setup();
    getHandlers["/records/search"] = ok({ items: [oneRecord], nextCursor: null });
    const view = renderPage();
    await screen.findByRole("table");
    await user.click(screen.getByRole("button", { name: "More ways to add records" }));
    const addFunds = screen.getByRole("button", { name: "Add funds" });
    expect(screen.getByRole("button", { name: "Add sales" }).closest("li")?.nextElementSibling)
      .toBe(addFunds.closest("li"));
    await user.click(addFunds);
    const modal = within(screen.getByRole("dialog", { name: "Add funds" }));
    await user.type(modal.getByLabelText(/amount/i), "120");
    selected = { ...profile, id: 2 };
    view.rerender(<MemoryRouter initialEntries={["/records"]}><Records /></MemoryRouter>);
    await screen.findByRole("table");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it("validates a deposit, retries with one request ID and shows the saved funds separately", async () => {
    const user = userEvent.setup();
    const deposit = { id: 32, amount: 54.25, date: "2026-09-05", createdAt: "2026-09-05T01:00:00Z" };
    getHandlers["/records/funds"] = ok({ items: [deposit], totalCount: 1, page: 1, pageSize: 10 });
    let save!: () => void;
    post.mockRejectedValueOnce(new Error("Network unavailable"))
      .mockImplementationOnce(() => new Promise(resolve => { save = () => resolve({ data: deposit }); }));
    renderPage();
    await screen.findByText("No sales or expenses yet");
    await user.click(screen.getByRole("button", { name: "+ Add funds" }));
    const modal = within(screen.getByRole("dialog", { name: "Add funds" }));
    const input = modal.getByLabelText(/amount/i);
    const submit = modal.getByRole("button", { name: "Add funds" });
    expect(modal.queryByLabelText(/category/i)).not.toBeInTheDocument();
    for (const amount of ["0", "-5", "1.234", "10000000000"]) {
      await user.clear(input);
      await user.type(input, amount);
      await user.click(submit);
      expect(input).toHaveAttribute("aria-invalid", "true");
    }
    expect(post).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, "54.25");
    await user.click(submit);
    expect(await modal.findByText(/Network unavailable/)).toBeVisible();
    await user.dblClick(submit);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][0]).toBe("/records/funds");
    expect(post.mock.calls[0][1]).toEqual({ businessProfileId: 1, amount: 54.25, clientRequestId: expect.stringMatching(/^[a-f0-9-]{36}$/i) });
    expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1]);
    await act(async () => save());
    expect(await screen.findByText("+₱54.25")).toBeVisible();
    expect(gets).toContainEqual({ url: "/records/funds", params: { businessProfileId: 1, page: 1, pageSize: 10 } });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the toolbar when a filter is what emptied the list", async () => {
    render(
      <MemoryRouter initialEntries={["/records?keyword=nothing-matches-this"]}>
        <Records />
      </MemoryRouter>,
    );

    // A filter hid the rows, so the owner needs the toolbar to get them back.
    expect(await screen.findByText(/No records match these filters/)).toBeInTheDocument();
    expect(screen.getByLabelText("Search")).toBeInTheDocument();
    expect(screen.queryByText("No sales or expenses yet")).not.toBeInTheDocument();
  });

  it("shows a retryable load failure instead of claiming the ledger is empty", async () => {
    const user = userEvent.setup();
    getHandlers["/records/search"] = () => {
      throw new Error("Network unavailable");
    };
    renderPage();

    expect(await screen.findByText("Records couldn’t load.")).toBeInTheDocument();
    expect(screen.getByText("Network unavailable")).toBeInTheDocument();
    expect(screen.queryByText("No sales or expenses yet")).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    getHandlers["/records/search"] = ok({ items: [], nextCursor: null });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No sales or expenses yet")).toBeInTheDocument();
    expect(screen.queryByText("Records couldn’t load.")).not.toBeInTheDocument();
  });

  it("keeps rows visible and identifies a failed mounted refresh as stale", async () => {
    getHandlers["/records/search"] = ok({ items: [oneRecord], nextCursor: null });
    renderPage();
    expect(await screen.findAllByText("Coffee beans")).not.toHaveLength(0);

    getHandlers["/records/search"] = () => {
      throw new Error("Network unavailable");
    };
    await act(async () => {
      invalidateServerState({ businessProfileId: profile.id, tags: ["financial"] });
      await Promise.resolve();
    });

    expect(await screen.findByText("Records couldn’t refresh.")).toBeInTheDocument();
    expect(screen.getByText(/Showing recently loaded records/)).toBeInTheDocument();
    expect(screen.getAllByText("Coffee beans")).not.toHaveLength(0);
    expect(screen.queryByText("No sales or expenses yet")).not.toBeInTheDocument();
  });
});
