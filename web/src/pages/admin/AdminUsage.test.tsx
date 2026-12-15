// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "../../context/ThemeContext";
import { AdminUsagePage } from "./AdminUsagePage";

vi.mock("./adminApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adminApi")>()),
  adminApi: {
    geminiUsage: async () => ({
      daily: [
        { date: "2026-12-08", features: [] },
        { date: "2026-12-09", features: [{ feature: "CHAT", inputTokens: 300, outputTokens: 90, thinkingTokens: 60, calls: 3 }] },
      ],
      monthlyByModel: [
        { model: "gemini-2.5-flash-lite", inputTokens: 950, outputTokens: 270, thinkingTokens: 110, calls: 8, estimatedCostCentavos: null },
      ],
      estimatedCostCentavos: null,
    }),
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
    render(<AdminUsagePage />, { wrapper: ThemeProvider });
    const scans = (await screen.findByRole("rowheader", { name: "Receipt scans" })).closest("tr")!;
    expect(within(scans).getByText("29")).toBeInTheDocument();
    expect(within(scans).getByText("₱3.77")).toBeInTheDocument();
    const ai = screen.getByRole("rowheader", { name: "AI credits" }).closest("tr")!;
    expect(within(ai).getByText("₱2–₱4")).toBeInTheDocument();
    expect(screen.getByText(/Nothing recorded this month/)).toBeInTheDocument();
  });

  it("offers the daily chart values in an accessible table", async () => {
    render(<AdminUsagePage />, { wrapper: ThemeProvider });
    const user = userEvent.setup();
    await user.click(await screen.findByText("View daily token table"));
    const table = screen.getByRole("table", { name: "Daily Gemini usage by feature" });
    const chat = within(table).getByRole("cell", { name: "Ask FinSight chat" }).closest("tr")!;
    for (const value of ["300", "90", "60", "3"]) {
      expect(within(chat).getByRole("cell", { name: value })).toBeInTheDocument();
    }
    expect(within(table).getByRole("cell", { name: "No usage recorded" })).toBeInTheDocument();
  });

  it("shows monthly model counts and marks missing prices", async () => {
    render(<AdminUsagePage />, { wrapper: ThemeProvider });
    const model = (await screen.findByRole("rowheader", { name: "gemini-2.5-flash-lite" })).closest("tr")!;
    expect(within(model).getByRole("cell", { name: "950" })).toBeInTheDocument();
    expect(within(model).getByRole("cell", { name: "Price not set" })).toBeInTheDocument();
    expect(screen.getByText("Estimate. Google's bill is the real figure.")).toBeInTheDocument();
  });
});
