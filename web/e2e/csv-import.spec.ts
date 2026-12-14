/** Mocked-network coverage for upload, mapping review, and explicit import. */
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { chooseUpload, loginViaUi, mockBackendSession, mockSupabaseAuth } from "./mocks";

async function expectNoHorizontalOverflow(page: Page, state: string) {
  for (const width of [200, 390, 1024, 1440, 1900]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `${state} should fit a ${width}px viewport`,
    ).toBe(true);
  }
}

async function expectUploadSizedToViewport(page: Page) {
  for (const viewport of [
    { width: 1440, height: 900, minimumFormWidth: 1000 },
    { width: 1900, height: 969, minimumFormWidth: 1120 },
  ]) {
    await page.setViewportSize(viewport);
    const main = await page.locator("#main-content").boundingBox();
    const uploadForm = await page.locator("form:has(#csv-file)").boundingBox();
    const pageHeading = await page
      .getByRole("heading", { name: "Import CSV", exact: true })
      .boundingBox();

    expect(main).not.toBeNull();
    expect(uploadForm).not.toBeNull();
    expect(pageHeading).not.toBeNull();
    // The workspace lines up with the page heading on the left, like the other pages.
    expect(
      Math.abs(uploadForm!.x - pageHeading!.x),
      `Upload workspace should start at the page heading at ${viewport.width}px`,
    ).toBeLessThanOrEqual(2);
    expect(
      uploadForm!.x + uploadForm!.width,
      `Upload workspace should stay inside the page at ${viewport.width}px`,
    ).toBeLessThanOrEqual(main!.x + main!.width);
    expect(
      uploadForm!.width,
      `Upload workspace should use the available width at ${viewport.width}px`,
    ).toBeGreaterThanOrEqual(viewport.minimumFormWidth);
  }
}

async function expectSelectedUploadToFitDesktop(page: Page) {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1900, height: 969 },
  ]) {
    await page.setViewportSize(viewport);
    const uploadForm = await page.locator("form:has(#csv-file)").boundingBox();
    expect(uploadForm).not.toBeNull();
    expect(
      uploadForm!.y + uploadForm!.height,
      `Selected-file workflow should fit a ${viewport.width}x${viewport.height} viewport`,
    ).toBeLessThanOrEqual(viewport.height);
  }
}

async function captureVisualAudit(page: Page, testInfo: TestInfo, stage: string, includeDark = false) {
  if (!process.env.CSV_VISUAL_AUDIT) return;
  const themes = includeDark ? ["light", "dark"] : ["light"];
  const viewports = stage === "upload"
    ? [{ width: 1900, height: 969 }, { width: 1440, height: 900 }, { width: 390, height: 900 }]
    : [{ width: 1440, height: 900 }, { width: 390, height: 900 }];
  for (const theme of themes) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.screenshot({ path: testInfo.outputPath(`csv-${stage}-${theme}-${viewport.width}.png`), fullPage: true });
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await page.setViewportSize({ width: 1440, height: 900 });
}

test.beforeEach(async ({ page }) => {
  await mockSupabaseAuth(page);
  await mockBackendSession(page);
  await loginViaUi(page);
});

test("keeps the uploaded file and edited mapping through review and confirms only after explicit import", async ({ page }, testInfo) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  // Only errors raised on the import screen count. The test navigates here
  // from the profile picker that beforeEach left open, and leaving it cancels
  // that page's in-flight requests; WebKit and Firefox report each cancelled
  // load as an error, which says nothing about the import.
  const onImportScreen = () => new URL(page.url()).pathname.startsWith("/records/csv-imports");
  // Firefox logs a request the reload cancelled as a CORS failure with no status.
  const cancelledLoad = (text: string) => text.includes("CORS request did not succeed") && text.includes("Status code: (null)");
  page.on("console", (message) => {
    if (message.type() === "error" && onImportScreen() && !cancelledLoad(message.text())) consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    if (onImportScreen()) pageErrors.push(error.message);
  });

  let previewRequests = 0;
  let fileUploadRequests = 0;
  const csvFileName = "september-expenses-from-the-main-store-and-all-market-stalls-with-adjustments.csv";
  await page.route("**/records/csv-imports/preview", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    previewRequests += 1;
    if (((await route.request().headerValue("content-type")) ?? "").includes("multipart/form-data")) {
      fileUploadRequests += 1;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        stagedUploadId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        headers: ["Date", "Description", "Category", "Amount", "Gross Total"],
        suggestedMapping: { date: "Date", description: "Description", category: "Category", amount: "Amount" },
        previewRows: [
          { Date: "2026-08-01", Description: "Rice sacks", Category: "Inventory", Amount: "850.50", "Gross Total": "850.50" },
          { Date: "2026-08-02", Description: "Electric bill", Category: "Utilities", Amount: "3200", "Gross Total": "3200" },
        ],
        totalRows: 2,
        detectedTypeColumn: null,
        columnsWithNegatives: [],
        validation: {
          validRows: 2,
          invalidRows: 0,
          skipped: [],
          skippedTruncated: false,
          possibleDuplicateRows: 0,
        },
      }),
    });
  });

  let confirmRequests = 0;
  let confirmedBody: Record<string, unknown> = {};
  await page.route("**/records/csv-imports/confirm", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    confirmRequests += 1;
    confirmedBody = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        batchId: 999,
        title: "August expenses",
        status: "COMPLETE",
        totalRows: 2,
        imported: 2,
        skipped: [],
        flagged: 0,
        largeExpenseFlagged: 0,
        importedExpenses: 2,
        importedSales: 0,
        uncategorised: 0,
      }),
    });
  });

  await page.goto("/records/csv-imports/new");
  await expect(page.getByRole("heading", { name: "Import CSV", exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, "Upload");
  await expectUploadSizedToViewport(page);

  const sampleLink = page.getByRole("link", { name: "Download example CSV" });
  await expect(sampleLink).toHaveAttribute("href", "/sample-import.csv");
  const downloadPromise = page.waitForEvent("download");
  await sampleLink.click();
  const sampleDownload = await downloadPromise;
  expect(sampleDownload.suggestedFilename()).toBe("sample-import.csv");

  await chooseUpload(page, "Choose CSV file", {
    name: csvFileName,
    mimeType: "text/csv",
    buffer: Buffer.from("Date,Description,Category,Amount\n2026-08-01,Rice sacks,Inventory,850.50\n"),
  });
  await expect(page.getByText(csvFileName, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove file" }).click();
  await expect(page.getByText(csvFileName, { exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Upload and review" })).toBeDisabled();

  await chooseUpload(page, "Choose CSV file", {
    name: csvFileName,
    mimeType: "text/csv",
    buffer: Buffer.from("Date,Description,Category,Amount\n2026-08-01,Rice sacks,Inventory,850.50\n"),
  });
  await expect(page.getByText(csvFileName, { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, "Selected CSV upload with a long filename");
  await expectSelectedUploadToFitDesktop(page);
  await captureVisualAudit(page, testInfo, "upload", true);
  await page.getByRole("button", { name: "Upload and review" }).click();

  await expect(page.getByRole("heading", { name: "Review import" })).toBeVisible();
  // Every column matched, so the panel starts closed; open it to fix a wrong match.
  await expect(page.getByLabel("Date", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Change columns" }).click();
  await expect(page.getByLabel("Date", { exact: true })).toHaveValue("Date");
  await expect(page.getByLabel("Description", { exact: true })).toHaveValue("Description");
  await expect(page.getByLabel("Category (optional)")).toHaveValue("Category");
  await expect(page.getByLabel("Amount", { exact: true })).toHaveValue("Amount");
  await page.getByLabel("Amount", { exact: true }).selectOption("Gross Total");
  await expect(page.getByLabel("Amount", { exact: true })).toHaveValue("Gross Total");
  await expect(page.getByText(csvFileName, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Import 2 rows", exact: true })).toBeEnabled();
  await expectNoHorizontalOverflow(page, "Review import");
  await captureVisualAudit(page, testInfo, "review", true);
  expect(previewRequests).toBeGreaterThanOrEqual(2);
  expect(fileUploadRequests).toBe(1);
  expect(confirmRequests).toBe(0);
  await page.getByRole("button", { name: "Import 2 rows", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
  await expect(page.getByText("2 records imported")).toBeVisible();
  expect(confirmRequests).toBe(1);
  expect(confirmedBody.recordType).toBe("expense");
  expect(confirmedBody.idempotencyKey).toEqual(expect.any(String));
  expect(confirmedBody.stagedUploadId).toBe("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
  expect(confirmedBody.columnMapping).toMatchObject({ amount: "Gross Total" });
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("reviews skipped and duplicate rows before importing and keeps result details optional", async ({ page }, testInfo) => {
  const preview = {
    stagedUploadId: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
    headers: ["Date", "Description", "Category", "Amount"],
    suggestedMapping: { date: "Date", description: "Description", category: "Category", amount: "Amount" },
    previewRows: [{ Date: "2026-09-01", Description: "Paper supplies", Category: "Inventory", Amount: "500" }],
    totalRows: 3, dateFormatAmbiguous: false, detectedDateFormat: "iso",
    validation: { validRows: 2, invalidRows: 1, skipped: [{ row: 4, reason: "Invalid amount" }], skippedTruncated: false, possibleDuplicateRows: 1, duplicateRows: [3] },
  };
  await page.route("**/records/csv-imports/preview", async (route) => { await route.fulfill({ json: preview }); });
  let confirms = 0;
  await page.route("**/records/csv-imports/confirm", async (route) => {
    confirms += 1;
    await route.fulfill({ json: { batchId: 800, title: "September expenses", status: "COMPLETE", totalRows: 3, imported: 2, skipped: [{ row: 4, reason: "Invalid amount" }], flagged: 1, largeExpenseFlagged: 0 } });
  });
  await page.goto("/records/csv-imports/new");
  await chooseUpload(page, "Choose CSV file", { name: "expenses.csv", mimeType: "text/csv", buffer: Buffer.from("Date,Description,Category,Amount\n2026-09-01,Paper supplies,Inventory,500\n") });
  await page.getByRole("button", { name: "Upload and review", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Review import" })).toBeVisible();
  await expect(page.getByText("Ready", { exact: true }).locator("..").getByText("2", { exact: true })).toBeVisible();
  await expect(page.getByText("Skipped", { exact: true }).locator("..").getByText("1", { exact: true })).toBeVisible();
  await expect(page.getByText("Possible duplicates", { exact: true }).locator("..").getByText("1", { exact: true })).toBeVisible();
  expect(confirms).toBe(0);
  await expect(page.getByText("Row 4: Invalid amount")).toBeHidden();
  await page.getByRole("button", { name: "Import 2 rows", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
  expect(confirms).toBe(1);
  await expect(page.getByText("Row 4: Invalid amount")).toBeHidden();
  await expect(page.getByRole("link", { name: "Review", exact: true })).toBeVisible();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`csv-result-${theme}-${width}.png`), fullPage: true });
    }
  }
  await page.getByRole("button", { name: "Show more", exact: true }).click();
  await expect(page.getByText("Row 4: Invalid amount")).toBeVisible();
  await page.getByRole("button", { name: "Show less", exact: true }).click();
  await expect(page.getByText("Row 4: Invalid amount")).toBeHidden();
});

test("a terminal import failure reports saved rows and directs recovery to the batch", async ({ page }, testInfo) => {
  await page.route("**/records/csv-imports/preview", async (route) => {
    await route.fulfill({ json: {
      stagedUploadId: "cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa",
      headers: ["Date", "Description", "Category", "Amount"],
      suggestedMapping: { date: "Date", description: "Description", category: "Category", amount: "Amount" },
      previewRows: [{ Date: "2026-09-01", Description: "Paper", Category: "Inventory", Amount: "500" }],
      totalRows: 1000, dateFormatAmbiguous: false,
      validation: { validRows: 1000, invalidRows: 0, skipped: [], skippedTruncated: false },
    } });
  });
  let confirms = 0;
  await page.route("**/records/csv-imports/confirm", async (route) => {
    confirms += 1;
    await route.fulfill({ status: 202, json: { batchId: 801, title: "September expenses", status: "Pending Review", processingStatus: "PENDING", totalRows: 1000, imported: 0, skipped: [], flagged: 0 } });
  });
  await page.route("**/records/csv-imports/batches/801/status", async (route) => {
    await route.fulfill({ json: { batchId: 801, status: "Pending Review", processingStatus: "FAILED", totalRows: 1000, processedRows: 400, importedRows: 380, skippedRows: 20, flaggedRows: 0, failureStage: "insert", resultSummary: { skipped: [{ row: 4, reason: "Invalid amount" }], skippedTruncated: true } } });
  });
  await page.goto("/records/csv-imports/new");
  await chooseUpload(page, "Choose CSV file", { name: "expenses.csv", mimeType: "text/csv", buffer: Buffer.from("Date,Description,Category,Amount\n2026-09-01,Paper,Inventory,500\n") });
  await page.getByRole("button", { name: "Upload and review", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Review import" })).toBeVisible();
  await page.getByRole("button", { name: "Import 1,000 rows", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Import stopped" })).toBeVisible();
  await expect(page.getByText("380", { exact: true })).toBeVisible();
  await expect(page.getByText("20", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Review saved records" })).toHaveAttribute("href", "/records?source=CSV_UPLOAD&importBatchId=801");
  await expect(page.getByRole("button", { name: /^Import/ })).toHaveCount(0);
  expect(confirms).toBe(1);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.screenshot({ path: testInfo.outputPath("csv-stopped-390.png"), fullPage: true });
});
