// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { RecoveryInsightPage } from "./RecoveryInsightPage";
import { routeDataRequests } from "../lib/routeDataRequests";
import { cachedApiGet } from "../lib/serverStateApi";
import { beginServerStateSession, endServerStateSession } from "../lib/serverStateCache";
import type {
  BusinessProfile,
  RecoveryCheckpoint,
  RecoveryInsight,
} from "../lib/types";

const profile = { id: 1, name: "Sari-sari" } as unknown as BusinessProfile;

const recovery: RecoveryInsight = {
  expectedMonthlyExpenses: 20000,
  operatingDays: 26,
  dailyNeededTarget: 769.23,
  salesThisMonth: 10000,
  remainingTarget: 10000,
  daysInMonth: 31,
  calendarDaysLeftInMonth: 10,
  remainingOperatingDays: 8,
  remainingOperatingDaysIsApproximated: false,
  adjustedDailyTarget: 1250,
  todaysTarget: 769.23,
  todaysSales: 500,
  todaysGap: -269.23,
  todaysStatus: "below",
  monthCoveragePercent: 50,
  onTrack: false,
  monthStart: "2026-01-01T00:00:00.000Z",
  today: "2026-01-20T00:00:00.000Z",
  coverageDays: 20,
  dailyCoverage: [],
};

// Lets individual tests swap in a different recovery payload (e.g. a
// different `status`) without redefining the whole mock module.
let currentRecovery: RecoveryInsight = recovery;
let recoveryGets = 0;

// The add-sales form has its own tests; here it only has to open.
vi.mock("../components/AddSalesModal", () => ({
  AddSalesModal: () => <div role="dialog" aria-label="Add sales" />,
}));

vi.mock("../lib/api", () => ({
  api: {
    get: async (url: string) => {
      if (url === "/insights/recovery") {
        recoveryGets += 1;
        return { data: currentRecovery };
      }
      throw new Error(`unmocked GET ${url}`);
    },
  },
}));

vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: profile }),
}));

vi.mock("../context/AiChatContext", () => ({
  useAiChat: () => ({ openChat: vi.fn() }),
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <RecoveryInsightPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  currentRecovery = recovery;
});

describe("Recovery Target — terminology and freshness (plan §6/§8.1)", () => {
  it("shows the as-of date and timezone when the server sends them", async () => {
    currentRecovery = {
      ...recovery,
      asOfDate: "2026-01-20",
      timezone: "Asia/Manila",
    };
    renderPage();
    expect(
      await screen.findByText(/As of Jan 20, 2026, Asia\/Manila time/),
    ).toBeInTheDocument();
  });

  it("shows when the monthly basis comes from a complete previous month", async () => {
    currentRecovery = {
      ...recovery,
      contractVersion: 2,
      monthlyExpenseBasis: {
        amount: 20000,
        source: "previous_complete_month",
        sourceMonth: "2025-12",
        ownerEstimate: 18000,
        eligibleRecordCount: 7,
        recordsCompleteThroughMonth: "2025-12",
        recordsCompleteThroughConfirmedAt: "2026-01-02T00:00:00.000Z",
      },
    };

    renderPage();

    expect(
      await screen.findAllByText(
        /From 7 confirmed expense records in December 2025/,
      ),
    ).not.toHaveLength(0);
  });

  it('falls back to the plain "Today" label when asOfDate/timezone are missing', async () => {
    renderPage();
    // "Today" also appears as the Recovery Meter's own section header, so
    // this asserts the fallback text renders at all rather than picking one
    // specific occurrence out of two.
    expect((await screen.findAllByText("Today")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^As of /)).not.toBeInTheDocument();
  });

  it("renders the distinct informational treatment for no_current_month_data", async () => {
    currentRecovery = { ...recovery, status: "no_current_month_data" };
    renderPage();
    expect(
      await screen.findByText("No sales recorded yet this month"),
    ).toBeInTheDocument();
  });

  it("does not render a standalone empty card when the month has no records", async () => {
    currentRecovery = {
      ...recovery,
      status: "no_current_month_data",
      monthHasNoRecords: true,
      latestSaleDate: "2026-09-09",
    };
    renderPage();

    expect(
      await screen.findByText("No sales recorded yet this month"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", {
        name: "Nothing to measure yet this month",
      }),
    ).not.toBeInTheDocument();
  });

  it("renders the covered treatment with its own copy", async () => {
    currentRecovery = { ...recovery, status: "covered" };
    renderPage();
    expect(
      await screen.findByText("Sales coverage target reached"),
    ).toBeInTheDocument();
  });

  it("renders the ahead treatment with its own copy", async () => {
    currentRecovery = { ...recovery, status: "ahead" };
    renderPage();
    expect(await screen.findByText("Ahead")).toBeInTheDocument();
  });

  it("provides direct navigation through the long recovery workflow", async () => {
    renderPage();
    await screen.findByText("Month-to-date pace");

    expect(
      screen.getByRole("navigation", { name: "Recovery target sections" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute(
      "href",
      "#recovery-overview",
    );
    expect(screen.getByRole("link", { name: "Daily plan" })).toHaveAttribute(
      "href",
      "#remaining-recovery-target",
    );
    expect(screen.queryByRole("link", { name: "Scenario" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Daily history" })).toHaveAttribute(
      "href",
      "#daily-coverage",
    );
  });

  it("keeps an over-covered month within the progress bar's accessible range", async () => {
    currentRecovery = {
      ...recovery,
      monthCoveragePercent: 160,
      salesThisMonth: 32000,
      remainingTarget: 0,
      status: "covered",
    };
    renderPage();

    const progress = await screen.findByRole("progressbar", {
      name: "Monthly expenses paid by sales so far",
    });
    expect(progress).toHaveAttribute("aria-valuenow", "100");
  });
});

describe("Recovery Target — state-specific primary action (plan §10.1/§10.2)", () => {
  it('shows "Complete setup" linking to the business profile edit page for needs_setup', async () => {
    currentRecovery = { ...recovery, status: "needs_setup" };
    renderPage();
    const link = await screen.findByRole("link", { name: "Complete setup" });
    expect(link).toHaveAttribute(
      "href",
      `/business-profiles/${profile.id}/edit`,
    );
  });

  it('shows "Record or import sales" linking to /records for no_current_month_data', async () => {
    currentRecovery = { ...recovery, status: "no_current_month_data" };
    renderPage();
    const link = await screen.findByRole("link", {
      name: "Record or import sales",
    });
    expect(link).toHaveAttribute("href", "/records");
  });

  it('shows "Review sales" linking to /records for data_incomplete', async () => {
    currentRecovery = { ...recovery, status: "data_incomplete" };
    renderPage();
    const link = await screen.findByRole("link", { name: "Review sales" });
    expect(link).toHaveAttribute("href", "/records");
  });

  it('shows "View today\'s plan" anchored to the remaining-target panel for behind', async () => {
    currentRecovery = { ...recovery, status: "behind" };
    renderPage();
    const link = await screen.findByRole("link", { name: "View today's plan" });
    expect(link).toHaveAttribute("href", "#remaining-recovery-target");
  });

  it('moves keyboard focus to the remaining-target section when "View today\'s plan" is activated (WCAG 2.4.3)', async () => {
    currentRecovery = { ...recovery, status: "behind" };
    renderPage();
    const link = await screen.findByRole("link", { name: "View today's plan" });
    const target = document.getElementById("remaining-recovery-target");
    expect(target).not.toBeNull();
    expect(document.activeElement).not.toBe(target);
    // jsdom doesn't implement scrollIntoView; stub it so the click handler
    // (which calls it before .focus()) doesn't throw.
    target!.scrollIntoView = vi.fn();
    fireEvent.click(link);
    expect(document.activeElement).toBe(target);
  });

  it('shows "Record today\'s sales" opening the add-sales popup for on_pace', async () => {
    currentRecovery = { ...recovery, status: "on_pace" };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Record today's sales" }));
    expect(screen.getByRole("dialog", { name: "Add sales" })).toBeInTheDocument();
  });

  it('shows "Maintain current pace" as plain text, not a link, for ahead', async () => {
    currentRecovery = { ...recovery, status: "ahead" };
    renderPage();
    expect(
      await screen.findByText("Maintain current pace"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Maintain current pace" }),
    ).not.toBeInTheDocument();
  });

  it('shows "Review month summary" anchored to the daily-coverage table for covered', async () => {
    currentRecovery = { ...recovery, status: "covered" };
    renderPage();
    const link = await screen.findByRole("link", {
      name: "Review month summary",
    });
    expect(link).toHaveAttribute("href", "#daily-coverage");
  });

  it(`moves keyboard focus to the "Each day's sales" heading when "Review month summary" is activated (WCAG 2.4.3)`, async () => {
    currentRecovery = { ...recovery, status: "covered" };
    renderPage();
    const link = await screen.findByRole("link", {
      name: "Review month summary",
    });
    const heading = await screen.findByRole("heading", {
      name: "Each day's sales",
    });
    expect(heading.id).toBe("daily-coverage");
    expect(document.activeElement).not.toBe(heading);
    heading.scrollIntoView = vi.fn();
    fireEvent.click(link);
    expect(document.activeElement).toBe(heading);
  });

  it("renders no primary action when status is absent (older/cached response)", async () => {
    renderPage();
    await screen.findByText("Month-to-date pace");
    expect(
      screen.queryByRole("link", { name: "Complete setup" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Record or import sales" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Maintain current pace")).not.toBeInTheDocument();
  });
});

describe('Recovery Target — "Why your target changed" (plan §10.3)', () => {
  it("shows the increased wording, reason, and sales-added line when present", async () => {
    currentRecovery = {
      ...recovery,
      changeSincePreviousDay: {
        adjustedDailyTargetDelta: 600,
        salesAdded: 500,
        remainingOpenDaysDelta: -1,
        primaryReason: "sales_added",
      },
    };
    renderPage();
    expect(
      await screen.findByText(/Your adjusted daily target increased by/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Recorded sales are helping close the gap\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/You recorded/)).toBeInTheDocument();
    expect(
      screen.getByText("Composed from your records, not AI-written."),
    ).toBeInTheDocument();
  });

  it("shows the decreased wording for a negative delta", async () => {
    currentRecovery = {
      ...recovery,
      changeSincePreviousDay: {
        adjustedDailyTargetDelta: -300,
        salesAdded: 0,
        remainingOpenDaysDelta: -1,
        primaryReason: "open_day_elapsed",
      },
    };
    renderPage();
    expect(
      await screen.findByText(/Your adjusted daily target decreased by/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /A day has passed, and the remaining amount is now spread across fewer days\./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/You recorded/)).not.toBeInTheDocument();
  });

  it("shows decimals for a sub-peso delta and sales-added figure, never rounding to PHP 0", async () => {
    currentRecovery = {
      ...recovery,
      changeSincePreviousDay: {
        adjustedDailyTargetDelta: 0.01,
        salesAdded: 500.5,
        remainingOpenDaysDelta: 0,
        primaryReason: "sales_added",
      },
    };
    renderPage();
    expect(
      await screen.findByText(/Your adjusted daily target increased by/),
    ).toBeInTheDocument();
    // The delta is a fraction of a peso — must render with centavos, not
    // round down to the confusing/empty-feeling "PHP 0".
    expect(screen.getByText("PHP 0.01")).toBeInTheDocument();
    expect(screen.queryByText("PHP 0")).not.toBeInTheDocument();
    // The sales-added figure also carries decimals now.
    expect(screen.getByText("PHP 500.50")).toBeInTheDocument();
  });

  it("renders nothing when changeSincePreviousDay is null", async () => {
    currentRecovery = { ...recovery, changeSincePreviousDay: null };
    renderPage();
    await screen.findByText("Month-to-date pace");
    expect(
      screen.queryByText("Why your target changed"),
    ).not.toBeInTheDocument();
  });

  it("renders nothing when the reason is no_material_change", async () => {
    currentRecovery = {
      ...recovery,
      changeSincePreviousDay: {
        adjustedDailyTargetDelta: 0,
        salesAdded: 0,
        remainingOpenDaysDelta: 0,
        primaryReason: "no_material_change",
      },
    };
    renderPage();
    await screen.findByText("Month-to-date pace");
    expect(
      screen.queryByText("Why your target changed"),
    ).not.toBeInTheDocument();
  });
});

describe("Recovery Target — data-quality warning note (plan §8.2/§10.5)", () => {
  it("shows the pending-review/possible-duplicate disclosure when dataWarnings is non-empty", async () => {
    currentRecovery = {
      ...recovery,
      dataWarnings: ["records_pending_review"],
      confirmedSalesThisMonth: 8000,
      provisionalSalesThisMonth: 2000,
    };
    renderPage();
    expect(
      await screen.findByText(
        /Includes PHP 2,000 pending review or flagged as a possible duplicate\./,
      ),
    ).toBeInTheDocument();
  });

  it("does not show the disclosure when dataWarnings is empty", async () => {
    currentRecovery = { ...recovery, dataWarnings: [] };
    renderPage();
    await screen.findByText("Month-to-date pace");
    expect(
      screen.queryByText(/pending review or flagged as a possible duplicate/),
    ).not.toBeInTheDocument();
  });
});

describe("Recovery Target — operating calendar (plan §7.2-§7.4/§8.3/§11 Phase 2)", () => {
  it("previews the latest six coverage days and preserves access to the full history", async () => {
    const user = userEvent.setup();
    currentRecovery = {
      ...recovery,
      dailyCoverage: Array.from({ length: 13 }, (_, index) => ({
        date: `2026-01-${String(index + 1).padStart(2, "0")}`,
        neededTarget: 500,
        sales: 500,
        gap: 0,
        status: "at" as const,
        isOperatingDay: true,
      })),
    };
    renderPage();
    const expand = await screen.findByRole("button", { name: "Show all 13 days" });
    const history = document.getElementById(expand.getAttribute("aria-controls")!)!;
    expect(within(history).getAllByText("2026-01-13").length).toBeGreaterThan(0);
    expect(within(history).queryByText("2026-01-01")).not.toBeInTheDocument();
    expect(screen.getByText("Showing 6 of 13 days")).toBeInTheDocument();
    expect(within(history).queryByRole("navigation", { name: "Pagination" })).not.toBeInTheDocument();
    await user.click(expand);
    expect(screen.getByText("All 13 days available")).toBeInTheDocument();
    await user.click(within(history).getByRole("button", { name: "Last page" }));
    expect(within(history).getAllByText("2026-01-01").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Show less" }));
    expect(within(history).queryByText("2026-01-01")).not.toBeInTheDocument();
  });

  it("renders a closed day neutrally, without a target/gap figure or a below/above tone", async () => {
    currentRecovery = {
      ...recovery,
      dailyCoverage: [
        {
          date: "2026-01-19",
          neededTarget: null,
          sales: 0,
          gap: null,
          status: "closed",
          isOperatingDay: false,
        },
        {
          date: "2026-01-18",
          neededTarget: 500,
          sales: 500,
          gap: 0,
          status: "at",
          isOperatingDay: true,
        },
      ],
    };
    renderPage();

    // "Closed" is the pill's text alongside its glyph, so it can't be matched
    // by exact string — the pill's own textContent is "—Closed".
    expect((await screen.findAllByText(/Closed/)).length).toBeGreaterThan(0);
    // Two dashes for the closed row: one in "Needed target", one in "Gap" —
    // rendered as their own plain span, distinct from the pill's glyph dash.
    const dashSpans = screen.getAllByText("—", {
      selector: "span.text-ink-500",
    });
    expect(dashSpans.length).toBeGreaterThanOrEqual(2);
  });

  it('offers "Edit operating schedule" when remaining operating days is approximated', async () => {
    currentRecovery = {
      ...recovery,
      remainingOperatingDaysIsApproximated: true,
    };
    renderPage();

    const link = await screen.findByRole("link", {
      name: /Edit operating schedule/,
    });
    expect(link).toHaveAttribute(
      "href",
      `/business-profiles/${profile.id}/operating-schedule`,
    );
  });

  it('does not offer "Edit operating schedule" once a schedule is configured, and drops the estimate wording', async () => {
    currentRecovery = {
      ...recovery,
      remainingOperatingDaysIsApproximated: false,
      operatingScheduleConfigured: true,
      operatingDaysThisMonth: 24,
    };
    renderPage();

    await screen.findByText(/Based on your configured operating days/);
    expect(
      screen.queryByRole("link", { name: /Edit operating schedule/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Open days left is an estimate/),
    ).not.toBeInTheDocument();
  });
});

describe("Recovery Target — weekly checkpoints (plan §10.4, Phase 4)", () => {
  function checkpoint(
    overrides: Partial<RecoveryCheckpoint> = {},
  ): RecoveryCheckpoint {
    return {
      endDate: "2026-01-07",
      cumulativeTarget: 5000,
      recordedAmount: 4500,
      variance: -500,
      status: "behind",
      ...overrides,
    };
  }

  it("shows the current and next checkpoint prominently", async () => {
    currentRecovery = {
      ...recovery,
      asOfDate: "2026-01-10",
      weeklyCheckpoints: [
        checkpoint({ endDate: "2026-01-07", status: "behind" }),
        checkpoint({
          endDate: "2026-01-14",
          recordedAmount: null,
          variance: null,
          status: "pending",
        }),
        checkpoint({
          endDate: "2026-01-21",
          recordedAmount: null,
          variance: null,
          status: "pending",
        }),
      ],
    };
    renderPage();

    expect(await screen.findByText("Current checkpoint")).toBeInTheDocument();
    expect(screen.getByText("Next checkpoint")).toBeInTheDocument();
    // The full list stays secondary — a third checkpoint (21st) is not shown
    // prominently anywhere until the list is expanded.
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it.each([
    { recordedAmount: 2999.99, variance: -0.01, status: "behind" as const, label: "Missed target", percent: "<100%", recorded: "PHP 2,999.99", delta: "−PHP 0.01" },
    { recordedAmount: 3000, variance: 0, status: "on_pace" as const, label: "Met target", percent: "100%", recorded: "PHP 3,000.00", delta: "+PHP 0.00" },
    { recordedAmount: 3000 - 1e-9, variance: -1e-9, status: "on_pace" as const, label: "Met target", percent: "100%", recorded: "PHP 3,000.00", delta: "+PHP 0.00" },
    { recordedAmount: 3000.01, variance: 0.01, status: "ahead" as const, label: "Beat target", percent: ">100%", recorded: "PHP 3,000.01", delta: "+PHP 0.01" },
  ])("keeps the $label checkpoint's centavos and near-100 progress truthful", async (entry) => {
    currentRecovery = {
      ...recovery,
      asOfDate: "2026-01-10",
      weeklyCheckpoints: [checkpoint({ cumulativeTarget: 3000, recordedAmount: entry.recordedAmount, variance: entry.variance, status: entry.status })],
    };
    renderPage();
    expect(await screen.findByText(entry.label)).toBeInTheDocument();
    expect(screen.getAllByText(entry.recorded).length).toBeGreaterThan(0);
    expect(screen.getByText(entry.delta)).toBeInTheDocument();
    expect(screen.getByText(`${entry.percent} of this checkpoint's target recorded`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all checkpoints" }));
    const table = within(await screen.findByRole("dialog")).getByRole("table");
    expect(within(table).getAllByText(entry.recorded).length).toBeGreaterThan(0);
    expect(within(table).getByText(entry.delta)).toBeInTheDocument();
  });

  it('shows "Not yet reached" rather than a null/blank amount for a pending future checkpoint', async () => {
    currentRecovery = {
      ...recovery,
      asOfDate: "2026-01-10",
      weeklyCheckpoints: [
        checkpoint({ endDate: "2026-01-07", status: "behind" }),
        checkpoint({
          endDate: "2026-01-14",
          recordedAmount: null,
          variance: null,
          status: "pending",
        }),
      ],
    };
    renderPage();

    expect(await screen.findAllByText("Not yet reached")).not.toHaveLength(0);
  });

  it("opens the full checkpoint list in a popup, and closes it again", async () => {
    currentRecovery = {
      ...recovery,
      asOfDate: "2026-01-10",
      weeklyCheckpoints: [
        checkpoint({ endDate: "2026-01-07", status: "behind" }),
        checkpoint({
          endDate: "2026-01-14",
          recordedAmount: null,
          variance: null,
          status: "pending",
        }),
        checkpoint({
          endDate: "2026-01-21",
          recordedAmount: null,
          variance: null,
          status: "pending",
        }),
      ],
    };
    renderPage();

    await userEvent.click(
      await screen.findByRole("button", { name: "Show all checkpoints" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("table")).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows the month's first checkpoint once, not duplicated as both current and next, before it has arrived", async () => {
    // Before day 7 of the month, no checkpoint has an endDate at-or-before
    // today, so "current" falls back to the first checkpoint — which is also
    // the only pending one available for "next". Showing the same card
    // twice under two different labels would read as a bug, not as two
    // distinct checkpoints.
    currentRecovery = {
      ...recovery,
      asOfDate: "2026-01-05",
      weeklyCheckpoints: [
        checkpoint({
          endDate: "2026-01-07",
          recordedAmount: null,
          variance: null,
          status: "pending",
        }),
        checkpoint({
          endDate: "2026-01-14",
          recordedAmount: null,
          variance: null,
          status: "pending",
        }),
      ],
    };
    renderPage();

    expect(await screen.findByText("Current checkpoint")).toBeInTheDocument();
    expect(screen.queryByText("Next checkpoint")).not.toBeInTheDocument();
    // Only one checkpoint card rendered — not the same Jan 7 date twice.
    expect(screen.getAllByText("Jan 7, 2026")).toHaveLength(1);
  });

  it("renders nothing when weeklyCheckpoints is absent (older server)", async () => {
    renderPage();
    await screen.findByText("Month-to-date pace");
    expect(screen.queryByText("Weekly checkpoints")).not.toBeInTheDocument();
  });
});

describe("Recovery Target opening on the navigation's warm-up", () => {
  afterEach(() => endServerStateSession());

  it("reads the insight the nav link started, instead of asking again", async () => {
    beginServerStateSession(17);
    recoveryGets = 0;
    // This harness answers no month list, so the page settles on its default period.
    const warmed = routeDataRequests("/insights/recovery", profile.id, [], "error");
    expect(warmed.map((request) => request.url)).toEqual(["/insights/recovery"]);
    await Promise.all(warmed.map((request) => cachedApiGet(request.url, { params: request.params }, request.scope)));
    expect(recoveryGets).toBe(1);

    renderPage();

    expect(await screen.findAllByText(/Recovery/, undefined, { timeout: 10_000 })).not.toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    // A key that differed in any field would have sent a second request here.
    expect(recoveryGets).toBe(1);
  }, 20_000);
});

describe("Recovery Target — near-100 progress beside a status", () => {
  it("does not call today 100% while today's status is still below target", async () => {
    currentRecovery = { ...recovery, todaysSales: 2199.99, todaysTarget: 2200, todaysGap: -0.01, todaysStatus: "below" };
    renderPage();
    const ring = await screen.findByRole("img", { name: "<100% of today's target recorded" });
    expect(ring).toHaveTextContent("<100%");
    expect(screen.getByText("<100% of today's target reached")).toBeInTheDocument();
    expect(screen.queryByText(/^100% of today's target/)).not.toBeInTheDocument();
  });

  it("reads a residue-only shortfall as the 100% the amounts show", async () => {
    currentRecovery = { ...recovery, todaysSales: 2200 - 1e-9, todaysTarget: 2200, todaysGap: 0, todaysStatus: "at" };
    renderPage();
    expect(await screen.findByRole("img", { name: "100% of today's target recorded" })).toHaveTextContent("100%");
  });

  it("keeps the month coverage bar's spoken value in step with its label", async () => {
    currentRecovery = { ...recovery, monthCoveragePercent: 99.6 };
    renderPage();
    const bar = (await screen.findAllByRole("progressbar")).find((el) => el.getAttribute("aria-valuetext"));
    expect(bar).toHaveAttribute("aria-valuetext", "<100%");
    expect(bar).toHaveAttribute("aria-valuenow", "100");
  });
});
