import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react-native";
import { businessProfile } from "./support/fixtures";
import { testScreen } from "./support/screen";

const get = vi.fn();
let selected = businessProfile;
vi.mock("@react-navigation/native", () => ({
  useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
}));
vi.mock("@react-native-community/datetimepicker", () => ({ default: () => null }));
vi.mock("../../src/lib/api", () => ({ api: { get }, errorMessage: (error: Error) => error.message }));
vi.mock("../../src/context/BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ selected }) }));

const { ThemeProvider } = await import("../../src/context/ThemeContext");
const { beginServerStateSession, clearServerStateCache } = await import("../../src/lib/serverStateCache");
const { HistoryScreen } = await import("../../src/screens/records/HistoryScreen");
const Screen = testScreen(HistoryScreen);
const view = () => (
  <ThemeProvider initialMode="light">
    <Screen route={{ params: { businessProfileId: businessProfile.id } }} />
  </ThemeProvider>
);
const event = {
  id: 8, action: "EXPENSE_UPDATED", entityType: "EXPENSE", source: "RECEIPT_SCAN", amount: 950, label: "Beans",
  details: { changes: [{ field: "category", from: "Other", to: "Raw Materials" }] },
  createdAt: "2024-12-16T18:01:00Z",
};

beforeEach(() => {
  get.mockReset();
  selected = { ...businessProfile, timezone: "Asia/Manila" };
  beginServerStateSession(7);
});
afterEach(async () => {
  await cleanup();
  clearServerStateCache();
});

it("shows target changes as goals, including the previous desired profit", async () => {
  const target = { ...event, label: "December 2026 · Desired profit", entityType: "SALES_TARGET", source: null, details: null };
  get.mockResolvedValue({ totalCount: 3, items: [
    { ...target, id: 3, action: "SALES_TARGET_DELETED" },
    { ...target, id: 2, action: "SALES_TARGET_UPDATED", details: { changes: [{ field: "desiredProfit", from: "500.00", to: "950.00" }] } },
    { ...target, id: 1, action: "SALES_TARGET_CREATED", amount: 500 },
  ] });
  const q = await render(view());
  expect(await q.findByText("Removed sales target")).toBeTruthy();
  expect(q.getByText("Edited sales target")).toBeTruthy();
  expect(q.getByText("Added sales target")).toBeTruthy();
  expect(q.getByText("₱500.00 → ₱950.00")).toBeTruthy();
});

it("shows the business-local day and supports details, paging and record-only filtering", async () => {
  get.mockImplementation(async (_, query) => query.tab === "records" ? { items: [], totalCount: 0 } : {
    items: [query.page === 1 ? event : { ...event, id: 9, action: "FUNDS_ADDED", label: "Opening float", details: null }],
    totalCount: 11,
  });
  const q = await render(view());
  expect(await q.findByText("Beans")).toBeTruthy();
  expect(get).toHaveBeenCalledWith("/activity-history", { businessProfileId: selected.id, tab: "all", page: 1, pageSize: 10 });
  expect(q.getByText(/(Dec 17,|17 Dec) 2024/)).toBeTruthy();
  await fireEvent.press(q.getByRole("button", { name: /Edited expense.*Beans/ }));
  expect(q.getByText("Other → Raw Materials")).toBeTruthy();
  expect(q.getByText("From a receipt scan")).toBeTruthy();
  await fireEvent.press(q.getByRole("button", { name: "Go to page 2" }));
  expect(await q.findByText("Opening float")).toBeTruthy();
  await fireEvent.press(q.getByRole("tab", { name: "Records" }));
  expect(await q.findByText("No record changes yet")).toBeTruthy();
  expect(get).toHaveBeenLastCalledWith("/activity-history", { businessProfileId: selected.id, tab: "records", page: 1, pageSize: 10 });
});

it("shares the web tabs and opens the CSV import list from an import activity", async () => {
  get.mockImplementation(async path => path === "/activity-history"
    ? { items: [{ ...event, entityType: "CSV_IMPORT", action: "CSV_IMPORTED", label: "March sales", source: "CSV_UPLOAD", details: { sales: 5 } }], totalCount: 1 }
    : { items: [], totalCount: 0 });
  const q = await render(view());
  await q.findByText("Imported CSV");
  expect(get).toHaveBeenCalledTimes(1);
  expect(q.getAllByRole("tab").map(tab => tab.props.accessibilityLabel)).toEqual(["All", "Records", "Receipts", "CSV imports"]);
  await fireEvent.press(q.getByRole("button", { name: "View imports" }));
  await q.findByText("No CSV imports yet");
  expect(q.getByRole("tab", { name: "CSV imports", selected: true })).toBeTruthy();
  expect(get).toHaveBeenLastCalledWith("/records/csv-imports/batches", expect.objectContaining({ businessProfileId: selected.id }));
  await fireEvent.press(q.getByRole("tab", { name: "Receipts" }));
  await q.findByText("No receipt scans yet");
  expect(get).toHaveBeenLastCalledWith("/records/receipts", expect.objectContaining({ businessProfileId: selected.id }));
});

it("filters activity by time and resets the range on a different tab", async () => {
  get.mockResolvedValue({ items: [], totalCount: 0 });
  const q = await render(view());
  await q.findByText("No activity yet");
  await fireEvent.press(q.getByRole("button", { name: "Activity time range: Any time" }));
  await fireEvent.press(q.getByText("Last 7 days"));
  await q.findByText("No activity in this period");
  expect(get).toHaveBeenLastCalledWith("/activity-history", expect.objectContaining({ dateFrom: expect.any(String), page: 1, tab: "all" }));
  const elapsed = Date.now() - Date.parse(get.mock.calls.at(-1)![1].dateFrom);
  expect(Math.round(elapsed / 3600000)).toBe(168);
  await fireEvent.press(q.getByRole("tab", { name: "Records" }));
  await q.findByText("No record changes yet");
  expect(get.mock.calls.at(-1)![1]).not.toHaveProperty("dateFrom");
});

it("hides the previous timeline immediately on a business switch", async () => {
  get.mockResolvedValue({ items: [event], totalCount: 1 });
  const q = await render(view());
  expect(await q.findByText("Beans")).toBeTruthy();
  selected = { ...businessProfile, id: businessProfile.id + 1 };
  await q.rerender(view());
  expect(q.queryByText("Beans")).toBeNull();
  expect(get).toHaveBeenCalledTimes(1);
});

it("allows retry after a failed load", async () => {
  get.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({ items: [event], totalCount: 1 });
  const q = await render(view());
  await fireEvent.press(await q.findByText("Retry activity"));
  expect(await q.findByText("Beans")).toBeTruthy();
});
