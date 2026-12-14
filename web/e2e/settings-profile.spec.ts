/** Mocked-network coverage for the two account and business settings surfaces. */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { SubscriptionSummary } from "../src/lib/types";
import {
  loginViaUi,
  mockBackendSession,
  mockSupabaseAuth,
  skipTour,
  TEST_BUSINESS_PROFILE,
} from "./mocks";

const VISUAL_AUDIT_DIR = process.env.SETTINGS_VISUAL_AUDIT_DIR;

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

async function useTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((value) => {
    window.localStorage.setItem("finsight.theme", value);
    document.documentElement.dataset.theme = value;
  }, theme);
}

async function navigateInApp(page: Page, path: string) {
  await page.evaluate((nextPath) => {
    window.history.pushState({}, "", nextPath);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);
}

async function capture(page: Page, name: string) {
  if (!VISUAL_AUDIT_DIR) return;
  await mkdir(VISUAL_AUDIT_DIR, { recursive: true });
  await page.screenshot({
    path: join(VISUAL_AUDIT_DIR, `${name}.png`),
    fullPage: true,
  });
}

test.beforeEach(async ({ page }) => {
  await skipTour(page);
  await mockSupabaseAuth(page);
  await mockBackendSession(page);
  await page.route("**/business-profiles/*/operating-schedule", (route) => route.fulfill({ json: [] }));
  await loginViaUi(page);
});

test("business profile exposes dirty, cancel, and saved states", async ({
  page,
}) => {
  const patches: Array<Record<string, unknown>> = [];
  await page.route("**/business-profiles/10", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const input = route.request().postDataJSON() as Record<string, unknown>;
    patches.push(input);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...TEST_BUSINESS_PROFILE, ...input }),
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await useTheme(page, "light");

  await expect(
    page.getByRole("heading", { name: "Business profile", exact: true }),
  ).toBeAttached();
  const identity = page.getByRole("region", { name: "Business identity" });
  const figures = page.getByRole("region", { name: "Starting figures" });
  await expect(identity.getByText(TEST_BUSINESS_PROFILE.name, { exact: true })).toBeVisible();
  await expect(identity.getByText("Change logo", { exact: true })).toBeVisible();
  await expect(figures.getByText("₱50,000.00", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recorded financial position" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Business tools" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Manage schedule/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Manage notifications/ })).toHaveCount(0);

  const editIdentity = page.getByRole("button", { name: "Edit business identity" });
  const editFigures = page.getByRole("button", { name: "Edit starting figures" });
  const businessName = page.getByLabel("Business name");
  const operatingDays = page.getByLabel("Operating days per month");
  const cancel = page.getByRole("button", { name: "Cancel", exact: true });
  const save = page.getByRole("button", { name: "Save changes" });
  await expect(businessName).toHaveCount(0);
  await expect(save).toHaveCount(0);

  await editIdentity.click();
  await expect(businessName).toBeFocused();
  await expect(editFigures).toBeDisabled();
  await expect(operatingDays).toHaveCount(0);
  await expect(save).toBeDisabled();
  await capture(page, "business-editing-identity");
  await businessName.fill("Ana's Corner Store");
  await expect(page.getByText("Unsaved changes")).toBeVisible();
  await expect(save).toBeEnabled();

  await cancel.click();
  await expect(businessName).toHaveCount(0);
  await expect(page.getByText(TEST_BUSINESS_PROFILE.name, { exact: true }).first()).toBeVisible();
  expect(patches).toHaveLength(0);

  await editIdentity.click();
  await businessName.fill("Ana's Corner Store");
  await save.click();
  await expect(page.getByText("Business profile updated")).toBeVisible();
  await expect(businessName).toHaveCount(0);
  expect(patches).toHaveLength(1);
  expect(patches[0]).toMatchObject({ name: "Ana's Corner Store", type: TEST_BUSINESS_PROFILE.type });

  await editFigures.click();
  await expect(editIdentity).toBeDisabled();
  await expect(operatingDays).toHaveValue(String(TEST_BUSINESS_PROFILE.operatingDays));
  await operatingDays.fill("24");
  await save.click();
  await expect(operatingDays).toHaveCount(0);
  await expect(figures.getByText("24 days a month", { exact: true })).toBeVisible();
  expect(patches).toHaveLength(2);
  expect(patches[1]).toMatchObject({ availableFunds: 50_000, expectedMonthlyExpenses: 20_000, operatingDays: 24 });
  await expectNoHorizontalOverflow(page);
});

test("creates a business with the deployed form's starting figures", async ({ page }) => {
  const creates: Array<Record<string, unknown>> = [];
  await page.route("**/business-profiles", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const input = route.request().postDataJSON() as Record<string, unknown>;
    creates.push(input);
    await route.fulfill({ status: 201, json: { ...TEST_BUSINESS_PROFILE, ...input, id: 11 } });
  });

  await page.goto("/business-profiles/new");
  await page.getByLabel("Business name").fill("Bayview store");
  await page.getByRole("combobox", { name: /^Business type/ }).selectOption("Retail store");
  await page.getByLabel(/^Opening balance/).fill("15000");
  await page.getByLabel(/^Starting monthly expense estimate/).fill("22000");
  await page.getByLabel("Operating days per month").fill("25");
  await page.getByRole("button", { name: "Create business" }).click();

  await expect(page).toHaveURL(/\/business-profiles$/);
  expect(creates).toEqual([{
    name: "Bayview store",
    type: "Retail store",
    operatingDays: 25,
    availableFunds: 15000,
    expectedMonthlyExpenses: 22000,
    largeExpenseThresholdPercent: 20,
  }]);
});

test("business and personal profile layouts reflow in light and dark themes", async ({
  page,
}) => {
  const allowances = { RECEIPT_SCAN: 20, AI_CREDIT: 10, CSV_IMPORT: 5, BUSINESS_PROFILES: 2 };
  await page.route("**/subscription", (route) => route.fulfill({
    json: {
      plan: "FREE", billingMode: "manual", isSimulated: false, unlimited: false,
      startsAt: null, endsAt: null, lapsedAt: null,
      cycle: { start: "2026-12-01T00:00:00+08:00", resetsAt: "2027-01-01T00:00:00+08:00" },
      features: [], businessProfiles: { used: 1, limit: allowances.BUSINESS_PROFILES },
      catalogue: {
        provisional: false, cycleTimezone: "Asia/Manila", plus: { priceCentavos: 9900, periodDays: 30 },
        limits: { FREE: allowances, PLUS: allowances },
      },
      payments: [], paymentAccounts: { GOTYME: null, MAYA: null }, paymentQr: { GOTYME: null, MAYA: null },
    } satisfies SubscriptionSummary,
  }));
  await page.route("**/auth/password", (route) => route.fulfill({ json: { hasPassword: true } }));

  const surfaces = [
    {
      path: "/business-profiles",
      slug: "business",
      heading: "Business profile",
      assertActions: async () => {
        await expect(
          page.getByRole("button", { name: "Edit starting figures" }),
        ).toBeVisible();
      },
    },
    {
      path: "/profile",
      slug: "personal",
      heading: "My profile",
      assertActions: async () => {
        await expect(
          page.locator("button", { hasText: "Change photo" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Edit profile" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Change password" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Log out on all devices" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Delete account" }),
        ).toHaveCount(0);
      },
    },
  ] as const;

  for (const surface of surfaces) {
    for (const theme of ["light", "dark"] as const) {
      await useTheme(page, theme);
      for (const viewport of [
        { label: "desktop", width: 1440, height: 900 },
        { label: "mobile", width: 390, height: 844 },
      ]) {
        await page.setViewportSize(viewport);
        await navigateInApp(page, surface.path);
        await expect(
          page.getByRole("heading", {
            name: surface.heading,
            exact: true,
          }),
        ).toBeAttached();
        await surface.assertActions();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expectNoHorizontalOverflow(page);
        await page.evaluate(() => window.scrollTo(0, 0));
        await capture(
          page,
          `${surface.slug}-${theme}-${viewport.label}`,
        );
      }
    }
  }
});
