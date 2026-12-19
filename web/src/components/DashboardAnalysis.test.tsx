// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DashboardAnalysis } from "./DashboardAnalysis";

const post = vi.hoisted(() => vi.fn());
const ask = vi.fn();
vi.mock("../lib/api", () => ({ api: { post } }));
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); vi.clearAllMocks(); });

const card = (id: number, evidence: object | null = { sales: 200 }) => (
  <DashboardAnalysis businessProfileId={id} section="recovery" evidence={evidence} summary="Current figures"
    questions={["Why?", "Which bills?", "What if?"].map(label => ({ label, ask }))} />
);

describe("automatic dashboard analysis", () => {
  it("shows the selected explanation and scenario once and keeps questions connected to chat", async () => {
    const detail = { finding: "Five open days remain after today.", scenario: "At the same margin, aim for ₱2,000 per day.",
      check: "Check whether your opening days have changed." };
    post.mockResolvedValue({ data: { insight: Object.values(detail).join(" "), detail } });
    render(card(1));
    expect(await screen.findByText(detail.finding, {}, { timeout: 5000 })).toBeVisible();
    expect(screen.getByText(detail.scenario)).toBeVisible();
    expect(screen.getByText(detail.check)).toBeVisible();
    expect(screen.getAllByText(/₱2,000/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Why?" }));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it("respects a previous opt-out and leaves the chat questions available", () => {
    vi.useFakeTimers();
    localStorage.setItem("finsight:auto-analysis:1", "off");
    render(card(1));
    vi.advanceTimersByTime(4000);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", {name:"What if?"})).toBeVisible();
    expect(post).not.toHaveBeenCalled();
  });
  it("shows figures immediately and sends a clicked question to chat without a local modal", () => {
    render(card(1));
    expect(screen.getByText("Current figures")).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/credit per new check/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Which bills?" }));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
  it("does not show another business’s check or charge for an ineligible summary", async () => {
    post.mockResolvedValue({ data: { insight: "Check whether rent covers this month." } });
    const view = render(card(1));
    expect(await screen.findByText(/Check whether rent/, {}, { timeout: 5000 })).toBeVisible();
    view.rerender(card(2, null));
    expect(screen.queryByText(/Check whether rent/)).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  });
});
