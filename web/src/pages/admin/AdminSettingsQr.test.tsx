// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminSettingsPage } from "./AdminPlansPage";

const mocks = vi.hoisted(() => ({ verifyCode: vi.fn(), setPaymentQr: vi.fn(), removePaymentQr: vi.fn(), settings: vi.fn() }));

vi.mock("../../lib/supabaseClient", () => ({ supabase: { auth: { mfa: {} } } }));
vi.mock("./mfa", async (importOriginal) => ({ ...(await importOriginal<typeof import("./mfa")>()), verifyCode: mocks.verifyCode }));
vi.mock("./adminApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adminApi")>()),
  adminApi: { settings: mocks.settings, setPaymentQr: mocks.setPaymentQr, removePaymentQr: mocks.removePaymentQr },
}));

const QR = "data:image/png;base64,iVBORw0KGgo=";

beforeEach(() => {
  mocks.verifyCode.mockReset().mockResolvedValue(undefined);
  mocks.setPaymentQr.mockReset().mockResolvedValue({});
  mocks.removePaymentQr.mockReset().mockResolvedValue({});
  mocks.settings.mockReset().mockResolvedValue({
    paymentAccounts: { GOTYME: { name: "Test GoTyme Owner", number: "09000000001" }, MAYA: null },
    proofRetentionDays: 365,
    proofLinkMinutes: 5,
    stepUpMinutes: 5,
    reminderDays: [7, 1],
    paymentQr: { GOTYME: { image: QR, updatedAt: "2026-12-10T05:00:00.000Z" }, MAYA: null },
  });
});

describe("admin payment QR settings", () => {
  it("uploads a QR only after an authenticator code", async () => {
    render(<AdminSettingsPage />);
    expect(await screen.findByRole("img", { name: "GoTyme QR code" })).toHaveAttribute("src", QR);
    const file = new File([new Uint8Array([0x89, 0x50])], "maya.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Upload QR code"), { target: { files: [file] } });
    fireEvent.change(await screen.findByLabelText("Authenticator code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Save QR code" }));
    await waitFor(() => expect(mocks.setPaymentQr).toHaveBeenCalledWith("MAYA", file));
    expect(mocks.verifyCode).toHaveBeenCalledWith("123456");
  });

  it("refuses a file that isn't an image before asking for a code", async () => {
    render(<AdminSettingsPage />);
    await screen.findByRole("img", { name: "GoTyme QR code" });
    const file = new File(["<svg/>"], "qr.svg", { type: "image/svg+xml" });
    fireEvent.change(screen.getByLabelText("Upload QR code"), { target: { files: [file] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a JPEG, PNG or WebP image.");
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  });

  it("removes a QR after an authenticator code", async () => {
    render(<AdminSettingsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove QR code" }));
    await waitFor(() => expect(mocks.removePaymentQr).toHaveBeenCalledWith("GOTYME"));
  });
});
