// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BusinessNumbersFields } from "./BusinessFields";
import { EMPTY_DRAFT } from "../lib/businessProfileDraft";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("../lib/api", () => ({ api: { get } }));

const schedulePath = "/business-profiles/41/operating-schedule";
const overridesPath = "/business-profiles/41/operating-overrides";
const weeklySchedule = Array.from({ length: 7 }, (_, index) => ({
  weekday: index + 1,
  isOpen: index < 6,
}));

function renderStartingFigures() {
  render(
    <MemoryRouter>
      <BusinessNumbersFields draft={EMPTY_DRAFT} errors={{}} update={vi.fn()} settings scheduleProfileId={41} />
    </MemoryRouter>,
  );
}

describe("operating days with a schedule", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
    get.mockReset();
  });

  afterEach(() => vi.useRealTimers());

  it("counts the selected business's current-month schedule with closures", async () => {
    get.mockImplementation(async (url: string) => {
      if (url === schedulePath) return { data: weeklySchedule };
      if (url === overridesPath) {
        return {
          data: {
            items: [{ id: 5, businessProfileId: 41, date: "2026-11-02", type: "CLOSED", reason: null }],
            nextCursor: null,
          },
        };
      }
      throw new Error(`unmocked GET ${url}`);
    });

    renderStartingFigures();

    expect(await screen.findByText(/days open in November 2026/)).toHaveTextContent("24 days open in November 2026");
    expect(get).toHaveBeenCalledWith(overridesPath, expect.objectContaining({
      params: { from: "2026-11-01", to: "2026-11-30", pageSize: 31 },
    }));
    expect(screen.queryByLabelText(/^Operating days per month/)).toBeNull();
    expect(screen.getByRole("link", { name: "Edit schedule" })).toHaveAttribute("href", schedulePath);
  });
});
