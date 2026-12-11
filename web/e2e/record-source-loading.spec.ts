import { expect, test } from "@playwright/test";
import { loginViaUi, mockBackendSession, mockSupabaseAuth } from "./mocks";

const record = {
  id: 1, type: "expense", businessProfileId: 10, categoryId: 100, date: "2026-10-17", amount: 85,
  description: "Market purchase", reviewStatus: "Reviewed", duplicateStatus: "Not Checked",
};
const receiptPhotoUrl = "https://storage.example.test/saved-receipt.svg";

function holdResponse() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { pending, release };
}

test.describe("loading Source details from Records", () => {
  for (const kind of ["receipt", "csv"] as const) {
    test(`shows the ${kind} layout while its details load`, async ({ page }) => {
      const receipt = kind === "receipt";
      const row = receipt ? { ...record, source: "RECEIPT_SCAN", receiptScanId: 30 } : { ...record, source: "CSV_UPLOAD", importBatchId: 30 };
      const title = receipt ? "Market vendor" : "market-import.csv";
      const summary = holdResponse();
      const contents = holdResponse();
      const photo = holdResponse();
      const viewer = holdResponse();
      let summaryRequested = false;
      await mockSupabaseAuth(page);
      await mockBackendSession(page);
      await page.route(/\/(?:src\/components\/SourceDetails\.tsx|assets\/SourceDetails-[^/]+\.js)(?:\?|$)/, async (route) => {
        await viewer.pending;
        await route.continue();
      });
      await page.route("**/records/flagged/count?**", (route) => route.fulfill({ json: { expenses: 0, sales: 0, total: 0 } }));
      await page.route("**/records/search?**", async (route) => {
        if (new URL(route.request().url()).searchParams.has("importBatchId")) await contents.pending;
        await route.fulfill({ json: { items: [row], totalCount: 1, nextCursor: null } });
      });
      await page.route("**/records/source?**", async (route) => {
        summaryRequested = true;
        await summary.pending;
        await route.fulfill({ json: {
          kind: receipt ? "receipt_scan" : "csv_import", sourceId: 30, title, selectedRecord: row, records: [], nextCursor: null,
          files: receipt ? [{ label: "Receipt page 1", url: receiptPhotoUrl }] : [],
          selectedPosition: 0,
          csvSummary: receipt ? undefined : { totalRows: 1, firstDate: row.date, lastDate: row.date, mixedTypes: false, categories: [{ id: 100, name: "Inventory" }] },
        } });
      });
      await page.route("**/records/expenses/1", async (route) => {
        await contents.pending;
        await route.fulfill({ json: {
          ...row, vendor: title, origin: { kind: "receipt_scan", scanId: 30, siblings: [], items: [
            { id: 1, lineNumber: 1, name: "Paper bags", quantity: 1, amount: 85, categoryName: "Inventory" },
          ] },
        } });
      });
      await page.route(receiptPhotoUrl, async (route) => {
        await photo.pending;
        await route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="160"><rect width="80" height="160" fill="white"/></svg>' });
      });

      if (!receipt) await page.emulateMedia({ reducedMotion: "reduce" });
      await loginViaUi(page);
      await page.goto("/records");
      const sourceLink = page.getByRole("link", { name: `${receipt ? "Receipt scan" : "CSV upload"} for ${row.description}` }).filter({ visible: true });
      await sourceLink.click();
      await expect(page).toHaveURL(/\/records\/source\/10\/expense\/1/);
      const source = page.getByRole("region", { name: "Source details" });
      const opening = source.getByRole("status").filter({ hasText: receipt ? "Loading receipt details…" : "Loading CSV details…" });
      await expect(opening).toBeVisible();
      await expect(opening.locator(".skeleton").first()).toBeVisible();
      if (receipt) {
        await expect.poll(() => opening.evaluate((element) => element.getAnimations({ subtree: true })
          .some((animation) => animation instanceof CSSAnimation && animation.animationName === "shimmer"))).toBe(true);
      } else {
        await expect(opening).toHaveCSS("animation-name", "none");
      }

      expect(summaryRequested).toBe(false);
      viewer.release();
      await expect.poll(() => summaryRequested).toBe(true);
      await expect(opening).toBeVisible();
      summary.release();
      await expect(source.getByRole("heading", { name: title })).toBeVisible();
      await expect(opening).toHaveCount(0);
      const pendingRows = source.getByRole("status").filter({ hasText: receipt ? "Loading receipt items…" : "Loading imported rows…" });
      await expect(pendingRows).toBeAttached();
      const photoStatus = source.getByRole("status").filter({ hasText: "Loading receipt photo…" });
      if (receipt) await expect(photoStatus).toBeVisible();

      contents.release();
      await expect(source.getByRole("rowheader", { name: receipt ? "Paper bags" : /Market purchase/ })).toBeVisible();
      await expect(pendingRows).toHaveCount(0);
      if (receipt) {
        photo.release();
        await expect(photoStatus).toHaveCount(0);
        await expect(source.getByRole("img", { name: "Receipt page 1", exact: true })).toBeVisible();
      }
    });
  }
});
