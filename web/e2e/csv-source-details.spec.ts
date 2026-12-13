import { expect, test } from "@playwright/test";
import { loginViaUi, mockBackendSession, mockSupabaseAuth } from "./mocks";

const earlyDate = "2026-10-01";
const laterDate = "2026-10-17";
const selected = { id: 1, type: "expense", categoryId: 100, date: earlyDate, amount: 85, description: "Ketchup refill E0064417" };
const items = [selected, ...Array.from({ length: 50 }, (_, index) => ({
  id: index + 2, type: "expense", categoryId: 101, date: laterDate, amount: 100 + index, description: `Market purchase ${index + 2}`,
})), { id: 1, type: "sales", categoryId: undefined, date: laterDate, amount: 700, description: "Stall sale" }];

test.beforeEach(async ({ page }) => {
  await mockSupabaseAuth(page);
  await mockBackendSession(page);
  await page.route("**/records/source?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("csvReview")).toBe("true");
    await route.fulfill({ json: {
      kind: "csv_import", sourceId: 7, title: "burger_stall_sample.csv", selectedRecord: selected, records: [], nextCursor: null,
      files: [{ label: "Original CSV", url: "https://storage.example.test/burger-stall.csv" }],
      selectedPosition: params.has("csvSort") ? 51 : undefined,
      csvSummary: { totalRows: items.length, mixedTypes: true, firstDate: earlyDate, lastDate: laterDate, categories: [{ id: 100, name: "Raw Materials" }, { id: 101, name: "Inventory" }] },
    } });
  });
  await page.route("**/records/search?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("importBatchId")).toBe("7");
    expect(params.get("source")).toBe("CSV_UPLOAD");
    expect(params.has("keyword")).toBe(false);
    const from = params.get("dateFrom");
    const to = params.get("dateTo");
    const categoryId = params.get("categoryId");
    const type = params.get("type");
    const sort = params.get("sort") ?? "date_desc";
    const direction = sort.endsWith("desc") ? -1 : 1;
    const offset = Number(params.get("offset"));
    const limit = Number(params.get("limit"));
    const matches = items.filter((row) => (!from || row.date >= from) && (!to || row.date <= to) && (!categoryId || String(row.categoryId) === categoryId)
      && (type === "all" || row.type === type));
    matches.sort((a, b) => (sort.startsWith("date") ? a.date.localeCompare(b.date) : a.amount - b.amount) * direction || b.id - a.id);
    await route.fulfill({ json: { items: matches.slice(offset, offset + limit), totalCount: matches.length } });
  });
  await loginViaUi(page);
  await page.goto("/records/source/10/expense/1?source=CSV_UPLOAD");
});

test("loads additional CSV rows by scrolling and keeps the selected-record icon", async ({ page }) => {
  const source = page.getByRole("region", { name: "Source details" });
  const table = source.getByRole("table", { name: "Records imported from this CSV" });
  const selectedRow = table.getByRole("row", { name: /Ketchup refill/ });
  const category = source.getByRole("combobox", { name: "Category" });
  const selectedShortcut = source.getByRole("button", { name: "Show selected record" });
  await expect(source.getByRole("heading", { name: "burger_stall_sample.csv" })).toBeVisible();
  await expect(source.getByText("52 imported rows · Oct 1, 2026 to Oct 17, 2026", { exact: true })).toBeVisible();
  await expect(source.getByRole("link", { name: "Download original CSV" })).toBeVisible();
  await expect(source.getByRole("searchbox")).toHaveCount(0);
  await expect(source.getByRole("navigation", { name: "Pagination" })).toHaveCount(0);
  await expect(selectedShortcut).toHaveText("");
  await expect(selectedRow).toBeVisible();
  await expect(table.getByRole("row", { name: /Market purchase 51/ })).toBeVisible();

  await category.selectOption("100");
  await expect(selectedRow.getByText("Raw Materials")).toBeVisible();
  await expect(selectedRow).toHaveAttribute("aria-current", "true");
  await expect(source.getByText("1 matching row", { exact: true })).toBeVisible();
  await source.getByLabel("From date").fill(laterDate);
  await expect(source.getByText("No imported rows match these filters.")).toBeVisible();
  await source.getByRole("button", { name: "Clear filters" }).click();
  await expect(source.getByLabel("From date")).toBeFocused();
  await expect(source.getByText("52 matching rows")).toBeVisible();
  await expect(selectedRow).toHaveCount(0);
  const stickyHeader = await table.evaluate((element) => {
    const scroller = element.parentElement!;
    scroller.scrollTop = 200;
    return { scrolled: scroller.scrollTop, top: element.tHead!.getBoundingClientRect().top, edge: scroller.getBoundingClientRect().top };
  });
  expect(stickyHeader.scrolled).toBeGreaterThan(0);
  expect(stickyHeader.top).toBeCloseTo(stickyHeader.edge, 0);
  await source.getByRole("region", { name: "Imported rows table" }).evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(selectedRow).toBeVisible();
  await expect(table.getByRole("row", { name: /Market purchase 51/ })).toBeVisible();

  await source.getByLabel("From date").fill(laterDate);
  await source.getByRole("combobox", { name: "Type" }).selectOption("sales");
  await expect(table.getByRole("row", { name: /Stall sale/ })).toBeVisible();
  await expect(source.getByText("1 matching row", { exact: true })).toBeVisible();

  await table.getByRole("button", { name: "Amount" }).click();
  await expect(table.getByRole("columnheader", { name: "Amount" })).toHaveAttribute("aria-sort", "descending");
  await selectedShortcut.click();
  await expect(selectedRow).toBeFocused();
  await expect(source.getByText("Filters cleared to show the selected record.")).toBeVisible();
  await expect(source.getByText("52 matching rows")).toBeVisible();
});

test("keeps sorting and filters usable at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const table = page.getByRole("region", { name: "Imported rows table" });
  await page.getByRole("combobox", { name: "Sort by" }).selectOption("amount_asc");
  await expect(table.getByRole("row", { name: /Ketchup refill/ })).toBeVisible();
  const dimensions = await table.evaluate((element) => ({ actual: element.scrollWidth, visible: element.clientWidth }));
  expect(dimensions.actual).toBe(dimensions.visible);
  await page.getByLabel("From date").fill(laterDate);
  await page.getByLabel("To date").fill(earlyDate);
  await expect(page.getByRole("alert").filter({ hasText: "Choose an end date on or after the start date." })).toBeVisible();
});
