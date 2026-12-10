// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Support } from "./Support";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../lib/api", () => ({ api }));

const thread = {
  id: 7,
  subject: "Scan stuck",
  category: "RECEIPT_SCAN",
  status: "OPEN",
  lastMessageAt: "2026-12-10T02:00:00.000Z",
  resolvedAt: null,
  createdAt: "2026-12-10T01:00:00.000Z",
  messages: [
    { id: 1, fromAdmin: false, body: "It spins forever.", readAt: null, createdAt: "2026-12-10T01:00:00.000Z" },
    { id: 2, fromAdmin: true, body: "<b>Try</b> updating the app.", readAt: null, createdAt: "2026-12-10T02:00:00.000Z" },
  ],
};

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/support" element={<Support />} />
        <Route path="/support/:id" element={<Support />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset().mockResolvedValue({ data: {} });
});

describe("Report a problem", () => {
  it("sends a new request and opens its thread", async () => {
    api.get.mockImplementation(async (url: string) => (url === "/support/tickets" ? { data: { tickets: [] } } : { data: thread }));
    api.post.mockImplementation(async (url: string) => (url === "/support/tickets" ? { data: thread } : { data: {} }));
    const user = userEvent.setup();
    renderAt("/support");
    expect(await screen.findByText("None yet.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send to support" }));
    expect(screen.getByText("Add a short subject.")).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Subject"), "Scan stuck");
    await user.type(screen.getByLabelText(/What happened/), "It spins forever.");
    await user.click(screen.getByRole("button", { name: "Send to support" }));
    expect(api.post).toHaveBeenCalledWith("/support/tickets", { subject: "Scan stuck", category: "OTHER", body: "It spins forever." });
    expect(await screen.findByRole("heading", { name: "Scan stuck" })).toBeInTheDocument();
  });

  it("shows replies as text and marks them read up to the last one shown", async () => {
    api.get.mockResolvedValue({ data: thread });
    renderAt("/support/7");
    expect(await screen.findByText("<b>Try</b> updating the app.")).toBeInTheDocument();
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/support/tickets/7/read", { upTo: 2 }));
  });
});
