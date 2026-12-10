// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AdminUsagePage } from "./AdminUsagePage";

vi.mock("./adminApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adminApi")>()),
  adminApi: {
    usage: async () => ({
      cycle: { start: "2026-12-01", resetsAt: "2026-12-31T16:00:00.000Z", timezone: "Asia/Manila" },
      features: [
        { feature: "RECEIPT_SCAN", used: 29, reserved: 1, ownersAtLimit: 1, estimate: { lowCentavos: 377, highCentavos: 377 } },
        { feature: "AI_CREDIT", used: 4, reserved: 0, ownersAtLimit: 0, estimate: { lowCentavos: 200, highCentavos: 400 } },
        { feature: "CSV_IMPORT", used: 0, reserved: 0, ownersAtLimit: 0, estimate: null },
      ],
      providerBudgets: [],
    }),
  },
}));

describe("admin usage page", () => {
  it("shows this month's totals with estimates as ranges, and says when no budget is recorded", async () => {
    render(<AdminUsagePage />);
    const scans = (await screen.findByRole("rowheader", { name: "Receipt scans" })).closest("tr")!;
    expect(within(scans).getByText("29")).toBeInTheDocument();
    expect(within(scans).getByText("₱3.77")).toBeInTheDocument();
    const ai = screen.getByRole("rowheader", { name: "AI credits" }).closest("tr")!;
    expect(within(ai).getByText("₱2–₱4")).toBeInTheDocument();
    expect(screen.getByText(/Nothing recorded this month/)).toBeInTheDocument();
  });
});
