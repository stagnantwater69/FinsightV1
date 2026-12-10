// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AdminSecurityPage } from "./AdminSecurityPage";
import { AdminSystemPage } from "./AdminSystemPage";

const now = new Date().toISOString();

vi.mock("./adminApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adminApi")>()),
  adminApi: {
    system: async () => ({
      database: "ok",
      uptimeSeconds: 120,
      checkedAt: now,
      queues: { queuedReceiptScans: 2, oldestQueuedReceiptScanAgeSeconds: 600 },
      queueWarnings: [{ queue: "receiptScans", label: "Receipt scans", ageSeconds: 600, limitSeconds: 300 }],
      workers: [
        { name: "receipt,csv,analysis,maintenance", startedAt: now, beatAt: now, stale: false },
        { name: "csv", startedAt: now, beatAt: now, stale: true },
      ],
    }),
    admins: async () => [],
    securityEvents: async () => ({
      since: now,
      counts: [
        { event: "login.failed", count: 4 },
        { event: "handoff.failed", count: 0 },
      ],
    }),
  },
}));

describe("admin monitoring", () => {
  it("warns about a late queue and shows which workers are checking in", async () => {
    render(<AdminSystemPage />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Receipt scans: oldest job waiting 10 min, limit 5 min");
    expect(screen.getByText("All lanes").parentElement).toHaveTextContent("Running");
    expect(screen.getByText("csv").parentElement).toHaveTextContent("Not checking in");
  });

  it("shows security event counts for the last 7 days", async () => {
    render(<AdminSecurityPage />);
    const failed = (await screen.findByRole("rowheader", { name: "Failed sign-ins" })).closest("tr")!;
    expect(within(failed).getByText("4")).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "Web-to-app sign-in codes refused" })).toBeInTheDocument();
  });
});
