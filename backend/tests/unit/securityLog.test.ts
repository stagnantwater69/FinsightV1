import { beforeEach, describe, expect, it, vi } from "vitest";

const { info, warn, create } = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  create: vi.fn(),
}));

vi.mock("../../src/config/prisma", () => ({
  prisma: { securityEventRecord: { create } },
}));

vi.mock("../../src/config/logger", () => ({
  logger: { info, warn },
}));

import { securityEvent } from "../../src/lib/securityLog";

beforeEach(() => {
  info.mockReset();
  warn.mockReset();
  create.mockReset();
  create.mockResolvedValue({});
});

describe("security event counts", () => {
  it("stores only the event name and user id of an allowlisted event", async () => {
    securityEvent("login.failed", { userId: 7, email: "a@example.com", ip: "203.0.113.9" });
    await vi.waitFor(() => expect(create).toHaveBeenCalledWith({ data: { event: "login.failed", userId: 7 } }));
  });

  it("skips events the Security page does not count", async () => {
    securityEvent("login.succeeded", { userId: 7 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(create).not.toHaveBeenCalled();
  });

  it("never throws when the write fails", async () => {
    create.mockRejectedValue(new Error("database down"));
    expect(() => securityEvent("handoff.failed")).not.toThrow();
    await vi.waitFor(() => expect(create).toHaveBeenCalledWith({ data: { event: "handoff.failed", userId: null } }));
  });
});

describe("securityEvent severity", () => {
  it.each([
    "login.failed",
    "recovery.delivery_failed",
    "sessions.revoke_failed",
    "account.deletion_failed",
  ] as const)("logs %s at warning level", (event) => {
    securityEvent(event, { userId: 7 });

    expect(warn).toHaveBeenCalledWith(
      { securityEvent: event, userId: 7 },
      `security: ${event}`,
    );
    expect(info).not.toHaveBeenCalled();
  });

  it("keeps successful revocation informational", () => {
    securityEvent("sessions.revoked", { userId: 7 });

    expect(info).toHaveBeenCalledWith(
      { securityEvent: "sessions.revoked", userId: 7 },
      "security: sessions.revoked",
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
