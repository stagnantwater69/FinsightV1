// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

/**
 * Resetting a password, which is now done by CODE and by nothing else.
 *
 * The emailed link is gone: it had to survive an in-app mail viewer, a desktop
 * client with no browser handoff, a phone reading someone else's inbox and a
 * redirect allow-list in a dashboard this repository cannot see, and it failed
 * all four as a dead end rather than as an error. So the promises worth holding
 * still here are:
 *
 *   - the screen is usable with no URL fragment of any kind, because that is
 *     now the ONLY way anyone arrives;
 *   - a good code reaches the password form, and finishing there makes the same
 *     `updateUser` + `/auth/reset-password/complete` calls it always did — the
 *     reset itself was never rewritten, only its way in;
 *   - a failure keeps the owner on the form to retype a digit;
 *   - and no failure message ever says whether the ADDRESS exists.
 *
 * That last one is not a detail. `/auth/recover-password` answers identically
 * for a registered and an unregistered address precisely so nobody can
 * enumerate customers, and it is worth nothing if the next screen confirms the
 * address for free.
 */

const { verifyOtp, setSession, updateUser, signOut, createRecoveryClient, disposeIsolatedAuthClient } = vi.hoisted(() => {
  const verifyOtp = vi.fn();
  const setSession = vi.fn();
  const updateUser = vi.fn();
  const signOut = vi.fn();
  return {
    disposeIsolatedAuthClient: vi.fn(),
    verifyOtp,
    setSession,
    updateUser,
    signOut,
    createRecoveryClient: vi.fn(() => ({ auth: { verifyOtp, setSession, updateUser, signOut } })),
  };
});

vi.mock("../lib/supabaseClient", () => ({
  createRecoveryClient,
  disposeIsolatedAuthClient,
  supabase: { auth: {} },
}));

const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock("../lib/api", () => ({ api: { post: apiPost }, setSessionExpiredHandler: vi.fn() }));

const { ResetPassword } = await import("./ResetPassword");
const { RecoverPassword } = await import("./RecoverPassword");

const EMAIL = "owner@example.com";
const NEW_PASSWORD = "a-long-enough-password";

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="route">{location.pathname}{location.search}</span>;
}

function renderPage(state: { email?: string; codeSent?: boolean } = { email: EMAIL }) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: "/auth/reset-password", state }]}>
      <Routes>
        <Route path="/auth/reset-password" element={<ResetPassword />} />
        <Route path="/recover-password" element={<RecoverPassword />} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>
  );
}

/** A session shaped like the one `verifyOtp` returns for a good code. */
function sessionResult() {
  return { data: { session: { access_token: "otp-access-token", refresh_token: "otp-refresh-token" } }, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.location.hash = "";
  setSession.mockResolvedValue({ error: null });
  updateUser.mockResolvedValue({ error: null });
  signOut.mockResolvedValue({ error: null });
  apiPost.mockResolvedValue({ data: { message: "Password reset complete", refreshSessionsRevoked: true } });
});

afterEach(() => {
  window.location.hash = "";
});

describe("arriving with nothing in the URL", () => {
  it("rejects an incomplete code before contacting the provider", async () => {
    const user = userEvent.setup();
    renderPage({ email: EMAIL });
    await user.type(await screen.findByLabelText(/recovery code/i), "123");
    await user.click(screen.getByRole("button", { name: /continue/i }));
    expect(verifyOtp).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/recovery code/i)).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByLabelText(/^new password/i)).toBeNull();
  });

  it("refuses verification without a session and disposes the isolated client", async () => {
    verifyOtp.mockResolvedValue({ data: { session: null }, error: null });
    const user = userEvent.setup();
    renderPage({ email: EMAIL });
    await user.click(await screen.findByLabelText(/recovery code/i));
    await user.paste("75324744");
    await user.click(screen.getByRole("button", { name: /continue/i }));
    expect(await screen.findByText(/that didn't work/i)).toBeInTheDocument();
    expect(disposeIsolatedAuthClient).toHaveBeenCalled();
    expect(setSession).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it("keeps provider transport details private and allows retry", async () => {
    verifyOtp.mockRejectedValueOnce(new Error("Unknown email owner@example.com"));
    const user = userEvent.setup();
    renderPage({ email: EMAIL });
    await user.click(await screen.findByLabelText(/recovery code/i));
    await user.paste("75324744");
    await user.click(screen.getByRole("button", { name: /continue/i }));
    expect(await screen.findByText(/couldn't check that code/i)).toBeInTheDocument();
    expect(screen.queryByText(/unknown email/i)).toBeNull();
    expect(disposeIsolatedAuthClient).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /continue/i })).toBeEnabled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  /*
   * This used to read "Open this page from the link in your password-reset
   * email." and stop. With no link in the email at all, that would now be a
   * dead end for every single person who reaches this screen.
   */
  it("shows only the code field and the recipient on the PIN step", async () => {
    renderPage();
    expect(await screen.findByLabelText(/recovery code/i)).toBeTruthy();
    expect(screen.queryByLabelText(/^email/i)).toBeNull();
    expect(screen.getByText(EMAIL)).toBeInTheDocument();
  });

  it("verifies the code and lands on the password form", async () => {
    verifyOtp.mockResolvedValue(sessionResult());
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByLabelText(/recovery code/i));
    await user.paste("75324744");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    expect(await screen.findByLabelText(/^new password/i)).toBeTruthy();
    expect(verifyOtp).toHaveBeenCalledWith({ email: EMAIL, token: "75324744", type: "recovery" });
    // The verification client is spent on every path, exactly like the link one.
    expect(disposeIsolatedAuthClient).toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  /** People paste the code as it is grouped in the email. */
  it("checks a six-digit code as soon as the last box is filled, without Continue", async () => {
    verifyOtp.mockResolvedValue(sessionResult());
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText(/recovery code/i), "082450");

    expect(await screen.findByLabelText(/^new password/i)).toBeTruthy();
    expect(verifyOtp).toHaveBeenCalledTimes(1);
    expect(verifyOtp).toHaveBeenCalledWith({ email: EMAIL, token: "082450", type: "recovery" });
  });

  it.each([
    ["0753-2474", "07532474"],
    ["01234 56789", "0123456789"],
  ])("submits the longer pasted code %s only after Continue is pressed", async (raw, token) => {
    verifyOtp.mockResolvedValue(sessionResult());
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByLabelText(/recovery code/i));
    await user.paste(raw);
    expect(verifyOtp).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    await waitFor(() => expect(verifyOtp).toHaveBeenCalled());
    expect(verifyOtp).toHaveBeenCalledWith({ email: EMAIL, token, type: "recovery" });
  });

  it("preserves invalid letters so validation cannot silently accept a different code", async () => {
    const user = userEvent.setup();
    renderPage({ email: EMAIL });
    const input = await screen.findByLabelText(/recovery code/i);
    await user.type(input, "082a450");
    await user.click(screen.getByRole("button", { name: /continue/i }));
    expect(input).toHaveValue("082a450");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription(/The code is digits only/);
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("requests another recovery code and disables repeat delivery during the cooldown", async () => {
    const user = userEvent.setup();
    renderPage({ email: EMAIL });
    await user.click(await screen.findByRole("button", { name: "Resend code" }));
    expect(apiPost).toHaveBeenCalledWith("/auth/recover-password", { email: EMAIL, platform: "web" });
    const resend = await screen.findByRole("button", { name: /resend code in/i });
    expect(resend).toBeDisabled();
    await user.click(resend);
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  /**
   * A wrong digit is the likeliest cause, and retyping it is the fix. Note the
   * message: it must not say which of the address or the code was wrong, or
   * this form becomes the account oracle that /auth/recover-password refuses
   * to be.
   */
  it("keeps the owner on the form after a bad code, with no session", async () => {
    verifyOtp.mockResolvedValue({ data: { session: null }, error: { message: "Token has expired or is invalid" } });
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByLabelText(/recovery code/i));
    await user.paste("75324744");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    expect(await screen.findByText(/that didn't work/i)).toBeTruthy();
    // Still on the code form, with the fields to correct.
    expect(screen.getByLabelText(/recovery code/i)).toBeTruthy();
    expect(screen.queryByLabelText(/^new password/i)).toBeNull();
    expect(setSession).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).not.toHaveTextContent(EMAIL);
  });

  /**
   * The whole point of feeding the OTP's tokens into the link path's `tokens`
   * state: one implementation of "change the password, then end every other
   * session", reached identically either way.
   */
  it("reaches the same updateUser + completion call the link path does", async () => {
    verifyOtp.mockResolvedValue(sessionResult());
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByLabelText(/recovery code/i));
    await user.paste("75324744");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    await user.type(await screen.findByLabelText(/^new password/i), NEW_PASSWORD);
    await user.type(screen.getByLabelText(/confirm new password/i), NEW_PASSWORD);
    await user.click(screen.getByRole("button", { name: /save new password/i }));

    await waitFor(() => expect(updateUser).toHaveBeenCalledWith({ password: NEW_PASSWORD }));
    expect(setSession).toHaveBeenCalledWith({
      access_token: "otp-access-token",
      refresh_token: "otp-refresh-token",
    });
    expect(apiPost).toHaveBeenCalledWith("/auth/reset-password/complete", null, {
      headers: { Authorization: "Bearer otp-access-token" },
    });
    expect(await screen.findByText(/password changed/i)).toBeTruthy();
    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ scope: "local" }));
    expect(screen.getByRole("status")).toHaveTextContent(/password has been changed/i);
    expect(screen.getByText(/other devices will need to sign in again after their current access expires/i)).toBeInTheDocument();
  });

  it("keeps the password change complete when session revocation is unconfirmed", async () => {
    verifyOtp.mockResolvedValue(sessionResult());
    apiPost.mockResolvedValue({
      data: { message: "Password changed, but session revocation could not be confirmed", refreshSessionsRevoked: false },
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByLabelText(/recovery code/i));
    await user.paste("75324744");
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await user.type(await screen.findByLabelText(/^new password/i), NEW_PASSWORD);
    await user.type(screen.getByLabelText(/confirm new password/i), NEW_PASSWORD);
    await user.click(screen.getByRole("button", { name: /save new password/i }));

    expect(await screen.findByText(/one security step remains/i)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/Log out on all devices/i);
    expect(screen.getByText(/Profile, go to Security.*Log out on all devices/i)).toBeInTheDocument();
    expect(screen.queryByText(/other devices will need to sign in again after their current access expires/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^new password/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Log in" })).toBeEnabled();
  });

  it("keeps the recovery session alive after a rejected password so a retry can save", async () => {
    verifyOtp.mockResolvedValue(sessionResult());
    setSession.mockResolvedValue({
      data: { session: { access_token: "refreshed-access", refresh_token: "refreshed-refresh" } }, error: null,
    });
    updateUser.mockResolvedValueOnce({ error: { message: "Password is too common." } });
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByLabelText(/recovery code/i));
    await user.paste("75324744");
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await user.type(await screen.findByLabelText(/^new password/i), NEW_PASSWORD);
    await user.type(screen.getByLabelText(/confirm new password/i), NEW_PASSWORD);
    await user.click(screen.getByRole("button", { name: /save new password/i }));

    expect(await screen.findByText(/too common/i)).toBeInTheDocument();
    expect(signOut).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /save new password/i }));
    expect(await screen.findByText(/password changed/i)).toBeTruthy();
    expect(setSession).toHaveBeenLastCalledWith({ access_token: "refreshed-access", refresh_token: "refreshed-refresh" });
    expect(apiPost).toHaveBeenCalledWith("/auth/reset-password/complete", null, {
      headers: { Authorization: "Bearer refreshed-access" },
    });
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
  });

  it("shows the same partial-success completion when the revocation request fails", async () => {
    verifyOtp.mockResolvedValue(sessionResult());
    apiPost.mockRejectedValue(new Error("Network unavailable"));
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByLabelText(/recovery code/i));
    await user.paste("75324744");
    await user.click(screen.getByRole("button", { name: /continue/i }));
    await user.type(await screen.findByLabelText(/^new password/i), NEW_PASSWORD);
    await user.type(screen.getByLabelText(/confirm new password/i), NEW_PASSWORD);
    await user.click(screen.getByRole("button", { name: /save new password/i }));

    expect(await screen.findByText(/one security step remains/i)).toBeInTheDocument();
    expect(screen.getByText(/new password is active/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^new password/i)).not.toBeInTheDocument();
    expect(updateUser).toHaveBeenCalledOnce();
  });
});

describe("the handover from the request screen", () => {
  /**
   * `/recover-password` asked for the address seconds ago. Asking again is
   * friction for nothing — and it is carried in router STATE rather than the
   * query string, because an address in a URL ends up in history and in the
   * `Referer` of the next request.
   */
  it("keeps the trimmed recipient read-only and out of the URL", async () => {
    renderPage({ email: ` ${EMAIL} ` });

    expect(await screen.findByText(EMAIL)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^email/i)).toBeNull();
    expect(screen.getByTestId("route")).toHaveTextContent(/^\/auth\/reset-password$/);
    expect(window.location.search).toBe("");
  });

  it.each([{}, { email: "" }, { email: "not-an-email" }])("collects an address separately when recipient context is missing or invalid: %j", async (state) => {
    renderPage(state);
    expect(await screen.findByLabelText(/^email/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/recovery code/i)).toBeNull();
    expect(screen.getByTestId("route")).toHaveTextContent(/^\/recover-password$/);
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("changes recipient through the email step and clears the previous code", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByLabelText(/recovery code/i), "08245");
    await user.click(screen.getByRole("button", { name: "Change email" }));
    const email = await screen.findByLabelText(/^email/i);
    expect(email).toHaveValue(EMAIL);
    expect(screen.queryByLabelText(/recovery code/i)).toBeNull();
    await user.clear(email);
    await user.type(email, "next@shop.ph");
    await user.click(screen.getByRole("button", { name: "Send recovery code" }));
    await user.click(await screen.findByRole("button", { name: "Enter the code" }));
    expect(await screen.findByLabelText(/recovery code/i)).toHaveValue("");
    expect(screen.queryByLabelText(/^email/i)).toBeNull();
    expect(screen.getByText("next@shop.ph")).toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledWith("/auth/recover-password", { email: "next@shop.ph", platform: "web" });
    expect(screen.getByRole("button", { name: /resend code in/i })).toBeDisabled();
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("keeps the email step available after a failed delivery request", async () => {
    apiPost.mockRejectedValue(new Error("Try again later."));
    const user = userEvent.setup();
    renderPage({});
    await user.type(await screen.findByLabelText(/^email/i), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send recovery code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again later.");
    expect(screen.getByLabelText(/^email/i)).toHaveValue(EMAIL);
    expect(screen.queryByLabelText(/recovery code/i)).toBeNull();
  });
});

describe("a code that dies between the two steps", () => {
  /**
   * The verified session can expire while the owner is choosing a password —
   * these codes are short-lived by design. Leaving the dead pair in state would
   * strand them on a form that can no longer save anything, so the code form
   * comes back with an explanation and they can enter a fresh one.
   */
  it("puts the code form back rather than stranding them on a dead password form", async () => {
    verifyOtp.mockResolvedValue(sessionResult());
    setSession.mockResolvedValue({ error: { message: "session expired" } });
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByLabelText(/recovery code/i));
    await user.paste("75324744");
    await user.click(screen.getByRole("button", { name: /continue/i }));

    await user.type(await screen.findByLabelText(/^new password/i), NEW_PASSWORD);
    await user.type(screen.getByLabelText(/confirm new password/i), NEW_PASSWORD);
    await user.click(screen.getByRole("button", { name: /save new password/i }));

    expect(await screen.findByText(/that code has expired/i)).toBeTruthy();
    expect(screen.getByLabelText(/recovery code/i)).toBeTruthy();
    expect(screen.getByText(EMAIL)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^email/i)).toBeNull();
    expect(updateUser).not.toHaveBeenCalled();
  });
});

describe("what is no longer here", () => {
  /**
   * A guard, not a behaviour: the link path is gone, and a URL fragment left
   * over from an old email must not resurrect any part of it. The screen owes
   * that visitor the code form, the same as everyone else.
   *
   * `consumeAuthLink` still exists and is still used — by email CONFIRMATION,
   * which keeps its link. This asserts only that RESET no longer touches it.
   */
  it("ignores an auth fragment entirely", async () => {
    window.location.hash = "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid";
    renderPage();

    expect(await screen.findByLabelText(/recovery code/i)).toBeTruthy();
    expect(screen.queryByText(/that link didn't work/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /send a new reset link/i })).toBeNull();
  });
});
