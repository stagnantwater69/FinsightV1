import { expect, test } from "@playwright/test";
import { loginViaUi, mockBackendSession, mockSupabaseAuth, TEST_BUSINESS_PROFILE } from "./mocks";

function holdResponse() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { pending, release };
}

test("keeps the navigation visible through workspace, date check, and record loading", async ({ page }) => {
  const business = holdResponse();
  const dateCheck = holdResponse();
  const records = holdResponse();
  await mockSupabaseAuth(page);
  await mockBackendSession(page);
  await page.route("**/business-profiles", async (route) => {
    await business.pending;
    await route.fulfill({ json: [TEST_BUSINESS_PROFILE] });
  });
  await page.route("**/records/future-dated**", async (route) => {
    await dateCheck.pending;
    await route.fulfill({ json: { expenses: [], sales: [], total: 0 } });
  });
  await page.route("**/records/search?**", async (route) => {
    await records.pending;
    await route.fulfill({ json: { items: [], nextCursor: null, totalCount: 0 } });
  });
  await page.route("**/records/flagged/count?**", (route) => route.fulfill({ json: { expenses: 0, sales: 0, total: 0 } }));

  await loginViaUi(page);
  const main = page.getByRole("main");
  const recordsLink = page.getByRole("link", { name: "Records", exact: true }).filter({ visible: true });
  await expect(main.getByRole("status").filter({ hasText: "Preparing your workspace…" })).toBeVisible();
  await expect(recordsLink).toBeVisible();
  business.release();

  await recordsLink.click();
  await expect(main.getByRole("status").filter({ hasText: "Checking record dates…" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "Records", exact: true })).toHaveCount(0);
  await expect(recordsLink).toBeVisible();
  dateCheck.release();

  await expect(main.getByRole("heading", { name: "Records", exact: true })).toBeVisible();
  const loadingRows = main.getByRole("status").filter({ hasText: "Loading records…" });
  await expect(loadingRows).toBeVisible();
  await expect(loadingRows.locator(".skeleton").first()).toBeVisible();
  records.release();
  await expect(loadingRows).toHaveCount(0);
});
