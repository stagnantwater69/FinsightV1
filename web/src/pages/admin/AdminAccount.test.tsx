// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "../../context/ThemeContext";
import { AdminAccountPage } from "./AdminAccountPage";

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    profile: { id: 22, firstName: "Fin", lastName: "Admin", email: "admin@example.com", role: "ADMIN" },
    logoutEverywhere: vi.fn(),
  }),
}));
vi.mock("../../lib/api", () => ({ api: { get: vi.fn().mockResolvedValue({ data: { hasPassword: true } }), post: vi.fn() } }));
vi.mock("./adminApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adminApi")>()),
  adminApi: {
    admins: async () => [
      { id: 21, firstName: "Other", lastName: "Admin", email: "other@example.com", status: "ACTIVE", createdAt: "2026-12-01T00:00:00Z", totpFactors: 0 },
      { id: 22, firstName: "Fin", lastName: "Admin", email: "admin@example.com", status: "ACTIVE", createdAt: "2026-12-01T00:00:00Z", totpFactors: 1 },
    ],
  },
}));

describe("admin My account", () => {
  it("shows the signed-in admin's own authenticator, password and sign-out controls", async () => {
    render(<AdminAccountPage />, { wrapper: ThemeProvider });
    expect(screen.getByText("admin@example.com")).toBeInTheDocument();
    expect(await screen.findByText("Set up")).toBeInTheDocument();
    expect(screen.queryByText("Not set up yet")).toBeNull();
    expect(screen.getByRole("heading", { name: "Password" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Log out on all devices" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Theme" })).toHaveValue("classic");
  });
});
