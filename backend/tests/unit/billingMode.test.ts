import { afterEach, describe, expect, it, vi } from "vitest";

describe("Plus billing configuration", () => {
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
