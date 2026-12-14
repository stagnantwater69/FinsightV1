import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  budgetAlertPreference: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  cSVImportBatch: { findFirst: vi.fn() },
  budgetAlertEvent: { createManyAndReturn: vi.fn() },
  notification: { createMany: vi.fn() },
  $transaction: vi.fn(),
}));
const getBudget = vi.hoisted(() => vi.fn());
const warn = vi.hoisted(() => vi.fn());

vi.mock("../../src/config/prisma", () => ({ prisma: db }));
vi.mock("../../src/config/logger", () => ({ logger: { warn } }));
vi.mock("../../src/services/budgetData.service", () => ({ getBudget }));
vi.mock("../../src/services/notification.service", () => ({ NOTIFICATION_TYPES: { BUDGET_TARGET: "Budget Target" } }));

import { checkDailyBudgetAlerts, evaluateBudgetAlerts } from "../../src/services/budgetAlerts.service";

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(work => work(db));
  db.budgetAlertPreference.findFirst.mockResolvedValue({
    thresholds: [75, 90], categories: false, forecast: false, bills: false, updatedAt: new Date(),
  });
  db.budgetAlertPreference.updateMany.mockResolvedValue({ count: 1 });
  db.budgetAlertEvent.createManyAndReturn.mockResolvedValue([{ scope: "total", rule: "usage:90" }]);
  getBudget.mockResolvedValue({
    month: "2026-12", asOf: "2026-12-02", total: { spent: 95, budget: 100, projected: 100 },
  });
});

describe("budget alert worker", () => {
  it("uses each business's local midnight when deciding whether to run", async () => {
    const row = { userId: 5, lastCheckedDate: new Date("2026-12-01") };
    db.budgetAlertPreference.findMany.mockResolvedValue([
      { ...row, businessProfileId: 10, businessProfile: { timezone: "Asia/Manila" } },
      { ...row, businessProfileId: 11, businessProfile: { timezone: "UTC" } },
    ]);
    await checkDailyBudgetAlerts(new Date("2026-12-01T16:00:00Z"));
    expect(getBudget).toHaveBeenCalledExactlyOnceWith(5, 10);
    expect(db.notification.createMany).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ userId: 5, businessProfileId: 10, message: expect.stringContaining("90%") }),
    ] });
  });

  it("skips processing CSV chunks and muted preferences", async () => {
    db.cSVImportBatch.findFirst.mockResolvedValueOnce({ id: 1 });
    await evaluateBudgetAlerts(5, 10);
    db.budgetAlertPreference.findFirst.mockResolvedValueOnce(null);
    await evaluateBudgetAlerts(5, 10);
    expect(getBudget).not.toHaveBeenCalled();
  });

  it("checks for concurrent preference edits before claiming events", async () => {
    db.budgetAlertPreference.updateMany.mockResolvedValueOnce({ count: 0 });
    await evaluateBudgetAlerts(5, 10);
    expect(db.budgetAlertEvent.createManyAndReturn).not.toHaveBeenCalled();
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });

  it("does not send a notification for already claimed events", async () => {
    db.budgetAlertEvent.createManyAndReturn.mockResolvedValueOnce([]);
    await evaluateBudgetAlerts(5, 10);
    expect(db.budgetAlertEvent.createManyAndReturn).toHaveBeenCalledOnce();
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });

  it("keeps financial details out of logs and does not fail the original write", async () => {
    db.notification.createMany.mockRejectedValueOnce(new Error("sensitive merchant details"));
    await expect(evaluateBudgetAlerts(5, 10)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith({ businessProfileId: 10 }, "budget alert evaluation failed");
  });
});
