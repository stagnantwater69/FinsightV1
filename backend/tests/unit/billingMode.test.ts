import { afterEach, describe, expect, it, vi } from "vitest";

describe("Pro billing configuration", () => {
  it("publishes Free and Pro under the existing FREE and PLUS API keys", async () => {
    const { planCatalogue } = await import("../../src/config/plans");
    expect(planCatalogue()).toEqual({
      provisional: false, cycleTimezone: "Asia/Manila", plus: { priceCentavos: 19900, periodDays: 30 },
      limits: {
        FREE: { BUSINESS_PROFILES: 1, RECEIPT_SCAN: 15, AI_CREDIT: 10, CSV_IMPORT: 2 },
        PLUS: { BUSINESS_PROFILES: 3, RECEIPT_SCAN: 100, AI_CREDIT: 35, CSV_IMPORT: 30 },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["production", undefined, "sandbox"],
    ["production", "manual", "manual"],
    ["production", "sandbox", "sandbox"],
    ["development", undefined, "sandbox"],
    ["development", "manual", "manual"],
  ] as const)("sets %s billing with override %s to %s", async (nodeEnv, override, expected) => {
    vi.stubEnv("NODE_ENV", nodeEnv);
    vi.stubEnv("TRUST_PROXY_HOPS", "1");
    vi.stubEnv("PLUS_BILLING_MODE", override);

    const { env } = await import("../../src/config/env");
    expect(env.PLUS_BILLING_MODE).toBe(expected);
  });
});
