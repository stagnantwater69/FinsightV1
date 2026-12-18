// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "../../components/AccountMenu";
import { ProtectedRoute } from "../../components/ProtectedRoute";
import { AdminApp } from "./AdminApp";

const mocks = vi.hoisted(() => ({
  role: "OWNER" as "OWNER" | "ADMIN",
  aal: { currentLevel: "aal1", nextLevel: "aal2" },
  challengeAndVerify: vi.fn(),
  enroll: vi.fn(),
}));

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    profile: { id: 1, firstName: "Ana", lastName: "Reyes", email: "ana@example.com", role: mocks.role },
    logout: vi.fn(),
  }),
}));
vi.mock("../../context/NotificationContext", () => ({ useNotifications: () => ({ unreadCount: 0 }) }));
vi.mock("../../context/TourContext", () => ({ useTourOptional: () => null }));
vi.mock("../../context/ThemeContext", () => ({ THEMES: ["light"], nextTheme: () => "dark", useTheme: () => ({ theme: "light", setTheme: vi.fn(), toggleTheme: vi.fn() }) }));
vi.mock("../../lib/supabaseClient", () => ({
  supabase: {
    auth: {
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: mocks.aal, error: null }),
        listFactors: async () => ({ data: { totp: [{ id: "factor-1" }], all: [] }, error: null }),
        challengeAndVerify: mocks.challengeAndVerify,
        enroll: mocks.enroll,
        unenroll: vi.fn(),
      },
    },
  },
}));
vi.mock("./adminApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adminApi")>()),
  adminApi: {
    supportSummary: async () => ({ open: 0, unread: 0 }),
    overview: async () => ({
      totalAccounts: 3,
      statusCounts: { ACTIVE: 2, SUSPENDED: 1, PENDING_VERIFICATION: 0, DELETION_PENDING: 0 },
      admins: 1,
      weeklySignUps: [],
      recentActions: [],
      subscriptions: { pendingPayments: 2, expiringSoon: 1, ownersAtLimit: 0 },
    }),
  },
}));

function renderAdmin(path = "/admin") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/*" element={<AdminApp />} />
        <Route path="/dashboard" element={<p>Owner dashboard</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.role = "OWNER";
  mocks.aal = { currentLevel: "aal1", nextLevel: "aal2" };
  mocks.challengeAndVerify.mockReset().mockResolvedValue({ data: {}, error: null });
  mocks.enroll.mockReset();
});

describe("administrator accounts", () => {
  function renderAt(path: string) {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/admin/*" element={<ProtectedRoute admin><p>Admin portal</p></ProtectedRoute>} />
          <Route path="/dashboard" element={<ProtectedRoute><p>Owner dashboard</p></ProtectedRoute>} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("are sent from owner pages to the admin portal", () => {
    mocks.role = "ADMIN";
    renderAt("/dashboard");
    expect(screen.getByText("Admin portal")).toBeInTheDocument();
    expect(screen.queryByText("Owner dashboard")).toBeNull();
  });

  it("leave owners on their own pages", () => {
    renderAt("/dashboard");
    expect(screen.getByText("Owner dashboard")).toBeInTheDocument();
  });

  it("get no admin link in the owner account menu", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><AccountMenu /></MemoryRouter>);
    await user.click(screen.getByRole("button", { name: /account menu/i }));
    expect(screen.queryByRole("link", { name: /admin/i })).toBeNull();
  });
});

describe("admin portal gate", () => {
  it("sends an owner who types /admin back to their dashboard", () => {
    renderAdmin();
    expect(screen.getByText("Owner dashboard")).toBeInTheDocument();
  });

  it("opens for an admin signed in with a password only, without asking for a code", async () => {
    mocks.role = "ADMIN";
    mocks.aal = { currentLevel: "aal1", nextLevel: "aal2" }; // an authenticator is enrolled but not used
    renderAdmin();
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(screen.queryByText(/authenticator code/i)).toBeNull();
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("offers one page search in the top bar", async () => {
    mocks.role = "ADMIN";
    mocks.aal = { currentLevel: "aal2", nextLevel: "aal2" };
    renderAdmin();
    const search = await screen.findByRole("button", { name: "Search pages" });
    expect(search.closest("header")).not.toBeNull();
    expect(search).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K");
  });

  it("has six sidebar destinations, and a grouped page marks its parent and shows its tabs", async () => {
    mocks.role = "ADMIN";
    mocks.aal = { currentLevel: "aal2", nextLevel: "aal2" };
    renderAdmin("/admin/system");
    const rail = await screen.findByRole("navigation", { name: "Admin" });
    const links = within(rail).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Overview", "Users", "Plans", "Support", "Monitoring", "Security & audit"]);
    expect(within(rail).getByRole("link", { name: "Monitoring" })).toHaveAttribute("aria-current", "page");
    const tabs = screen.getByRole("navigation", { name: "Monitoring pages" });
    expect(within(tabs).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/admin/usage", "/admin/system"]);
    expect(within(tabs).getByRole("link", { name: "System status" })).toHaveAttribute("aria-current", "page");
  });
});
