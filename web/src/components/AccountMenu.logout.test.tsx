// @vitest-environment jsdom
import { act } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "./AccountMenu";

const mocks = vi.hoisted(() => ({
  logout: vi.fn(),
  get: vi.fn(),
}));

vi.mock("../lib/api", () => ({ api: { get: mocks.get } }));

vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({
    profile: { id: 1, firstName: "Ken", lastName: "Dela Paz", email: "ken@example.com" },
    logout: (...args: unknown[]) => mocks.logout(...args),
  }),
}));

vi.mock("../context/NotificationContext", () => ({
  useNotifications: () => ({ unreadCount: 0 }),
}));

vi.mock("../context/TourContext", () => ({
  useTourOptional: () => null,
}));

vi.mock("../context/ThemeContext", () => ({
  THEMES: ["light", "dark"],
  useTheme: () => ({ theme: "light", setTheme: vi.fn() }),
}));

function CurrentPath() {
  return <span data-testid="current-path">{useLocation().pathname}</span>;
}

function renderMenu() {
  return render(
    <MemoryRouter>
      <AccountMenu />
      <CurrentPath />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.logout.mockReset();
  mocks.get.mockReset().mockImplementation(async (path: string) => ({
    data: path === "/subscription" ? { plan: "FREE", isSimulated: false } : { unread: 0 },
  }));
});

describe("AccountMenu current plan", () => {
  it.each([
    ["FREE", false, "Free plan"],
    ["PLUS", false, "Plus plan"],
    ["PLUS", true, "Simulated Plus"],
  ])("shows the %s plan under the account name", async (plan, isSimulated, label) => {
    mocks.get.mockResolvedValue({ data: { plan, isSimulated } });
    renderMenu();
    const trigger = await screen.findByRole("button", { name: `Ken Dela Paz, ${label}, Account menu` });
    expect(within(trigger).getByText(label).previousElementSibling).toHaveTextContent("Ken Dela Paz");
  });
});

describe("AccountMenu logout", () => {
  it("reports a failed logout, prevents duplicates, and allows a retry", async () => {
    let rejectLogout!: (error: Error) => void;
    mocks.logout.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
      rejectLogout = reject;
    }));
    const user = userEvent.setup();
    renderMenu();

    await user.click(screen.getByRole("button", { name: /account menu/i }));
    expect(screen.getByRole("dialog", { name: "Account" })).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeInTheDocument();
    const logout = screen.getByRole("button", { name: "Log out" });
    fireEvent.click(logout);
    fireEvent.click(logout);

    expect(mocks.logout).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Logging out…" })).toBeDisabled();
    expect(screen.getByTestId("current-path")).toHaveTextContent("/");

    await act(async () => rejectLogout(new Error("Network unavailable")));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "FinSight couldn't log out this browser. You're still signed in here.",
    );
    expect(screen.getByRole("button", { name: "Log out" })).toBeEnabled();
    expect(screen.getByTestId("current-path")).toHaveTextContent("/");

    mocks.logout.mockResolvedValueOnce(undefined);
    await user.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => expect(screen.getByTestId("current-path")).toHaveTextContent("/login"));
    expect(mocks.logout).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
