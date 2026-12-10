// @vitest-environment jsdom
import { act } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "./ConfirmDialog";
import { SessionsPanel } from "./AccountSecurity";

const mocks = vi.hoisted(() => ({
  logoutEverywhere: vi.fn(),
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <ConfirmProvider>
        <SessionsPanel onLogOutEverywhere={mocks.logoutEverywhere} />
      </ConfirmProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.logoutEverywhere.mockReset();
});

describe("Sessions panel global logout", () => {
  it("reports an unconfirmed revocation, keeps the action available, and sends only one request", async () => {
    let reject!: (error: Error) => void;
    mocks.logoutEverywhere.mockImplementation(() => new Promise<void>((_resolve, rejectPromise) => {
      reject = rejectPromise;
    }));
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("button", { name: "Log out on all devices" }));
    await user.click(screen.getByRole("button", { name: "Log out everywhere" }));

    const pending = screen.getByRole("button", { name: "Signing out…" });
    expect(pending).toBeDisabled();
    fireEvent.click(pending);
    expect(mocks.logoutEverywhere).toHaveBeenCalledTimes(1);

    await act(async () => reject(new Error("Network unavailable")));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "FinSight couldn't confirm that your other devices' refresh sessions were revoked. You're still signed in here.",
    );
    expect(screen.getByRole("button", { name: "Log out on all devices" })).toBeEnabled();
  });
});
