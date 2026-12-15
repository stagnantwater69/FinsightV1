// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ManualCreateRecovery } from "./ManualCreateRecovery";

type Recovery = Parameters<typeof ManualCreateRecovery>[0]["recovery"];

function renderBox(overrides: Partial<Recovery>) {
  const recovery = {
    pending: null, corrupt: false, busy: false, error: null, deferredDraft: null,
    resolveAfterChecking: vi.fn(async () => true),
    ...overrides,
  } as unknown as Recovery;
  render(<MemoryRouter><ManualCreateRecovery recovery={recovery} /></MemoryRouter>);
  return recovery;
}

describe("ManualCreateRecovery", () => {
  it("shows one short line and starts over in one press, without a checkbox", () => {
    const recovery = renderBox({ pending: { body: { idempotencyKey: "k" } } as Recovery["pending"] });
    expect(screen.getByRole("status")).toHaveTextContent("We couldn't confirm this was saved. Check your records, then try again or start over.");
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(recovery.resolveAfterChecking).toHaveBeenCalledTimes(1);
  });

  it("offers no Start over once the save is confirmed", () => {
    renderBox({ pending: { body: { idempotencyKey: "k" }, confirmedRecord: { id: 1 } } as unknown as Recovery["pending"] });
    expect(screen.getByRole("status")).toHaveTextContent("Saved.");
    expect(screen.queryByRole("button", { name: "Start over" })).toBeNull();
  });
});
