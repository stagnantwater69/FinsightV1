/** Mocked-network coverage for the two account and business settings surfaces. */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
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

  // Visually hidden from lg up (the breadcrumb names the page); still the h1.
  await expect(
    page.getByRole("heading", { name: "Business profile", exact: true }),
  ).toBeAttached();
  await expect(
    page.getByRole("heading", { name: "Business identity" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Starting figures" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Business tools" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Recorded financial position" }),
  ).toBeVisible();
  await expect(page.getByText("Used for your Recovery Target.", { exact: true })).toBeVisible();
  await expect(page.locator("button", { hasText: "Change logo" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Manage schedule/ })).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Manage notifications/ }),
  ).toBeVisible();

  const editIdentity = page.getByRole("button", { name: "Edit business identity" });
  const businessName = page.getByLabel("Business name");
  const cancel = page.getByRole("button", { name: "Cancel", exact: true });
  const save = page.getByRole("button", { name: "Save changes" });
  await expect(businessName).toHaveCount(0);
  await expect(save).toHaveCount(0);

  await editIdentity.click();
  await expect(businessName).toBeFocused();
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
  expect(patches[0]).toMatchObject({ name: "Ana's Corner Store" });
  await expectNoHorizontalOverflow(page);
});

test("business and personal profile layouts reflow in light and dark themes", async ({
  page,
}) => {
  const surfaces = [
    {
      path: "/business-profiles",
      slug: "business",
      heading: "Business profile",
      assertActions: async () => {
        await expect(
          page.locator("button", { hasText: "Change logo" }),
        ).toBeVisible();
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
