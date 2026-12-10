// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reminderStage } from "../../lib/planLimit";
import { AdminPaymentsPage } from "./AdminPaymentsPage";

const mocks = vi.hoisted(() => ({ verifyCode: vi.fn(), approve: vi.fn(), reject: vi.fn() }));

const payment = {
  id: 7,
  userId: 3,
  user: { id: 3, firstName: "Lito", lastName: "Cruz", email: "lito@example.com" },
  plan: "PLUS",
  priceCentavos: 9900,
  periodDays: 30,
  amountCentavos: 9900,
  channel: "GOTYME",
  reference: "ABC123456",
  paidOn: "2026-12-08",
  hasProof: true,
  proofPurgedAt: null,
  status: "PENDING",
  reviewerId: null,
  decidedAt: null,
  rejectReason: null,
  createdAt: "2026-12-08T03:00:00.000Z",
  updatedAt: "2026-12-08T03:00:00.000Z",
};
const detail = { ...payment, reviewer: null, ownerPlan: { plan: "FREE", endsAt: null }, history: [] };

vi.mock("../../lib/supabaseClient", () => ({ supabase: { auth: { mfa: {} } } }));
vi.mock("./mfa", async (importOriginal) => ({ ...(await importOriginal<typeof import("./mfa")>()), verifyCode: mocks.verifyCode }));
vi.mock("./adminApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adminApi")>()),
  adminApi: {
    payments: async () => ({ payments: [payment], nextCursor: null }),
    payment: async () => detail,
    proofUrl: async () => "https://example.test/proof.png",
    approve: mocks.approve,
    reject: mocks.reject,
  },
}));

beforeEach(() => {
  mocks.verifyCode.mockReset().mockResolvedValue(undefined);
  mocks.approve.mockReset().mockResolvedValue({ ...detail, status: "APPROVED", ownerPlan: { plan: "PLUS", endsAt: "2027-01-07T03:00:00.000Z" } });
  mocks.reject.mockReset().mockResolvedValue({ ...detail, status: "REJECTED", rejectReason: "Reference not found" });
});

async function openPayment() {
  const user = userEvent.setup();
  render(<MemoryRouter><AdminPaymentsPage /></MemoryRouter>);
  const [owner] = await screen.findAllByRole("button", { name: /Lito Cruz/ });
  await user.click(owner);
  const drawer = await screen.findByRole("dialog", { name: "Payment" });
  await within(drawer).findByText("Check against the proof");
  return { user, drawer };
}

describe("payment review", () => {
  it("approves only after all four checks and an authenticator code", async () => {
    const { user, drawer } = await openPayment();
    const approve = within(drawer).getByRole("button", { name: "Approve" });
    expect(approve).toBeDisabled();
    for (const box of within(drawer).getAllByRole("checkbox").slice(0, 3)) await user.click(box);
    expect(approve).toBeDisabled();
    await user.click(within(drawer).getAllByRole("checkbox")[3]);
    await user.click(approve);

    await user.click(await screen.findByRole("button", { name: "Approve payment" }));
    expect(await screen.findByText("Enter the 6-digit code from your authenticator.")).toBeInTheDocument();
    expect(mocks.approve).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Authenticator code"), "123456");
    await user.click(screen.getByRole("button", { name: "Approve payment" }));
    expect(mocks.verifyCode).toHaveBeenCalledWith("123456");
    expect(mocks.approve).toHaveBeenCalledWith(7, { reference: true, amount: true, recipient: true, date: true });
  });

  it("needs a reason the owner can read before rejecting", async () => {
    const { user, drawer } = await openPayment();
    await user.click(within(drawer).getByRole("button", { name: "Reject" }));
    await user.type(await screen.findByLabelText("Reason"), "no");
    await user.click(screen.getByRole("button", { name: "Reject payment" }));
    expect(await screen.findByText(/at least 5 characters/)).toBeInTheDocument();
    expect(mocks.reject).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Reason"), "t found");
    await user.click(screen.getByRole("button", { name: "Reject payment" }));
    expect(mocks.reject).toHaveBeenCalledWith(7, "not found");
    expect(mocks.verifyCode).not.toHaveBeenCalled();
  });
});

describe("Plus reminder stage", () => {
  const end = Date.parse("2026-12-20T00:00:00Z");
  const day = 86_400_000;
  it("starts 7 days out, turns final 1 day out, and stops at the end", () => {
    expect(reminderStage(new Date(end).toISOString(), end - 8 * day)).toBeNull();
    expect(reminderStage(new Date(end).toISOString(), end - 7 * day)).toBe("first");
    expect(reminderStage(new Date(end).toISOString(), end - day - 1)).toBe("first");
    expect(reminderStage(new Date(end).toISOString(), end - day)).toBe("last");
    expect(reminderStage(new Date(end).toISOString(), end)).toBeNull();
    expect(reminderStage(null, end)).toBeNull();
  });
});
