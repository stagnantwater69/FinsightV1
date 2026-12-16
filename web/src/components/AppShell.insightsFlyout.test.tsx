// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useAccountPlan } from "../lib/useAccountPlan";
import { AppShell } from "./AppShell";

// A collapsed rail has no room for the Insights sub-pages, so they sit in a
// flyout beside the icon. They must stay real links in the DOM: CSS shows the
// flyout on hover/focus, and keyboard users reach it by tabbing into it.

vi.mock("../lib/useAccountPlan", () => ({ useAccountPlan: vi.fn() }));
vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({ profile: { firstName: "Ana", lastName: "Cruz", email: "ana@example.com" } }),
}));
vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: { id: 1, name: "Shop" }, profiles: [{ id: 1, name: "Shop" }], loading: false, error: null }),
}));
vi.mock("../context/TourContext", () => ({ useTourOptional: () => null }));
vi.mock("./BusinessSwitcher", () => ({ BusinessSwitcher: () => null }));
vi.mock("./ThemeSwitcher", () => ({ ThemeSwitcher: () => null }));
vi.mock("./AccountMenu", () => ({ AccountMenu: () => null, initials: () => "AC" }));
vi.mock("./GlobalSearch", () => ({ GlobalSearch: () => <button>Search</button> }));
vi.mock("./NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("../pages/PlanUsage", () => ({ PlanDetails: () => <p>Plan details</p> }));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(useAccountPlan).mockReturnValue(null);
});

function renderShell(path = "/dashboard") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppShell>
        <p>Page</p>
      </AppShell>
    </MemoryRouter>,
  );
}

describe("the collapsed Insights flyout", () => {
  it("lists all three Insights pages beside the collapsed icon", () => {
    localStorage.setItem("finsight.sidebarCollapsed", "true");
    renderShell("/insights/recovery");

    const nav = within(document.querySelector("aside")!).getByRole("navigation", { name: "Main" });
    const flyout = within(nav).getByRole("list", { name: "Insights" });
    const links = within(flyout).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Expense insight", "/insights/expense-behavior"],
      ["Spending impact", "/insights/spending-impact"],
      ["Recovery target", "/insights/recovery"],
    ]);
    expect(within(flyout).getByRole("link", { name: "Recovery target" })).toHaveAttribute("aria-current", "page");
  });

  it("is not rendered when the sidebar is expanded", () => {
    renderShell();
    const nav = within(document.querySelector("aside")!).getByRole("navigation", { name: "Main" });
    expect(within(nav).queryByRole("list", { name: "Insights" })).toBeNull();
  });
});

describe("workspace history", () => {
  it("stays inside the workspace and drops forward history after a new destination", () => {
    renderShell();
    const rail = within(document.querySelector("aside")!);
    const back = screen.getByRole("button", { name: "Back" });
    const forward = screen.getByRole("button", { name: "Forward" });
    expect(back).toBeDisabled();
    expect(forward).toBeDisabled();
    fireEvent.click(rail.getByRole("link", { name: "Records" }));
    expect(back).toBeEnabled();
    fireEvent.click(back);
    expect(rail.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
    expect(back).toBeDisabled();
    fireEvent.click(forward);
    expect(rail.getByRole("link", { name: "Records" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(back);
    fireEvent.click(rail.getByRole("link", { name: "My profile" }));
    expect(forward).toBeDisabled();
  });
});

describe("sidebar subscription link", () => {
  const free = { plan: "FREE", billingMode: "manual", unlimited: false, isSimulated: false, endsAt: null } as const;

  it("opens the plans in a popup, also from the collapsed sidebar", async () => {
    vi.mocked(useAccountPlan).mockReturnValue(free);
    renderShell();
    const rail = within(document.querySelector("aside")!);
    const upgrade = () => rail.getByRole("button", { name: "Upgrade to Plus" });
    fireEvent.click(upgrade());
    const dialog = await screen.findByRole("dialog", { name: "FinSight Plus" });
    expect(await within(dialog).findByText("Plan details")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "FinSight Plus" })).toBeNull();
    fireEvent.click(rail.getByRole("button", { name: "Collapse sidebar" }));
    fireEvent.click(upgrade());
    expect(await screen.findByRole("dialog", { name: "FinSight Plus" })).toBeInTheDocument();
  });

  it.each([null, { ...free, plan: "PLUS" as const }, { ...free, unlimited: true }])(
    "omits the offer for an unknown, paid or unlimited plan (%j)",
    (plan) => {
      vi.mocked(useAccountPlan).mockReturnValue(plan);
      renderShell();
      expect(screen.queryByRole("button", { name: "Upgrade to Plus" })).toBeNull();
    },
  );
});

it("keeps a single search trigger in the header when the sidebar changes size", () => {
  renderShell();
  const search = screen.getByRole("button", { name: "Search" });
  expect(search.closest("header")).not.toBeNull();
  for (const name of ["Collapse sidebar", "Open sidebar"]) {
    fireEvent.click(screen.getByRole("button", { name }));
    expect(screen.getByRole("button", { name: "Search" })).toBe(search);
  }
});
