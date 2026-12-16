import { expect, test } from "@playwright/test";
import { loginViaUi, mockBackendSession, mockSupabaseAuth, skipTour, TEST_BUSINESS_PROFILE } from "./mocks";

const businessProfileId = TEST_BUSINESS_PROFILE.id;
const batchId = 41;
const receiptRecord = {
  id: 21, type: "expense", businessProfileId, categoryId: 100, date: "2026-10-14",
  amount: 185.50, description: "Market supplies", source: "RECEIPT_SCAN", receiptScanId: 12,
  reviewStatus: "Reviewed", duplicateStatus: "Not Checked",
};
const confirmed = {
  id: 12, businessProfileId, receiptBatchId: null, receiptOrdinal: null, scanRevision: 1,
  processingStatus: "Complete", confirmationStatus: "Confirmed", processingError: null, processingErrorCode: null,
  extractedDate: "2026-10-14", extractedVendor: "Market vendor", extractedDescription: null, extractedAmount: 185.50,
  createdAt: "2026-10-18T17:00:00.000Z", pageCount: 1, recordId: receiptRecord.id,
  allowedActions: { retryProcessing: false, reviewResult: false },
};
const pending = {
  ...confirmed, id: 11, confirmationStatus: "Pending", extractedVendor: "Unfinished vendor", recordId: null,
  allowedActions: { retryProcessing: false, reviewResult: true },
};
const csvBatch = {
  id: batchId, title: "October expenses.csv", uploadDate: "2026-10-10T03:00:00.000Z",
  status: "Completed", processingStatus: "COMPLETE",
};
const failedBatch = { ...csvBatch, id: 40, title: "Invalid October expenses.csv", status: "Needs Review", processingStatus: "FAILED" };
const csvRecord = {
  ...receiptRecord, id: 31, type: "sales", receiptScanId: null, categoryId: null,
  importBatchId: batchId, source: "CSV_UPLOAD", description: "October wholesale sale",
};

function historyPage<T>(items: T[], query: URLSearchParams, sizeParameter: "take" | "pageSize") {
  if (!query.has("offset")) return { items, nextCursor: null };
  const offset = Number(query.get("offset"));
  const size = Number(query.get(sizeParameter));
  return { items: items.slice(offset, offset + size), totalCount: items.length, nextCursor: null };
}

test.use({ timezoneId: "Asia/Manila" });

test.beforeEach(async ({ page }) => {
  await skipTour(page);
  await mockSupabaseAuth(page);
  await mockBackendSession(page);
  await page.route("**/records/flagged/count**", (route) => route.fulfill({ json: { expenses: 0, sales: 0, total: 0 } }));
  await page.route("**/records/receipts?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("businessProfileId")).toBe(String(businessProfileId));
    const items = query.get("status") === "all" ? [confirmed, pending] : [pending];
    return route.fulfill({ json: historyPage(items, query, "take") });
  });
});

test("keeps the activity time filter beside the title and resets it when leaving a tab", async ({ page }) => {
  await page.route("**/activity-history?**", (route) => route.fulfill({ json: { items: [], totalCount: 0 } }));
  await loginViaUi(page);
  await page.goto("/activity-history");

  const title = page.getByRole("heading", { name: "Activity history" });
  const filter = page.getByRole("combobox", { name: "Activity time range" });
  await expect(title).toBeVisible();
  await expect(filter).toHaveValue("0");
  await expect(page.getByText("Show", { exact: true })).toHaveCount(0);
  const titleBox = (await title.boundingBox())!;
  const filterBox = (await filter.boundingBox())!;
  const tabsBox = (await page.getByRole("tablist", { name: "Activity history" }).boundingBox())!;
  expect(filterBox.x).toBeGreaterThan(titleBox.x + titleBox.width);
  expect(filterBox.y).toBeLessThan(titleBox.y + titleBox.height);
  expect(Math.abs(filterBox.x + filterBox.width - tabsBox.x - tabsBox.width)).toBeLessThanOrEqual(2);

  await page.clock.setFixedTime(new Date("2026-10-20T12:00:00.000Z"));
  const filteredRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname.endsWith("/activity-history") && url.searchParams.get("dateFrom") === "2026-10-13T12:00:00.000Z";
  });
  await filter.selectOption({ label: "Last 7 days" });
  await filteredRequest;
  await expect(page.getByText("No activity in this period")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(filter).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("tab", { name: "Records", exact: true }).click();
  await expect(filter).toHaveValue("0");
  await page.getByRole("tab", { name: "Receipts", exact: true }).click();
  await expect(filter).toHaveCount(0);
  await page.getByRole("tab", { name: "All", exact: true }).click();
  await expect(filter).toHaveValue("0");
});

test("compares receipt entries on a narrow screen and preserves receipt evidence and scan recovery", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const photo = "https://storage.example.test/import-history-receipt.svg";
  const flagged = { ...confirmed, review: { summary: "1 possible duplicate", possibleDuplicates: 1, largeExpenses: 0 } };
  await page.route("**/records/receipts?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("businessProfileId")).toBe(String(businessProfileId));
    const items = query.get("status") === "all" ? [flagged, pending] : [pending];
    return route.fulfill({ json: historyPage(items, query, "take") });
  });
  await page.route(`**/records/receipts/${confirmed.id}/review?**`, (route) => {
    const entry = {
      ...receiptRecord, description: "ITEM-REFERENCE-WITH-A-LONG-UNBROKEN-PRODUCT-CODE",
      vendor: confirmed.extractedVendor, duplicateStatus: "Flagged", duplicateOfRecordId: 20,
      largeExpenseFlag: false, createdAt: confirmed.createdAt,
    };
    return route.fulfill({ json: {
      scan: flagged, records: [{ record: entry, match: { ...entry, id: 20, duplicateStatus: "Not Checked", duplicateOfRecordId: null } }],
      candidates: [], candidateCount: 0,
    } });
  });
  await page.route(photo, (route) => route.fulfill({
    contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="128"/>',
  }));
  await page.route("**/records/source?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("recordId")).toBe(String(receiptRecord.id));
    return route.fulfill({ json: {
      kind: "receipt_scan", sourceId: confirmed.id, title: confirmed.extractedVendor, selectedRecord: receiptRecord,
      records: [], nextCursor: null, files: [{ label: "Receipt page 1", url: photo }],
    } });
  });
  await page.route(`**/records/expenses/${receiptRecord.id}`, (route) => route.fulfill({ json: {
    ...receiptRecord, origin: { kind: "receipt_scan", scanId: confirmed.id, siblings: [], items: [] },
  } }));
  await loginViaUi(page);
  await page.goto("/records/receipts/new");

  const recovery = page.getByRole("region", { name: "Continue an unfinished scan" });
  await expect(recovery.getByText(pending.extractedVendor)).toBeVisible();
  await expect(recovery.getByText(confirmed.extractedVendor)).toHaveCount(0);
  await page.getByRole("link", { name: "View past scans" }).click();

  await expect(page.getByRole("heading", { name: "Activity history" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Receipts" })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const finished = page.getByRole("row").filter({ has: page.getByText(confirmed.extractedVendor, { exact: true }) });
  await expect(finished.getByText("Needs review", { exact: true })).toBeVisible();
  await expect(finished.getByText("₱185.50", { exact: true })).toBeVisible();
  await expect(finished.locator("time")).toHaveAttribute("datetime", "2026-10-19");
  await expect(page.getByText(pending.extractedVendor, { exact: true })).toBeVisible();
  await expect(page.getByLabel("Rows", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Pagination" })).toHaveCount(0);
  await finished.getByRole("button", { name: /compare duplicates/i }).click();
  const reviewDialog = page.getByRole("dialog", { name: `Review ${confirmed.extractedVendor}` });
  const comparison = reviewDialog.getByRole("table", { name: "All shown values match" });
  await expect(comparison.getByRole("columnheader", { name: "Existing entry" })).toBeVisible();
  expect(await comparison.evaluate((table) => table.scrollWidth - table.clientWidth)).toBeLessThanOrEqual(1);
  await reviewDialog.getByRole("button", { name: "Confirm duplicate", exact: true }).click();
  const deleteDialog = page.getByRole("dialog", { name: "Delete this duplicate?" });
  await expect(deleteDialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await deleteDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(reviewDialog.getByRole("button", { name: "Delete duplicate", exact: true })).toBeVisible();
  await reviewDialog.getByRole("button", { name: "Undo confirmation", exact: true }).click();
  await expect(reviewDialog.getByRole("button", { name: "Delete duplicate", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await finished.getByRole("link", { name: /view receipt source/i }).click();
  await expect(page).toHaveURL(/\/records\/source\/10\/expense\/21/);
  await expect(page.getByRole("img", { name: "Receipt page 1", exact: true })).toBeVisible();
});

test("deletes an unfinished duplicate scan in two steps", async ({ page }) => {
  let deleted = false;
  const suspected = { ...pending, review: { summary: "1 possible duplicate", possibleDuplicates: 1, largeExpenses: 0 } };
  await page.route("**/records/receipts?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: historyPage(deleted ? [confirmed] : [confirmed, suspected], query, "take") });
  });
  await page.route(`**/records/receipts/${pending.id}/review?**`, (route) => route.fulfill({ json: {
    scan: suspected, records: [], candidateCount: 1,
    candidates: [{ id: confirmed.id, date: confirmed.extractedDate, vendor: confirmed.extractedVendor, total: confirmed.extractedAmount, target: { kind: "receipt" } }],
  } }));
  await page.route(`**/records/receipts/${pending.id}`, (route) => {
    expect(route.request().method()).toBe("DELETE");
    deleted = true;
    return route.fulfill({ status: 204 });
  });
  await loginViaUi(page);
  await page.goto("/activity-history?tab=receipts");
  await page.getByRole("button", { name: `Compare duplicates, ${pending.extractedVendor}` }).click();
  const review = page.getByRole("dialog", { name: `Review ${pending.extractedVendor}` });
  await review.getByRole("button", { name: "Confirm duplicate", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete this scan?" });
  await expect(confirm).toBeVisible();
  expect(deleted).toBe(false);
  await confirm.getByRole("button", { name: "Delete scan", exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(page.getByText(pending.extractedVendor, { exact: true })).toHaveCount(0);
  await expect(page.getByText(confirmed.extractedVendor, { exact: true })).toBeVisible();
});

test("opens filtered records and the CSV source before deleting a confirmed duplicate import", async ({ page }) => {
  let status = "Needs Review";
  const earlierBatch = { ...csvBatch, id: 39, uploadDate: "2026-10-01T03:00:00.000Z" };
  const review = { summary: "Same file as an earlier import", possibleDuplicates: 0, largeExpenses: 0, skippedRows: 0, duplicateImport: earlierBatch };
  await page.route("**/records/csv-imports/batches?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const undone = status === "Undone";
    const sourceRecord = undone ? null : { id: csvRecord.id, type: csvRecord.type };
    return route.fulfill({ json: historyPage([{ ...csvBatch, status, sourceRecord, review: undone ? null : review }, { ...failedBatch, sourceRecord: null }], query, "pageSize") });
  });
  await page.route(`**/records/csv-imports/batches/${batchId}/review?**`, (route) => {
    const footprint = { expenses: 0, sales: 1, expenseTotal: 0, salesTotal: csvRecord.amount, firstDate: csvRecord.date, lastDate: csvRecord.date };
    return route.fulfill({ json: {
      batch: { ...csvBatch, status },
      possibleDuplicates: [], possibleDuplicateCount: 0, largeExpenses: [], largeExpenseCount: 0,
      skippedRows: [], skippedRowsTruncated: false, sourceAvailable: true,
      duplicateImport: { earlier: { ...earlierBatch, ...footprint }, current: { ...csvBatch, ...footprint } },
    } });
  });
  await page.route("**/records/source?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("businessProfileId")).toBe(String(businessProfileId));
    expect(query.get("recordId")).toBe(String(csvRecord.id));
    expect(query.get("recordType")).toBe(csvRecord.type);
    return route.fulfill({ json: {
      kind: "csv_import", sourceId: batchId, title: csvBatch.title, selectedRecord: csvRecord,
      records: [], nextCursor: null, selectedPosition: 0,
      files: [{ label: "Original CSV", url: "https://storage.example.test/october-expenses.csv" }],
      csvSummary: { totalRows: 1, mixedTypes: false, firstDate: csvRecord.date, lastDate: csvRecord.date, categories: [] },
    } });
  });
  await page.route(`**/records/csv-imports/batches/${batchId}/undo`, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: { batchId, records: 1, editedRecords: 0, status } });
    }
    expect(route.request().postDataJSON()).toEqual({ includeEdited: false });
    status = "Undone";
    return route.fulfill({ json: { batchId, deleted: 1, kept: 0, status } });
  });
  const batchSearches: URLSearchParams[] = [];
  await page.route("**/records/search?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get("importBatchId") === String(batchId)) batchSearches.push(query);
    const items = query.get("source") === "CSV_UPLOAD" ? [csvRecord] : [receiptRecord];
    return route.fulfill({ json: { items, totalCount: items.length, nextCursor: null } });
  });
  await loginViaUi(page);
  await page.goto("/records");
  await page.getByRole("link", { name: "Activity history" }).first().click();
  await expect(page).toHaveURL(/\/activity-history$/);
  await expect(page.getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Receipts" }).press("ArrowRight");
  await expect(page.getByRole("tab", { name: "CSV imports" })).toBeFocused();

  const csv = page.getByRole("tabpanel", { name: "CSV imports" });
  const failed = csv.getByRole("row").filter({ has: page.getByRole("link", { name: failedBatch.title, exact: true }) });
  await expect(failed.getByText("Failed", { exact: true })).toBeVisible();
  await expect(failed.getByRole("button", { name: /undo this import/i })).toHaveCount(0);
  await expect(failed.getByRole("link", { name: /view import source/i })).toHaveCount(0);
  await expect(csv.getByLabel("Rows", { exact: true })).toHaveCount(0);
  await expect(csv.getByRole("navigation", { name: "Pagination" })).toHaveCount(0);
  await csv.getByRole("link", { name: csvBatch.title, exact: true }).click();
  await expect(page.getByRole("heading", { name: "Records", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: csvRecord.description, exact: true })).toBeVisible();
  expect(batchSearches.at(-1)?.get("source")).toBe("CSV_UPLOAD");
  await expect(page.getByLabel("Which import")).toHaveValue(String(batchId));
  await expect(page.getByRole("button", { name: "Undo this import", exact: true })).toHaveCount(0);

  await page.goto("/records/csv-imports/new");
  await page.getByRole("link", { name: "View past imports" }).click();
  await expect(page.getByRole("tab", { name: "CSV imports" })).toHaveAttribute("aria-selected", "true");
  await csv.getByRole("link", { name: /view import source/i }).click();
  await expect(page).toHaveURL(/\/records\/source\/10\/sales\/31\?source=CSV_UPLOAD/);
  await expect(page.getByRole("link", { name: "Download original CSV" })).toBeVisible();
  await page.goBack();
  const batchRow = csv.getByRole("row").filter({ has: page.getByRole("link", { name: csvBatch.title, exact: true }) });
  const compare = batchRow.getByRole("button", { name: /compare duplicates/i });
  await expect(compare).toBeVisible();
  await expect(batchRow.getByRole("button", { name: `Delete import, ${csvBatch.title}` })).toBeVisible();
  await expect(batchRow.getByText("Duplicate confirmed", { exact: true })).toHaveCount(0);
  await compare.hover();
  await expect(compare.getByText("Compare duplicates", { exact: true })).toHaveCSS("opacity", "1");
  await compare.click();
  const reviewDialog = page.getByRole("dialog", { name: `Review ${csvBatch.title}` });
  const comparison = reviewDialog.getByRole("table", { name: "1 field differs" });
  await expect(comparison.getByRole("rowheader", { name: "Imported on Differs" })).toBeVisible();
  await expect(comparison.getByRole("columnheader", { name: "Earlier import" })).toBeVisible();
  await reviewDialog.getByRole("button", { name: "Confirm duplicate", exact: true }).click();
  await page.getByRole("dialog", { name: "Delete this duplicate import?" }).getByRole("button", { name: "Delete import" }).click();
  await reviewDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(csv.getByText("Undone", { exact: true })).toBeVisible();
  await expect(csv.getByRole("link", { name: /view import source/i })).toHaveCount(0);
});

test("uses two action slots for regular receipts and imports and confirms deletion", async ({ page }) => {
  let receiptRemoved = false;
  let importStatus = "Completed";
  await page.route("**/records/receipts?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: historyPage(receiptRemoved ? [pending] : [confirmed, pending], query, "take") });
  });
  await page.route(`**/records/receipts/${confirmed.id}/records?**`, (route) => {
    expect(route.request().method()).toBe("DELETE");
    expect(new URL(route.request().url()).searchParams.get("businessProfileId")).toBe(String(businessProfileId));
    receiptRemoved = true;
    return route.fulfill({ json: { deleted: 2 } });
  });
  await page.route("**/records/csv-imports/batches?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    const sourceRecord = importStatus === "Undone" ? null : { id: csvRecord.id, type: csvRecord.type };
    return route.fulfill({ json: historyPage([{ ...csvBatch, status: importStatus, sourceRecord }], query, "pageSize") });
  });
  await page.route(`**/records/csv-imports/batches/${batchId}/undo`, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: { batchId, records: 2, editedRecords: 0, status: importStatus } });
    }
    expect(route.request().postDataJSON()).toEqual({ includeEdited: false });
    importStatus = "Undone";
    return route.fulfill({ json: { batchId, deleted: 2, kept: 0, status: importStatus } });
  });
  await loginViaUi(page);
  await page.goto("/activity-history?tab=receipts");
  const receiptRow = page.getByRole("row").filter({ has: page.getByText(confirmed.extractedVendor, { exact: true }) });
  const pendingRow = page.getByRole("row").filter({ has: page.getByText(pending.extractedVendor, { exact: true }) });
  const actionWidth = (row: typeof receiptRow) => row.getByRole("cell").last().locator(":scope > div").evaluate((group) => group.getBoundingClientRect().width);
  await expect(receiptRow.getByRole("link", { name: /view receipt source/i })).toBeVisible();
  const normalWidth = await actionWidth(receiptRow);
  expect(await actionWidth(pendingRow)).toBeGreaterThan(normalWidth);

  const deleteReceipt = receiptRow.getByRole("button", { name: `Delete receipt, ${confirmed.extractedVendor}` });
  await deleteReceipt.click();
  const receiptConfirmation = page.getByRole("dialog", { name: "Delete this receipt?" });
  await expect(receiptConfirmation.getByText(/all expenses saved from/i)).toBeVisible();
  await receiptConfirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(receiptRemoved).toBe(false);
  await deleteReceipt.click();
  await receiptConfirmation.getByRole("button", { name: "Delete receipt", exact: true }).click();
  await expect(receiptRow).toHaveCount(0);
  await expect(pendingRow).toBeVisible();

  await page.getByRole("tab", { name: "CSV imports" }).click();
  const importRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: csvBatch.title, exact: true }) });
  await expect(importRow.getByRole("link", { name: /view import source/i })).toBeVisible();
  expect(await actionWidth(importRow)).toBe(normalWidth);
  await importRow.getByRole("button", { name: `Delete import, ${csvBatch.title}` }).click();
  await page.getByRole("dialog", { name: "Delete this import?" }).getByRole("button", { name: "Delete import", exact: true }).click();
  await expect(importRow.getByText("Undone", { exact: true })).toBeVisible();
});

test("edits or deletes a single skipped CSV row from the pencil review", async ({ page }) => {
  const first = { row: 2, reason: "Invalid amount: 41.9136", cells: { date: "2026-10-10", amount: "41.9136", description: "Bookcase", vendor: "", category: "" } };
  const second = { ...first, row: 3, cells: { ...first.cells, amount: "19.999", description: "Chair" } };
  let skippedRows = [first, second];
  const batch = { ...csvBatch, status: "Needs Review" };
  await page.route("**/records/csv-imports/batches?**", (route) => {
    const summary = skippedRows.length === 2 ? "2 invalid amounts" : skippedRows.length === 1 ? "1 invalid amount" : null;
    const review = { summary, possibleDuplicates: 0, largeExpenses: 0, skippedRows: skippedRows.length, duplicateImport: null };
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: historyPage([{ ...batch, review, sourceRecord: null }], query, "pageSize") });
  });
  await page.route(`**/records/csv-imports/batches/${batchId}/review?**`, (route) => route.fulfill({ json: {
    batch, possibleDuplicates: [], possibleDuplicateCount: 0, largeExpenses: [], largeExpenseCount: 0,
    skippedRows, skippedRowsTruncated: false, sourceAvailable: true, duplicateImport: null,
  } }));
  await page.route(`**/records/csv-imports/batches/${batchId}/skipped-rows/2?**`, (route) => {
    expect(route.request().method()).toBe("DELETE");
    expect(new URL(route.request().url()).searchParams.get("businessProfileId")).toBe(String(businessProfileId));
    skippedRows = [second];
    return route.fulfill({ status: 204 });
  });
  await page.route(`**/records/csv-imports/batches/${batchId}/skipped-rows/3/retry`, (route) => {
    expect(route.request().postDataJSON().amount).toBe("20.00");
    skippedRows = [];
    return route.fulfill({ status: 201, json: { duplicate: false } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await loginViaUi(page);
  await page.goto("/records/history?tab=csv");
  const historyRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: csvBatch.title, exact: true }) });
  const reviewButton = historyRow.getByRole("button", { name: `Review rows, ${csvBatch.title}` });
  await reviewButton.click();
  const review = page.getByRole("dialog", { name: `Review ${csvBatch.title}` });
  const editRow = review.getByRole("button", { name: "Edit row 3", exact: true });
  await expect(editRow).toBeVisible();
  await expect(review.getByLabel("Amount", { exact: true })).toHaveCount(0);
  await editRow.click();
  await expect(review.getByLabel("Amount", { exact: true })).toHaveValue("19.999");
  await review.getByRole("button", { name: "Delete row 2", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete row 2 from review?" });
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(review.getByText("Bookcase", { exact: true })).toBeVisible();
  await review.getByRole("button", { name: "Delete row 2", exact: true }).click();
  await confirm.getByRole("button", { name: "Delete row", exact: true }).click();
  await expect(review.getByText("Bookcase", { exact: true })).toHaveCount(0);
  await expect(review.getByText("Chair", { exact: true })).toBeVisible();
  await expect(review.getByText("1 invalid amount", { exact: true })).toBeVisible();
  await review.getByLabel("Amount", { exact: true }).fill("20.00");
  await review.getByRole("button", { name: "Import row", exact: true }).click();
  await expect(review.getByText(/nothing in this import is waiting for review/i)).toBeVisible();
  await review.getByRole("button", { name: "Close", exact: true }).click();
  await expect(historyRow.getByText("Reviewed", { exact: true })).toBeVisible();
  await expect(reviewButton).toHaveCount(0);
  await expect(historyRow.getByRole("cell").last().locator(":scope > div > div")).toHaveCount(2);
});

test("uses Records pagination on both history tabs", async ({ page }) => {
  const receipts = Array.from({ length: 12 }, (_, index) => ({
    ...confirmed, id: 100 + index, extractedVendor: `Receipt vendor ${index + 1}`,
  }));
  let receiptCount = receipts.length;
  const csvImports = Array.from({ length: 26 }, (_, index) => ({
    ...csvBatch, id: 100 + index, title: `Import ${index + 1}.csv`, sourceRecord: null,
  }));
  await page.route("**/records/receipts?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: historyPage(receipts.slice(0, receiptCount), query, "take") });
  });
  await page.route("**/records/csv-imports/batches?**", (route) => {
    const query = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: historyPage(csvImports, query, "pageSize") });
  });
  await loginViaUi(page);
  await page.goto("/activity-history?tab=receipts");

  const receiptsTab = page.getByRole("tabpanel", { name: "Receipts" });
  const receiptRows = receiptsTab.getByRole("row").filter({ has: page.getByRole("rowheader") });
  await expect(receiptRows).toHaveCount(10);
  const receiptPages = receiptsTab.getByRole("navigation", { name: "Pagination" });
  await receiptPages.getByRole("button", { name: "Next page" }).click();
  await expect(receiptRows).toHaveCount(2);
  await expect(receiptsTab.getByText("Receipt vendor 11", { exact: true })).toBeVisible();
  await receiptPages.getByRole("button", { name: "Previous page" }).click();
  await expect(receiptRows).toHaveCount(10);

  await page.getByRole("tab", { name: "CSV imports" }).click();
  const csv = page.getByRole("tabpanel", { name: "CSV imports" });
  const csvRows = csv.getByRole("row").filter({ has: page.getByRole("rowheader") });
  await expect(csvRows).toHaveCount(10);
  const csvPages = csv.getByRole("navigation", { name: "Pagination" });
  await csvPages.getByRole("button", { name: "Last page" }).click();
  await expect(csvRows).toHaveCount(6);
  await expect(csv.getByRole("link", { name: "Import 21.csv", exact: true })).toBeVisible();
  await csv.getByLabel("Rows", { exact: true }).selectOption("25");
  await expect(csvRows).toHaveCount(25);
  await expect(csv.getByRole("link", { name: "Import 1.csv", exact: true })).toBeVisible();

  receiptCount = 10;
  await page.goto("/activity-history?tab=receipts");
  await expect(receiptRows).toHaveCount(10);
  await expect(receiptsTab.getByLabel("Rows", { exact: true })).toBeVisible();
  await expect(receiptPages).toHaveCount(0);
});
