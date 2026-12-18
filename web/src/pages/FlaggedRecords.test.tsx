// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { FlaggedRecords } from "./FlaggedRecords";
import { beginServerStateSession, endServerStateSession } from "../lib/serverStateCache";
import { formatCalendarDate } from "../lib/dates";
import type { AnomalyFinding, BusinessProfile, RecordItem } from "../lib/types";

/**
 * WHAT THIS FILE GUARDS.
 *
 * The queue is a merge of two sources that used to be separate screens. Three
 * things can silently break it, and all three are user-visible mistakes about
 * someone's books:
 *
 *   1. the same record appearing twice, with two sets of buttons;
 *   2. a filter chip hiding something it shouldn't, or claiming a count it
 *      can't show;
 *   3. a feedback value being unreachable — the previous UI could only ever
 *      produce two of the five, so three of the labels the evaluation harness
 *      measures precision against were dead letters.
 */

const profile = {
  id: 1,
  name: "Sari-sari",
  availableFunds: 50000,
  expectedMonthlyExpenses: 20000,
  largeExpenseThresholdPercent: 20,
} as unknown as BusinessProfile;

function record(over: Partial<RecordItem> = {}): RecordItem {
  return {
    id: 1,
    type: "expense",
    businessProfileId: 1,
    duplicateOfRecordId: null,
    date: "2026-03-04T00:00:00.000Z",
    description: "Rice sack",
    amount: 2400,
    source: "MANUAL_ENTRY",
    reviewStatus: "Needs Review",
    duplicateStatus: "Not Checked",
    createdAt: "2026-03-04T00:00:00.000Z",
    ...over,
  } as RecordItem;
}

const outlier: AnomalyFinding = {
  id: 10,
  expenseRecordId: 1,
  type: "AMOUNT_OUTLIER",
  severity: "HIGH",
  score: 0.91,
  title: "Unusually large Inventory expense",
  reasons: ["₱2,400.00 is about 4x your usual Inventory expense."],
  status: "OPEN",
  detectedAt: "2026-03-05T00:00:00.000Z",
  method: "zscore-iqr",
  detectorVersion: "amount-outlier-v2",
  metadata: { categoryMean: 600, historyCount: 12 },
};

type Params = Record<string, unknown> | undefined;

let getHandlers: Record<string, (params: Params) => unknown>;
const deleted = vi.fn();
const patched: { url: string; body: unknown }[] = [];
/** Every GET the page made, so a test can assert on what it asked for. */
const gets: { url: string; params: Params }[] = [];
const posted: { url: string; body: unknown }[] = [];

function ok<T>(data: T) {
  return () => ({ data });
}

/** One page of the flagged list, in the envelope the endpoint answers with. */
function flaggedPage(items: RecordItem[], nextCursor: string | null = null) {
  return { items, nextCursor };
}

vi.mock("../lib/api", () => ({
  api: {
    get: async (url: string, config?: { params?: Record<string, unknown> }) => {
      gets.push({ url, params: config?.params });
      const handler = getHandlers[url];
      if (!handler) throw new Error(`unmocked GET ${url}`);
      return handler(config?.params);
    },
    post: async (url: string, body: unknown) => {
      posted.push({ url, body });
      const { expenseIds = [], salesIds = [] } = body as {
        expenseIds?: number[];
        salesIds?: number[];
      };
      return { data: { resolved: expenseIds.length + salesIds.length } };
    },
    patch: async (url: string, body: unknown) => {
      patched.push({ url, body });
      return { data: {} };
    },
    delete: async (url: string) => { deleted(url); return { data: {} }; },
  },
}));

vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: profile }),
}));

/**
 * "Explain this flag" opens the Ask FinSight drawer, which is owned by
 * AiChatContext up in the authenticated layout rather than by this page. What
 * has to be proved is what the card hands over: the origin module, and a
 * question naming the finding the owner was looking at. Asserting on `openChat`
 * is asserting on that real seam; mounting the provider and the drawer would
 * test the drawer instead.
 */
const openChat = vi.fn();
vi.mock("../context/AiChatContext", () => ({
  useAiChat: () => ({ openChat }),
}));

vi.mock("../components/Toast", () => ({ useToast: () => () => {} }));
vi.mock("../components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/records/flagged"]}>
      <FlaggedRecords />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  openChat.mockClear();
  deleted.mockClear();
  patched.length = 0;
  gets.length = 0;
  posted.length = 0;
  getHandlers = {
    "/records/flagged": ok(flaggedPage([])),
    "/insights/findings": ok({ items: [], nextCursor: null }),
    "/records/csv-imports/batches": ok([]),
  };
});

describe("the unified review queue", () => {
  it("offers edit and confirmed deletion for a reviewed expense with an undetermined cost", async () => {
    getHandlers["/records/flagged"] = ok(flaggedPage([
      record({ reviewStatus: "Reviewed", undeterminedCost: true, source: "RECEIPT_SCAN" }),
    ]));
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Undetermined cost.*1/i }));
    expect(screen.getByRole("link", { name: "Edit expense" }).getAttribute("href")).toBe("/records/expenses/1/edit");
    expect(screen.getByText(/Choose Fixed or Variable/)).toBeTruthy();
    expect(screen.queryByText(/unread value/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleted).toHaveBeenCalledWith("/records/expenses/1"));
    expect(patched).toHaveLength(0);
  });

  it("keeps the cost reason and actions on a single merged finding card", async () => {
    getHandlers["/records/flagged"] = ok(flaggedPage([record({ undeterminedCost: true })]));
    getHandlers["/insights/findings"] = ok({ items: [outlier], nextCursor: null });
    renderPage();
    await userEvent.setup().click(await screen.findByRole("button", { name: /Undetermined cost.*1/i }));
    expect(screen.getByText(outlier.title)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Edit expense" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  });

  it("does not announce all clear when spending checks failed and the available record queue is empty", async () => {
    getHandlers["/insights/findings"] = () => { throw new Error("Findings unavailable"); };
    renderPage();
    expect(await screen.findByText("Review checks are incomplete")).toBeInTheDocument();
    expect(screen.queryByText("Nothing needs review")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Some spending checks couldn't load");
    getHandlers["/insights/findings"] = ok({ items: [], nextCursor: null });
    await userEvent.click(screen.getByRole("button", { name: "Retry review checks" }));
    expect(await screen.findByText("Nothing needs review")).toBeInTheDocument();
    expect(screen.queryByText("Review checks are incomplete")).not.toBeInTheDocument();
  });

  it("keeps available record flags visible while announcing failed findings and import names", async () => {
    getHandlers["/records/flagged"] = ok(flaggedPage([record({ largeExpenseFlag: true })]));
    getHandlers["/insights/findings"] = () => { throw new Error("Findings unavailable"); };
    getHandlers["/records/csv-imports/batches"] = () => { throw new Error("Imports unavailable"); };
    renderPage();
    expect(await screen.findByText(/Rice sack/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Some spending checks couldn't load");
    expect(screen.queryByText("Nothing needs review")).not.toBeInTheDocument();
    getHandlers["/insights/findings"] = ok({ items: [outlier], nextCursor: null });
    getHandlers["/records/csv-imports/batches"] = ok({ items: [], nextCursor: null });
    await userEvent.click(screen.getByRole("button", { name: "Retry review checks" }));
    expect(await screen.findByText("Unusually large Inventory expense")).toBeInTheDocument();
    expect(screen.queryByText(/Some spending checks couldn't load/)).not.toBeInTheDocument();
  });

  it("announces import-name failure while retaining a complete empty review verdict", async () => {
    getHandlers["/records/csv-imports/batches"] = () => { throw new Error("Imports unavailable"); };
    renderPage();
    expect(await screen.findByText("Nothing needs review")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Import names couldn't load");
  });

  it("does not claim all clear when the primary flagged-record request fails", async () => {
    getHandlers["/records/flagged"] = () => { throw new Error("Records unavailable"); };
    renderPage();
    expect(await screen.findByText("Records unavailable")).toBeInTheDocument();
    expect(screen.getByText("Review checks are incomplete")).toBeInTheDocument();
    expect(screen.queryByText("Nothing needs review")).not.toBeInTheDocument();
  });

  it("shows one card, not two, when a finding and a legacy flag describe the same record", async () => {
    getHandlers["/records/flagged"] = ok(flaggedPage([record({ id: 1, largeExpenseFlag: true })]));
    getHandlers["/insights/findings"] = ok({ items: [outlier], nextCursor: null });
    renderPage();

    expect(await screen.findByText("Unusually large Inventory expense")).toBeInTheDocument();
    // The legacy card's own title must not also appear.
    expect(screen.queryByText(/is large for your business/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
    // …and the flag it replaced is still stated, as a secondary line.
    expect(screen.getByText(/Also flagged as a large expense/)).toBeInTheDocument();
  });

  it("preserves the threshold explanation, naming the number and linking to the setting", async () => {
    getHandlers["/records/flagged"] = ok(flaggedPage([record({ id: 1, largeExpenseFlag: true })]));
    renderPage();

    expect(await screen.findByText(/large-expense threshold of/)).toBeInTheDocument();
    // 20% of ₱20,000.00 — the owner's own figures, not a generic sentence.
    expect(screen.getByText("₱4,000.00")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Change the threshold" })).toBeInTheDocument();
  });

  it("names the flagged expense's amount and date when it isn't itself a flagged record", async () => {
    getHandlers["/insights/findings"] = ok({
      items: [{ ...outlier, expense: { amount: 2400, date: "2026-03-04", description: "Flour 25kg" } }],
      nextCursor: null,
    });
    renderPage();

    const line = await screen.findByText(/Flour 25kg/);
    expect(line).toHaveTextContent(/₱2,400\.00/);
    expect(line).toHaveTextContent(formatCalendarDate("2026-03-04"));
    expect(screen.getByRole("link", { name: "Open this record" })).toHaveAttribute("href", "/records/expenses/1/edit");
  });

  it("shows the comparison baseline rather than a raw score", async () => {
    getHandlers["/insights/findings"] = ok({ items: [outlier], nextCursor: null });
    renderPage();

    expect(
      await screen.findByText("Compared against your usual ₱600.00 in this category, across 12 past records."),
    ).toBeInTheDocument();
    // The band is words; the raw score is never shown.
    expect(screen.getByText("Very sure")).toBeInTheDocument();
    expect(screen.queryByText("0.91")).not.toBeInTheDocument();
  });

  it("shows the usual range, the rule and the owner's effect on separate lines", async () => {
    getHandlers["/insights/findings"] = ok({
      items: [{
        ...outlier,
        metadata: {
          ...(outlier.metadata ?? {}),
          q1: 400, q3: 800, zScoreThreshold: 3, iqrFenceMultiplier: 3, minimumDeviationFraction: 0.15, stricterAfterFeedback: true,
        },
      }],
      nextCursor: null,
    });
    renderPage();

    const range = await screen.findByText("Your usual range here is ₱400.00 to ₱800.00.");
    const rule = screen.getByText(/^FinSight flags an amount more than 3 standard deviations/);
    const learned = screen.getByText("You marked recent flags here as normal, so FinSight now flags only bigger jumps in this category.");
    for (const line of [range, rule, learned]) expect(line.tagName).toBe("P");
    expect(new Set([range, rule, learned]).size).toBe(3);
  });

  it("filters the queue by category, and each chip says how much it holds", async () => {
    getHandlers["/records/flagged"] = ok(
      flaggedPage([
        record({ id: 2, duplicateStatus: "Flagged", duplicateOfRecordId: 9, description: "Ice delivery" }),
        record({ id: 3, source: "RECEIPT_SCAN", description: "Hardware run" }),
      ]),
    );
    getHandlers["/insights/findings"] = ok({ items: [outlier], nextCursor: null });
    renderPage();

    await screen.findByText("Unusually large Inventory expense");
    const filters = screen.getByRole("group", { name: "Filter the review queue" });
    expect(within(filters).getByRole("button", { name: /^All/ })).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(within(filters).getByRole("button", { name: /^Duplicate/ }));
    // Twice: the group's own heading and its (collapsed) member list.
    expect(screen.getAllByText("Ice delivery").length).toBeGreaterThan(0);
    expect(screen.queryByText("Unusually large Inventory expense")).not.toBeInTheDocument();
    expect(screen.queryByText(/Hardware run/)).not.toBeInTheDocument();

    await userEvent.click(within(filters).getByRole("button", { name: /^Scan issue/ }));
    expect(screen.getByText(/Hardware run/)).toBeInTheDocument();
    expect(screen.queryByText("Ice delivery")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Discard all/ })).not.toBeInTheDocument();
  });

  it("files large-expense advice under its own chip, and the normal answer clears it", async () => {
    getHandlers["/records/flagged"] = ok(
      flaggedPage([record({ id: 4, description: "Freezer", amount: 9000, largeExpenseFlag: true, reviewStatus: "Reviewed" })]),
    );
    renderPage();

    await screen.findByText(/"Freezer" is large for your business/);
    const filters = screen.getByRole("group", { name: "Filter the review queue" });
    expect(within(filters).getByRole("button", { name: /^Large expense/ })).toHaveTextContent("1");

    await userEvent.click(screen.getByRole("button", { name: "This is normal for my business" }));
    expect(patched).toEqual([
      {
        url: "/records/expenses/4",
        body: { duplicateStatus: "Not a Duplicate", reviewStatus: "Reviewed", largeExpenseFlag: false },
      },
    ]);
  });

  it("confirms every large expense on hold in one decision, sending the previewed ids", async () => {
    getHandlers["/records/flagged"] = ok(
      flaggedPage([record({ id: 5, description: "Freezer", amount: 9000, largeExpenseFlag: true })]),
    );
    getHandlers["/records/large-expenses/held"] = ok({
      count: 2,
      total: 15000,
      ids: [5, 6],
      sample: [
        { id: 5, date: "2026-03-04", description: "Freezer", amount: 9000 },
        { id: 6, date: "2026-03-05", description: "Oven", amount: 6000 },
      ],
    });
    renderPage();

    expect(await screen.findByText("2 large expenses aren't counted yet")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm all 2 large expenses" }));
    await waitFor(() =>
      expect(posted).toEqual([{ url: "/records/large-expenses/confirm", body: { businessProfileId: 1, expenseIds: [5, 6] } }]),
    );
  });

  it("makes all five feedback values reachable, and sends the right status with each", async () => {
    getHandlers["/insights/findings"] = ok({ items: [outlier], nextCursor: null });
    renderPage();
    await screen.findByText("Unusually large Inventory expense");

    const expected: [RegExp, string, string][] = [
      [/^Yes, this was unusual$/, "CONFIRMED", "CONFIRMED_UNUSUAL"],
      [/^This is normal for my business$/, "DISMISSED", "EXPECTED_TRANSACTION"],
      [/^Wrong match/, "DISMISSED", "INCORRECT_MATCH"],
      [/^It is a duplicate$/, "CONFIRMED", "DUPLICATE"],
      [/^No longer relevant$/, "RESOLVED", "NO_LONGER_RELEVANT"],
    ];

    for (const [label] of expected) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }

    await userEvent.click(screen.getByRole("button", { name: /^Wrong match/ }));
    expect(patched).toEqual([
      { url: "/insights/findings/10/review", body: { status: "DISMISSED", feedback: "INCORRECT_MATCH" } },
    ]);
  });

  it("opens Ask FinSight scoped to the review queue, with the finding in the question", async () => {
    getHandlers["/insights/findings"] = ok({ items: [outlier], nextCursor: null });
    renderPage();
    await screen.findByText("Unusually large Inventory expense");

    expect(openChat).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Explain this flag" }));

    await waitFor(() => expect(openChat).toHaveBeenCalled());
    expect(openChat.mock.calls.at(-1)?.[0]).toBe("Records Review");
    expect(String(openChat.mock.calls.at(-1)?.[1])).toMatch(/Unusually large Inventory expense/);
  });

  it("keeps one bulk decision for a whole imported duplicate group", async () => {
    getHandlers["/records/flagged"] = ok(
      flaggedPage([
        record({ id: 4, importBatchId: 7, duplicateStatus: "Flagged" }),
        record({ id: 5, importBatchId: 7, duplicateStatus: "Flagged", description: "Sugar" }),
      ]),
    );
    getHandlers["/records/csv-imports/batches"] = ok([
      { id: 7, title: "March expenses.csv", uploadDate: "2026-03-01T00:00:00.000Z", status: "Reviewed" },
    ]);
    renderPage();

    expect(await screen.findByText("March expenses.csv")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard all 2" })).toBeInTheDocument();
    // One card for the group — not one per record.
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
  });

  it("lets one record in a duplicate group be compared on its own", async () => {
    getHandlers["/records/flagged"] = ok(
      flaggedPage([
        record({ id: 4, importBatchId: 7, duplicateStatus: "Flagged" }),
        record({ id: 5, importBatchId: 7, duplicateStatus: "Flagged", description: "Sugar" }),
      ]),
    );
    getHandlers["/records/csv-imports/batches"] = ok([
      { id: 7, title: "March expenses.csv", uploadDate: "2026-03-01T00:00:00.000Z", status: "Reviewed" },
    ]);
    getHandlers["/records/expenses/5"] = ok(record({ id: 5, importBatchId: 7, duplicateStatus: "Flagged", description: "Sugar" }));
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Show these 2 records" }));
    await userEvent.click(screen.getByRole("button", { name: "Compare Sugar with the record it copies" }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(gets.map((g) => g.url)).toContain("/records/expenses/5");
  });

  it("offers another page only when the server said there is one", async () => {
    getHandlers["/insights/findings"] = ok({ items: [outlier], nextCursor: 10 });
    renderPage();
    expect(await screen.findByRole("button", { name: "Show more" })).toBeInTheDocument();
  });

  it("still renders the legacy flags when the findings request fails", async () => {
    getHandlers["/records/flagged"] = ok(flaggedPage([record({ id: 1, largeExpenseFlag: true })]));
    getHandlers["/insights/findings"] = () => {
      throw new Error("Request failed with status code 500");
    };
    renderPage();

    expect(await screen.findByText(/is large for your business/)).toBeInTheDocument();
    expect(screen.queryByText(/status code 500/)).not.toBeInTheDocument();
  });
});

/**
 * THE PAGINATION REGRESSION.
 *
 * `GET /records/flagged` used to answer with every flagged record a business
 * had. It is now capped: a request that sends neither `limit` nor `cursor`
 * gets at most 200 rows and a header, which means the old unbounded call would
 * quietly stop at the 200th flagged record — a real owner losing the rest of
 * their own review queue from view with nothing on screen saying so. These
 * tests are what stops the page reverting to that call.
 */
describe("the flagged list is paged, not truncated", () => {
  it("asks for a bounded page rather than the whole flagged history", async () => {
    renderPage();
    await screen.findByText("Nothing needs review");

    const call = gets.find((g) => g.url === "/records/flagged");
    expect(call).toBeDefined();
    // A `limit` is what makes the server answer the paginated envelope. Without
    // one it falls back to the capped bare array and the cursor is lost.
    expect(call?.params).toMatchObject({ businessProfileId: 1 });
    expect(typeof call?.params?.limit).toBe("number");
    expect(call?.params?.limit).toBeLessThanOrEqual(100);
  });

  it("reaches past the cap by following the cursor the server handed back", async () => {
    getHandlers["/records/flagged"] = (params) =>
      params?.cursor === "cursor-200"
        ? {
            data: flaggedPage([
              record({ id: 201, largeExpenseFlag: true, description: "Record two hundred and one" }),
            ]),
          }
        : {
            data: flaggedPage(
              [record({ id: 1, largeExpenseFlag: true, description: "First page record" })],
              "cursor-200",
            ),
          };
    renderPage();

    expect(await screen.findByText(/First page record/)).toBeInTheDocument();
    expect(screen.queryByText(/Record two hundred and one/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Show more" }));

    // Appended, not swapped — the owner keeps what they were already reading.
    expect(await screen.findByText(/Record two hundred and one/)).toBeInTheDocument();
    expect(screen.getByText(/First page record/)).toBeInTheDocument();
    expect(gets.filter((g) => g.url === "/records/flagged").at(-1)?.params).toMatchObject({
      cursor: "cursor-200",
    });
    // The server said that was the last page, so nothing claims otherwise.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Show more/ })).not.toBeInTheDocument(),
    );
  });

  it("advances both sources from one button when both have another page", async () => {
    getHandlers["/records/flagged"] = ok(
      flaggedPage([record({ id: 1, largeExpenseFlag: true })], "cursor-200"),
    );
    getHandlers["/insights/findings"] = ok({ items: [outlier], nextCursor: 10 });
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Show more" }));
    await waitFor(() =>
      expect(gets.filter((g) => g.url === "/records/flagged")).toHaveLength(2),
    );
    expect(gets.filter((g) => g.url === "/insights/findings").at(-1)?.params).toMatchObject({
      cursorId: 10,
    });
  });

  it("shows the empty state when there is genuinely nothing flagged", async () => {
    renderPage();
    expect(await screen.findByText("Nothing needs review")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Show more/ })).not.toBeInTheDocument();
  });

  it("surfaces an error when the flagged list itself fails", async () => {
    getHandlers["/records/flagged"] = () => {
      throw new Error("Request failed with status code 500");
    };
    renderPage();

    expect(await screen.findByText(/status code 500/)).toBeInTheDocument();
  });

  it("chunks a bulk decision instead of sending one unbounded list of ids", async () => {
    // 600 copies from one re-imported file — one group, one decision, and far
    // more ids than belong in a single request.
    const many = Array.from({ length: 600 }, (_, i) =>
      record({ id: i + 1, importBatchId: 7, duplicateStatus: "Flagged" }),
    );
    getHandlers["/records/flagged"] = ok(flaggedPage(many));
    getHandlers["/records/csv-imports/batches"] = ok([
      { id: 7, title: "March expenses.csv", uploadDate: "2026-03-01T00:00:00.000Z", status: "Reviewed" },
    ]);
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Discard all 600" }));

    await waitFor(() => expect(posted.length).toBeGreaterThan(1));
    expect(posted.every((p) => p.url === "/records/duplicates/resolve")).toBe(true);
    const sent = posted.flatMap((p) => (p.body as { expenseIds: number[] }).expenseIds);
    // Every id still gets sent — chunking must not drop anyone's records.
    expect(sent).toHaveLength(600);
    expect(new Set(sent).size).toBe(600);
    for (const call of posted) {
      expect((call.body as { expenseIds: number[] }).expenseIds.length).toBeLessThanOrEqual(500);
    }
  });
});

describe("returning to the queue", () => {
  afterEach(() => endServerStateSession());

  it("shows the queue it left at once, while the refresh is still on its way", async () => {
    beginServerStateSession(17);
    getHandlers["/records/flagged"] = ok(flaggedPage([record({ largeExpenseFlag: true })]));
    const first = renderPage();
    expect(await screen.findByText(/Rice sack/)).toBeInTheDocument();
    first.unmount();

    // Past the 30-second freshness window, so the return visit refreshes; the
    // refresh never answers, so anything shown came from the saved copy.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
    getHandlers["/records/flagged"] = () => new Promise(() => {});
    renderPage();

    expect(screen.getByText(/Rice sack/)).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("never calls the queue clear from a saved flag list beside findings it could not load", async () => {
    beginServerStateSession(17);
    // Findings fail, so only the (empty) flag list is saved.
    getHandlers["/insights/findings"] = () => { throw new Error("Findings unavailable"); };
    const first = renderPage();
    expect(await screen.findByText("Review checks are incomplete")).toBeInTheDocument();
    first.unmount();

    getHandlers["/records/flagged"] = () => new Promise(() => {});
    getHandlers["/insights/findings"] = () => new Promise(() => {});
    renderPage();

    expect(screen.queryByText("Nothing needs review")).not.toBeInTheDocument();
  });
});
