import type { BusinessProfile } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { groundAnswer } from "../../src/services/aiAnswer.service";
import { buildModuleContext } from "../../src/services/aiContext.service";

const read = vi.hoisted(() => vi.fn());
vi.mock("../../src/config/prisma", () => ({ prisma: {} }));
vi.mock("../../src/services/recoveryTarget.service", () => ({ getRecoveryTarget: read }));
vi.mock("../../src/lib/dates", async (original) => ({
  ...(await original<typeof import("../../src/lib/dates")>()),
  resolveBusinessToday: () => new Date("2026-12-05T00:00:00Z"),
}));

const profile = { id: 9, timezone: "Asia/Manila" } as BusinessProfile;
const question = "Explain my recovery target for this month. Which costs affect it, and what records should I check?";
const data = {
  month: "2026-12", asOf: "2026-12-05", basis: { expenseRecords: 4, salesRecords: 2 },
  status: "below_target", target: 50000, remaining: 17500, sales: 32500, progress: 65,
  estimatedProfit: -10500, marginBasis: "this_month", marginPercent: 60, marginWarning: null,
  costs: { variable: 13000, fixed: 30000, recordedFixed: 28000, expectedBills: 2000 },
  excluded: { amount: 60000, count: 1 }, pending: { amount: 0, count: 0 }, reviewReasons: [],
  history: [{ month: "2026-11", status: "needs_review", sales: 90000, target: 20000 }],
};

describe("Ask FinSight monthly recovery", () => {
  beforeEach(() => { read.mockReset().mockResolvedValue(data); });

  it("uses only current business recovery facts, independent of the dashboard period and lookup planner", async () => {
    const planLookups = vi.fn();
    const built = await buildModuleContext(4, profile, "Dashboard", question, undefined, {
      pagePeriod: { kind: "month", month: "2025-06" }, planLookups,
    });
    expect(read).toHaveBeenCalledWith(4, 9, 3);
    expect(planLookups).not.toHaveBeenCalled();
    expect(built.basis).toEqual({ ...data.basis, from: "2026-12-01", to: data.asOf });
    expect(built.context).not.toMatch(/budget|operating day|daily|2025-06/i);
    const reply = await groundAnswer(async () => ({ provider: "gemini", answer: "costs,excluded" }), { ...built, question });
    for (const figure of ["50,000", "17,500", "13,000", "30,000", "60,000"]) expect(reply.answer).toContain(figure);
    expect(reply.metadata.actions).toContainEqual(expect.objectContaining({ kind: "open-records", dateFrom: "2026-12-01" }));
  });

  it.each(["needs_review", "no_positive_margin", "insufficient_data", "no_fixed_costs"])(
    "a model cannot claim success, prescribe cuts or invent figures for %s", async (status) => {
      read.mockResolvedValue({ ...data, status, target: null, remaining: null, marginPercent: -5,
        reviewReasons: ["Review the purchase date."] });
      const built = await buildModuleContext(4, profile, "Dashboard", "Did I break even?");
      const reply = await groundAnswer(async () => ({ provider: "openrouter", answer: "You exceeded your target! Cut PHP 999.99." }), { ...built, question });
      expect(reply.answer).toContain("Review the purchase date.");
      expect(reply.answer).not.toMatch(/exceeded|reached|cut|999|17,500/i);
    },
  );

  it("labels last month's margin as provisional and never reuses it as a current verdict", async () => {
    read.mockResolvedValue({ ...data, status: "needs_review", marginBasis: "previous_month", marginBasisMonth: "2026-11", sales: 0 });
    const built = await buildModuleContext(4, profile, "Dashboard", "How much do I need to sell to break even?");
    expect(built.context).toMatch(/estimate/i);
    expect(built.context).toContain("2026-11");
    expect(built.context).not.toContain("17,500");
  });

  it("never substitutes today's result for an incomplete historical month", async () => {
    const built = await buildModuleContext(4, profile, "Dashboard", "Did I break even last month?");
    expect(built.context).toContain("can't confirm");
    expect(built.context).not.toMatch(/50,000|20,000|covered/);
    expect(built.basis).toBeNull();
    expect(built.actions).toEqual([]);
  });

  it("requests the exact historical month even outside the default trends window", async () => {
    read.mockResolvedValue({ ...data, history: [{ month: "2025-02", status: "reached", sales: 42000, target: 41000 }] });
    const built = await buildModuleContext(4, profile, "Dashboard", "Did I break even in February 2025?");
    expect(read).toHaveBeenCalledWith(4, 9, { startMonth: "2025-02", endMonth: "2025-02" });
    expect(built.context).toContain("41,000");
    expect(built.context).not.toContain("50,000");
  });

  it("does not publish a rounded 100% while any sales gap remains", async () => {
    read.mockResolvedValue({ ...data, sales: 49999.99, remaining: 0.01, progress: 100 });
    const built = await buildModuleContext(4, profile, "Dashboard", question);
    expect(built.context).toContain("0.01 more");
    expect(built.context).not.toContain("100%");
  });
});
