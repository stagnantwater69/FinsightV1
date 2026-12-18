// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { Notifications } from "./Notifications";
import type { BusinessProfile, Notification } from "../lib/types";

/*
 * Reliability review 2026-09-17, item #20.
 *
 * A failed load rendered the error banner AND "Nothing needs your attention"
 * at the same time. The second is a claim about the server's list, and a
 * request that never answered gives no grounds for it.
 */

const profile = { id: 1, name: "Sari-sari" } as unknown as BusinessProfile;

let notificationState: {
  notifications: Notification[];
  unreadCount: number;
  loading: boolean;
  error: string | null;
  moreAvailable?: boolean;
  moreUnread?: boolean;
  loadOlder?: (unreadOnly: boolean) => Promise<void>;
};
const refresh = vi.fn();
const markRead = vi.fn();
const markAllRead = vi.fn();
const getCounts = vi.fn();
vi.mock("../lib/api", () => ({ api: { get: (...args: unknown[]) => getCounts(...args) } }));

vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: profile }),
}));
vi.mock("../context/NotificationContext", () => ({
  useNotifications: () => ({
    ...notificationState,
    markRead,
    markAllRead,
    refresh,
  }),
}));

const page = () => render(<MemoryRouter><Notifications /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  getCounts.mockRejectedValue(new Error("Offline"));
  notificationState = { notifications: [], unreadCount: 0, loading: false, error: null };
});

describe("the notifications archive after a failed load", () => {
  it("uses ordinary pressed filter buttons instead of tabs without panels", async () => {
    const user = userEvent.setup();
    page();

    const filters = screen.getByRole("group", { name: "Filter notifications" });
    const all = within(filters).getByRole("button", { name: "All" });
    const unread = within(filters).getByRole("button", { name: "Unread" });
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(all).toHaveAttribute("aria-pressed", "true");
    expect(unread).toHaveAttribute("aria-pressed", "false");

    await user.click(unread);
    expect(all).toHaveAttribute("aria-pressed", "false");
    expect(unread).toHaveAttribute("aria-pressed", "true");
  });

  it("does not claim the archive is clear when the load failed", () => {
    notificationState.error = "Couldn't load notifications.";
    page();

    expect(screen.getByText("Couldn't load notifications.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing needs your attention")).not.toBeInTheDocument();
    expect(screen.queryByText("Nothing unread")).not.toBeInTheDocument();
  });

  it("offers a retry that asks the server again", async () => {
    const user = userEvent.setup();
    notificationState.error = "Couldn't load notifications.";
    page();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("still says the archive is clear when an empty list really did load", () => {
    page();

    expect(screen.getByText("Nothing needs your attention")).toBeInTheDocument();
  });
});


const notification = (overrides: Partial<Notification> = {}): Notification => ({
  id: 7,
  businessProfileId: profile.id,
  expenseRecordId: 42,
  type: "Possible duplicate",
  message: "This expense may repeat a receipt recorded earlier today.",
  dateCreated: new Date().toISOString(),
  readStatus: false,
  ...overrides,
});

const typeButton = () => screen.getByRole("button", { name: /^Notification type/ });
async function chooseType(user: ReturnType<typeof userEvent.setup>, label: RegExp) {
  await user.click(typeButton());
  await user.click(screen.getByRole("menuitemradio", { name: label }));
}

describe("notification archive actions", () => {
  it("ranks types by frequency within the active tab and keeps keyboard focus on dismissal", async () => {
    const user = userEvent.setup();
    notificationState.notifications = [
      notification(),
      notification({ id: 8, type: "Weekly Summary", readStatus: true }),
      notification({ id: 9, type: "Weekly Summary", readStatus: true }),
      notification({ id: 10, type: "Needs category" }),
    ];
    notificationState.unreadCount = 2;
    page();
    await user.click(typeButton());
    const choices = () => screen.getAllByRole("menuitemradio");
    expect(choices()[0]).toHaveAccessibleName("All types 4");
    expect(choices()[1]).toHaveAccessibleName("Weekly summaries 2");
    expect(choices()[2]).toHaveAccessibleName("Missing categories 1");
    expect(choices()[3]).toHaveAccessibleName("Possible duplicates 1");
    expect(choices()[4]).toHaveAccessibleName(/ 0$/);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(typeButton()).toHaveTextContent("Weekly summaries");
    await user.click(screen.getByRole("button", { name: /^Unread/ }));
    await user.click(typeButton());
    expect(choices()[0]).toHaveAccessibleName("All types 2");
    expect(choices()[2]).toHaveAccessibleName("Possible duplicates 1");
    expect(screen.getByRole("menuitemradio", { checked: true })).toHaveAccessibleName("Weekly summaries 0");
    await user.keyboard("{Escape}");
    expect(typeButton()).toHaveFocus();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(getCounts).not.toHaveBeenCalled();
  });

  it("includes unloaded alerts for the selected profile and combines linked and legacy imports", async () => {
    const user = userEvent.setup();
    notificationState = { ...notificationState, notifications: [notification()], unreadCount: 9, moreAvailable: true, moreUnread: true };
    const data = [
      { type: "Possible Duplicate", total: 52, unread: 1 },
      { type: "Needs Review", linkedImport: true, total: 6, unread: 6 },
      { type: "Needs Review", csvPrefix: true, total: 2, unread: 2 },
    ];
    getCounts.mockResolvedValue({ data });
    page();
    expect(getCounts).not.toHaveBeenCalled();
    await user.click(typeButton());
    expect(getCounts).toHaveBeenCalledWith("/notifications/type-counts", expect.objectContaining({ params: { businessProfileId: 1 } }));
    expect(screen.getAllByRole("menuitemradio")[1]).toHaveAccessibleName("Possible duplicates 52");
    await user.click(screen.getByRole("button", { name: /^Unread/ }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(typeButton());
    expect(screen.getAllByRole("menuitemradio")[1]).toHaveAccessibleName("CSV imports 8");
    expect(screen.getAllByRole("menuitemradio")[2]).toHaveAccessibleName("Possible duplicates 1");
  });

  it("combines the type filter with read status and clears it without changing the unread tab", async () => {
    const user = userEvent.setup();
    notificationState.notifications = [
      notification(),
      notification({ id: 8, type: "Large Expense Flag", readStatus: true, message: "Large equipment payment." }),
      notification({ id: 9, type: "Needs category", message: "Choose a category for milk." }),
    ];
    notificationState.unreadCount = 2;
    page();
    await chooseType(user, /^Large expenses/);
    expect(screen.getByRole("heading", { name: "Large expense (read)" })).toBeVisible();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Mark all as read" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Unread/ }));
    expect(screen.getByText("No unread notifications of this type")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Clear type filter" }));
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.queryByText("Large equipment payment.")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Missing category (unread)" })).toBeVisible();
  });

  it("finds both completed and flagged imports, preserving their destinations and priority", async () => {
    const user = userEvent.setup();
    const batch = { ...notification({ id: 17, type: "Needs Review", expenseRecordId: null, message: "Two records skipped." }), importBatchId: 28 };
    notificationState.notifications = [batch, notification(), notification({ id: 18, type: "Import complete", expenseRecordId: null })];
    page();
    await chooseType(user, /^CSV imports/);
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(within(screen.getByRole("region", { name: "Needs attention" })).getByRole("heading", { name: /CSV import needs review/ })).toBeVisible();
    expect(screen.getByRole("link", { name: /View import/ })).toHaveAttribute("href", "/records?source=CSV_UPLOAD&importBatchId=28");
    expect(within(screen.getByRole("region", { name: "Updates" })).getByRole("heading", { name: /CSV import complete/ })).toBeVisible();
  });

  it("keeps the type filter across older pages without mistaking unrelated unread alerts for missing pages", async () => {
    const user = userEvent.setup();
    const loadOlder = vi.fn();
    notificationState = { ...notificationState, notifications: [notification()], unreadCount: 1, moreAvailable: true, moreUnread: true, loadOlder };
    const view = page();
    await user.click(typeButton());
    expect(screen.getByText("Counts cover loaded notifications only.")).toBeVisible();
    await user.click(screen.getByRole("menuitemradio", { name: /^Recurring payments/ }));
    await user.click(screen.getByRole("button", { name: /^Unread/ }));
    expect(loadOlder).not.toHaveBeenCalled();
    expect(screen.getByText("No matches in loaded notifications")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Load older notifications" }));
    expect(loadOlder).toHaveBeenCalledExactlyOnceWith(true);
    notificationState.notifications = [...notificationState.notifications, notification({ id: 13, type: "Recurring Schedule", message: "Rent is due." })];
    view.rerender(<MemoryRouter><Notifications /></MemoryRouter>);
    expect(screen.getByText("Rent is due.")).toBeVisible();
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });

  it("groups review work ahead of reminders and updates, and opens a specific CSV batch", () => {
    const batch = { ...notification({ id: 3, expenseRecordId: null, type: "Needs Review" }), importBatchId: 28 };
    notificationState.notifications = [
      notification({ id: 1, type: "Weekly Summary", expenseRecordId: null }),
      notification({ id: 2, type: "Recurring Schedule", expenseRecordId: null }),
      batch,
    ];
    page();
    expect(screen.getAllByRole("heading", { level: 2 }).map((el) => el.textContent)).toEqual([
      "Needs attention", "Reminders", "Updates",
    ]);
    const group = screen.getByRole("region", { name: "Needs attention" });
    expect(within(group).getByRole("link", { name: /View import/ })).toHaveAttribute(
      "href", "/records?source=CSV_UPLOAD&importBatchId=28",
    );
  });

  it("sends duplicate reviews to the comparison and marks only the selected notification read", async () => {
    const user = userEvent.setup();
    notificationState.notifications = [notification()];
    notificationState.unreadCount = 1;
    page();

    const review = screen.getByRole("link", { name: /Review duplicate/ });
    expect(review).toHaveAttribute("href", "/records?reviewDuplicateId=42");
    await user.click(review);
    expect(markRead).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("takes an expense needing a category straight to the undetermined filter", () => {
    notificationState.notifications = [notification({ type: "Needs category" })];
    page();
    const group = screen.getByRole("region", { name: "Needs attention" });
    expect(within(group).getByRole("link", { name: /Review categories/ })).toHaveAttribute(
      "href", "/records?type=expense&categoryStatus=undetermined&highlightRecordId=42",
    );
  });

  it("opens other expense flags in record context without remarking a read notification", async () => {
    const user = userEvent.setup();
    notificationState.notifications = [notification({ type: "Large expense", readStatus: true })];
    page();

    const review = screen.getByRole("link", { name: /Review record/ });
    expect(review).toHaveAttribute("href", "/records?highlightRecordId=42");
    await user.click(review);
    expect(markRead).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /^Mark read/ })).not.toBeInTheDocument();
  });

  it("sends alerts without a single record to the page they are about", () => {
    notificationState.notifications = [
      notification({ id: 1, expenseRecordId: null, type: "Needs Review", message: "CSV import done." }),
      notification({ id: 2, expenseRecordId: null, type: "Weekly Summary", message: "Last week." }),
      notification({ id: 3, expenseRecordId: null, type: "Something else", message: "Plain info." }),
    ];
    page();

    expect(screen.getByRole("link", { name: /Open Needs review/ })).toHaveAttribute("href", "/records/flagged");
    expect(screen.getByRole("link", { name: /Open dashboard/ })).toHaveAttribute("href", "/dashboard");
    expect(screen.queryByRole("link", { name: /Plain info/ })).not.toBeInTheDocument();
  });

  it("filters read items and restores them when All is selected", async () => {
    const user = userEvent.setup();
    const earlier = notification({ id: 8, readStatus: true, message: "An earlier reviewed expense." });
    notificationState.notifications = [notification(), earlier];
    notificationState.unreadCount = 1;
    page();

    const filters = screen.getByRole("group", { name: "Filter notifications" });
    await user.click(within(filters).getByRole("button", { name: /^Unread/ }));
    expect(screen.queryByText(earlier.message)).not.toBeInTheDocument();
    expect(screen.getByText(notification().message)).toBeVisible();
    await user.click(within(filters).getByRole("button", { name: /^All/ }));
    expect(screen.getByText(earlier.message)).toBeVisible();
  });

  it("keeps a cached message visible during a refresh error and offers retry", () => {
    notificationState.notifications = [notification()];
    notificationState.error = "Couldn't load notifications.";
    page();

    expect(screen.getByText(notification().message)).toBeVisible();
    expect(screen.getByText(notificationState.error)).toBeVisible();
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
    expect(screen.queryByText("Nothing needs your attention")).not.toBeInTheDocument();
  });

  it("marks all notifications read only after the owner asks", async () => {
    const user = userEvent.setup();
    notificationState.notifications = [notification()];
    notificationState.unreadCount = 1;
    page();

    expect(markAllRead).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Mark all as read" }));
    expect(markAllRead).toHaveBeenCalledTimes(1);
  });
});
