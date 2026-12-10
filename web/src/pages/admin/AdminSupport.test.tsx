// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminSupportPage } from "./AdminSupportPage";

const owner = { id: 3, firstName: "Ana", lastName: "Reyes", email: "ana@example.com" };
const ticket = {
  id: 7, subject: "Scan stuck", category: "RECEIPT_SCAN", status: "OPEN", lastMessageAt: "2026-12-10T02:00:00.000Z",
  resolvedAt: null, createdAt: "2026-12-10T01:00:00.000Z", user: owner,
};
const detail = { ...ticket, messages: [{ id: 1, fromAdmin: false, body: "It spins forever.", readAt: null, createdAt: ticket.createdAt }] };

const calls = vi.hoisted(() => ({
  supportTickets: vi.fn(),
  supportTicket: vi.fn(),
  supportReply: vi.fn(),
  supportStatus: vi.fn(),
  supportRead: vi.fn(),
}));
vi.mock("./adminApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adminApi")>()),
  adminApi: calls,
}));

beforeEach(() => {
  calls.supportTickets.mockReset().mockResolvedValue({ tickets: [{ ...ticket, unread: 1 }], nextCursor: null });
  calls.supportTicket.mockReset().mockResolvedValue(detail);
  calls.supportRead.mockReset().mockResolvedValue({});
  calls.supportReply.mockReset().mockImplementation(async (_id: number, body: string) => ({
    ...detail,
    messages: [...detail.messages, { id: 2, fromAdmin: true, body, readAt: null, createdAt: ticket.lastMessageAt }],
  }));
  calls.supportStatus.mockReset().mockResolvedValue({ ...detail, status: "RESOLVED", resolvedAt: ticket.lastMessageAt });
});

describe("admin support inbox", () => {
  it("opens a request, marks it read, replies and resolves it", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><AdminSupportPage /></MemoryRouter>);
    await user.click(await screen.findByRole("button", { name: /Scan stuck/ }));
    expect(await screen.findByText("It spins forever.")).toBeInTheDocument();
    await waitFor(() => expect(calls.supportRead).toHaveBeenCalledWith(7, 1));

    await user.click(screen.getByRole("button", { name: "Reply" }));
    expect(screen.getByRole("dialog", { name: "Reply to support request" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Your reply"), "Try updating the app.");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(calls.supportReply).toHaveBeenCalledWith(7, "Try updating the app.");
    expect(await screen.findByText("Try updating the app.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Mark resolved" }));
    expect(calls.supportStatus).toHaveBeenCalledWith(7, "RESOLVED");
    expect(await screen.findByRole("button", { name: "Reopen" })).toBeInTheDocument();
  });
});
