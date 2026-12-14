// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "../components/ConfirmDialog";
import { Profile } from "./Profile";

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock("../lib/api", () => ({
  api: {
    get: (path: string) => path === "/subscription" ? Promise.reject(new Error("Plan temporarily unavailable.")) : mocks.get(path),
    post: mocks.post,
    delete: vi.fn(),
  },
}));
vi.mock("../context/AuthContext", () => ({
  useAuth: () => ({
    profile: {
      id: 1, firstName: "Ken", middleName: null, lastName: "Dela Paz", email: "ken@example.com",
      phoneNumber: null, status: "ACTIVE", avatarUrl: null, createdAt: "2026-01-01T00:00:00.000Z",
    },
    updateProfile: vi.fn(), uploadAvatar: vi.fn(), logout: vi.fn(), logoutEverywhere: vi.fn(),
  }),
}));
vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ profiles: [{ id: 1, name: "Sari-sari" }] }),
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <ConfirmProvider>
        <Profile />
      </ConfirmProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.get.mockReset();
  mocks.post.mockReset().mockResolvedValue({ data: {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
});

describe("Profile password for a Google-created account", () => {
  it("sets a first password without asking for a current one", async () => {
    mocks.get.mockResolvedValue({ data: { hasPassword: false } });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Set a password" }));
    expect(screen.queryByLabelText(/Current password/)).toBeNull();

    await user.type(screen.getByLabelText(/^New password/), "a-long-new-password");
    await user.type(screen.getByLabelText(/^Confirm new password/), "a-long-new-password");
    await user.click(screen.getByRole("button", { name: "Set password" }));

    expect(mocks.post).toHaveBeenCalledWith("/auth/set-password", { newPassword: "a-long-new-password" });
    expect(await screen.findByRole("button", { name: "Change password" })).toBeInTheDocument();
  });

  it("keeps the current-password form for accounts that already have one", async () => {
    mocks.get.mockResolvedValue({ data: { hasPassword: true } });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Change password" }));
    expect(screen.getByLabelText(/Current password/)).toBeInTheDocument();
  });
});
