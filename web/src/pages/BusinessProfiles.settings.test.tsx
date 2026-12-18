// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { BusinessProfiles } from "./BusinessProfiles";
import { BusinessProfileFormModal } from "../components/BusinessProfileFormModal";
import { FinancialPositionPanel } from "../components/FinancialPositionPanel";
import { BEFORE_BUSINESS_PROFILE_SWITCH } from "../lib/navigationGuards";
import type {
  BusinessProfile,
  BusinessProfileInput,
  FinancialPosition,
} from "../lib/types";
import { invalidateServerState } from "../lib/serverStateCache";

const selectedProfile: BusinessProfile = {
  id: 41,
  name: "Harbor Cafe",
  type: "Food business",
  availableFunds: 60_000,
  expectedMonthlyExpenses: 200_000,
  operatingDays: 26,
  largeExpenseThresholdPercent: 20,
  logoUrl: null,
  createdAt: "2026-04-10T00:00:00.000Z",
  archivedAt: null,
  isArchived: false,
  recordCount: 12,
};

const updateProfile = vi.fn<
  (id: number, input: Partial<BusinessProfileInput>) => Promise<BusinessProfile>
>();
const uploadLogo = vi.fn<(id: number, file: File) => Promise<BusinessProfile>>();
const refresh = vi.fn<() => Promise<void>>();
const getFinancialPosition = vi.fn<
  (id: number, signal?: AbortSignal) => Promise<FinancialPosition>
>();
const setExpenseRecordsCompleteThroughMonth = vi.fn<
  (id: number, month: string | null) => Promise<FinancialPosition>
>();
const toast = vi.fn<(message: string) => void>();

const financialPosition: FinancialPosition = {
  asOfDate: "2026-10-01",
  availableFunds: {
    calculatedAmount: 72_500,
    baselineAmount: 60_000,
    baselineAt: "2026-09-01T01:00:00.000Z",
    baselineDate: "2026-09-01",
    confirmedSalesAdded: 20_000,
    confirmedExpensesDeducted: 7_500,
    confirmedSalesRecordCount: 3,
    confirmedExpenseRecordCount: 2,
    asOfDate: "2026-10-01",
  },
  monthlyExpenseBasis: {
    amount: 200_000,
    source: "owner_estimate",
    sourceMonth: null,
    ownerEstimate: 200_000,
    eligibleRecordCount: 0,
    recordsCompleteThroughMonth: null,
    recordsCompleteThroughConfirmedAt: null,
  },
  previousMonth: {
    month: "2026-09",
    recordedAmount: 154_000,
    recordCount: 18,
    awaitingReviewCount: 0,
    missingBills: [],
  },
  ownerEstimate: { amount: 200_000, sourceMonth: null },
  estimateCandidate: null,
};

let businessContext: {
  profiles: BusinessProfile[];
  selected: BusinessProfile | null;
  loading: boolean;
  error: string | null;
};

vi.mock("../context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({
    ...businessContext,
    updateProfile,
    uploadLogo,
    getFinancialPosition,
    setExpenseRecordsCompleteThroughMonth,
    refresh,
  }),
}));

vi.mock("../lib/api", () => ({ api: { get: async () => ({ data: [] }) } }));

vi.mock("../components/Toast", () => ({
  useToast: () => toast,
}));

function editIdentity() {
  fireEvent.click(screen.getByRole("button", { name: "Edit business identity" }));
}

function financialPositionView(profile: BusinessProfile = selectedProfile) {
  return (
    <MemoryRouter>
      <FinancialPositionPanel key={profile.id} profile={profile} />
    </MemoryRouter>
  );
}

function renderFinancialPosition() {
  return render(financialPositionView());
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/business-profiles"]}>
      <Routes>
        <Route path="/business-profiles" element={<BusinessProfiles />} />
        <Route path="/onboarding" element={<p>Setup wizard</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  businessContext = {
    profiles: [selectedProfile],
    selected: selectedProfile,
    loading: false,
    error: null,
  };
  updateProfile.mockReset();
  updateProfile.mockResolvedValue(selectedProfile);
  uploadLogo.mockReset();
  uploadLogo.mockResolvedValue(selectedProfile);
  refresh.mockReset();
  refresh.mockResolvedValue(undefined);
  getFinancialPosition.mockReset();
  getFinancialPosition.mockResolvedValue(financialPosition);
  setExpenseRecordsCompleteThroughMonth.mockReset();
  setExpenseRecordsCompleteThroughMonth.mockResolvedValue(financialPosition);
  toast.mockReset();
  vi.restoreAllMocks();
});

describe("BusinessProfiles settings", () => {
  it("edits another business without sending its balance, estimates, or operating days", async () => {
    const other = { ...selectedProfile, id: 99, name: "Other shop" };
    businessContext.profiles.push(other);
    const onClose = vi.fn();
    render(<MemoryRouter>
      <BusinessProfileFormModal open onClose={onClose} profile={other} onSaved={vi.fn()} />
    </MemoryRouter>);

    expect(screen.queryByLabelText(/^Operating days per month/)).toBeNull();
    expect(screen.queryByLabelText(/^Opening balance/)).toBeNull();
    expect(screen.queryByText(/daily sales target/i)).toBeNull();
    expect(screen.getByRole("link", { name: "Operating schedule" })).toHaveAttribute("href", "/business-profiles/99/operating-schedule");
    fireEvent.change(screen.getByLabelText(/^Business name/), { target: { value: "Other cafe" } });
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(updateProfile).toHaveBeenCalledWith(99, { name: "Other cafe", type: other.type });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows business identity without displaying or loading financial cards", () => {
    renderPage();

    const identity = within(screen.getByRole("region", { name: "Business identity" }));
    expect(identity.getByText("Harbor Cafe")).toBeVisible();
    expect(identity.getByText("Food business")).toBeVisible();
    expect(identity.getByRole("button", { name: /change logo/i })).toBeVisible();
    expect(screen.getByRole("link", { name: "Operating schedule" })).toHaveAttribute("href", "/business-profiles/41/operating-schedule");
    expect(screen.queryByText("Starting figures")).not.toBeInTheDocument();
    expect(screen.queryByText("Recorded financial position")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Business tools" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /manage schedule/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /manage notifications/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Business name/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();

    editIdentity();
    expect(screen.queryByLabelText(/^Opening balance/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Starting monthly expense estimate/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Operating days per month/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(getFinancialPosition).not.toHaveBeenCalled();
  });

  it("updates only the selected business identity without resubmitting financial values", async () => {
    const user = userEvent.setup();
    renderPage();

    editIdentity();
    fireEvent.change(screen.getByLabelText(/^Business name/), {
      target: { value: "Harbor Coffee" },
    });

    expect(screen.getByText("Unsaved changes")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(1));
    expect(updateProfile).toHaveBeenCalledWith(41, {
      name: "Harbor Coffee",
      type: "Food business",
    });
    expect(toast).toHaveBeenCalledWith("Business profile updated");
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(screen.getByText("Harbor Coffee")).toBeVisible();
  });

  it("marks edits as dirty and Cancel restores the saved values", async () => {
    const user = userEvent.setup();
    renderPage();

    editIdentity();
    fireEvent.change(screen.getByLabelText(/^Business name/), {
      target: { value: "Temporary name" },
    });
    await user.selectOptions(screen.getByLabelText(/^Business type/), "Retail store");

    expect(screen.getByText("Unsaved changes")).toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByText("Harbor Cafe")).toBeVisible();
    expect(screen.getByText("Food business")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit business identity" })).toHaveFocus());
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it("uploads a logo while keeping profile edits unsaved", async () => {
    const user = userEvent.setup();
    const { container } = renderPage();
    editIdentity();
    const name = screen.getByLabelText(/^Business name/);
    fireEvent.change(name, { target: { value: "Unsaved cafe name" } });
    const file = new File(["logo"], "cafe.png", { type: "image/png" });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    await user.upload(input!, file);

    await waitFor(() => expect(uploadLogo).toHaveBeenCalledWith(41, file));
    expect(toast).toHaveBeenCalledWith("Logo updated");
    expect(updateProfile).not.toHaveBeenCalled();
    expect(name).toHaveValue("Unsaved cafe name");
    expect(screen.getByText("Unsaved changes")).toBeVisible();
  });

  it("blocks saving invalid values before the update call", async () => {
    const user = userEvent.setup();
    renderPage();

    editIdentity();
    fireEvent.change(screen.getByLabelText(/^Business name/), {
      target: { value: "" },
    });
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Give your business a name.",
    );
    expect(screen.getByLabelText(/^Business name/)).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it("blocks a business switch while edited values are unresolved", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderPage();

    editIdentity();
    await user.clear(screen.getByLabelText(/^Business name/));
    await user.type(screen.getByLabelText(/^Business name/), "Unsaved cafe");
    expect(screen.getByText("Unsaved changes")).toBeVisible();

    const switchEvent = new Event(BEFORE_BUSINESS_PROFILE_SWITCH, {
      cancelable: true,
    });
    expect(window.dispatchEvent(switchEvent)).toBe(false);
    expect(confirm).toHaveBeenCalledWith(
      "Leave this business profile? Your unsaved changes will be lost.",
    );
  });

  it("shows a retry state after a load failure, not the setup invitation", () => {
    businessContext = {
      profiles: [],
      selected: null,
      loading: false,
      error: "Network Error.",
    };

    renderPage();

    expect(
      screen.getByRole("heading", { name: "We couldn't load your businesses" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Continue setup" })).not.toBeInTheDocument();
  });

  it("shows the setup path only after a successful empty load", () => {
    businessContext = {
      profiles: [],
      selected: null,
      loading: false,
      error: null,
    };

    renderPage();

    expect(screen.getByText("Finish setting up your business")).toBeVisible();
    expect(screen.getByRole("link", { name: "Continue setup" })).toHaveAttribute(
      "href",
      "/onboarding",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });
});

describe("FinancialPositionPanel", () => {
  it("shows the calculated funds and the active monthly-expense source", async () => {
    renderFinancialPosition();

    expect(await screen.findByText("Recorded available funds")).toBeVisible();
    expect(screen.getByText("₱72,500.00")).toBeVisible();
    expect(screen.getByText("Your starting estimate, until you mark a past month of expenses complete.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Mark September 2026 complete" })).toBeVisible();
    expect(getFinancialPosition).toHaveBeenCalledWith(41, expect.any(AbortSignal));
  });

  it("keeps the starting estimate when past months have records but none is marked complete", async () => {
    getFinancialPosition.mockResolvedValue({
      ...financialPosition,
      monthlyExpenseBasis: {
        ...financialPosition.monthlyExpenseBasis,
        amount: 55_000,
        ownerEstimate: 55_000,
      },
      previousMonth: { ...financialPosition.previousMonth, missingBills: [{ label: "Stall rent", monthsRecorded: 3 }] },
    });
    renderFinancialPosition();

    expect(await screen.findByText("₱55,000.00")).toBeVisible();
    expect(screen.getByText("Your starting estimate, until you mark a past month of expenses complete.")).toBeVisible();
    expect(screen.getByText(/No Stall rent recorded in September 2026/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Mark September 2026 complete" })).toBeEnabled();
  });

  it("says there is no estimate yet instead of showing ₱0.00", async () => {
    getFinancialPosition.mockResolvedValue({
      ...financialPosition,
      monthlyExpenseBasis: { ...financialPosition.monthlyExpenseBasis, amount: 0, ownerEstimate: 0 },
      ownerEstimate: { amount: null, sourceMonth: null },
    });
    renderFinancialPosition();
    expect(await screen.findByText("Not set yet")).toBeVisible();
    expect(screen.getByText(/record a full month of expenses and mark it complete/i)).toBeVisible();
  });

  it("lets an owner with a complete mark switch back to the starting estimate", async () => {
    const user = userEvent.setup();
    getFinancialPosition.mockResolvedValue({
      ...financialPosition,
      monthlyExpenseBasis: {
        ...financialPosition.monthlyExpenseBasis,
        amount: 154_000,
        source: "previous_complete_month",
        sourceMonth: "2026-09",
        recordsCompleteThroughMonth: "2026-09",
        recordsCompleteThroughConfirmedAt: "2026-10-01T03:00:00.000Z",
      },
    });
    renderFinancialPosition();
    await user.click(await screen.findByRole("button", { name: "Remove mark" }));
    await waitFor(() => expect(setExpenseRecordsCompleteThroughMonth).toHaveBeenCalledWith(41, null, { replacing: "2026-09" }));
  });

  it("marks last month complete", async () => {
    const user = userEvent.setup();
    renderFinancialPosition();
    await user.click(await screen.findByRole("button", { name: "Mark September 2026 complete" }));
    await waitFor(() => expect(setExpenseRecordsCompleteThroughMonth).toHaveBeenCalledWith(41, "2026-09", {}));
  });

  it("waits for held expenses before a month can be marked", async () => {
    getFinancialPosition.mockResolvedValue({
      ...financialPosition,
      previousMonth: { ...financialPosition.previousMonth, awaitingReviewCount: 2 },
    });
    renderFinancialPosition();
    expect(await screen.findByText(/2 September 2026 expenses need review first/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Mark September 2026 complete" })).toBeDisabled();
  });

  it("marks an empty month only after the owner ticks that it had no expenses", async () => {
    const user = userEvent.setup();
    getFinancialPosition.mockResolvedValue({
      ...financialPosition,
      previousMonth: { ...financialPosition.previousMonth, recordedAmount: 0, recordCount: 0 },
    });
    renderFinancialPosition();
    const mark = await screen.findByRole("button", { name: "Mark September 2026 complete" });
    expect(mark).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /I had no expenses in September 2026/ }));
    await user.click(mark);
    await waitFor(() =>
      expect(setExpenseRecordsCompleteThroughMonth).toHaveBeenCalledWith(41, "2026-09", { noExpensesConfirmed: true }),
    );
  });

  it("does not offer to replace the starting estimate with a past month", async () => {
    getFinancialPosition.mockResolvedValue({
      ...financialPosition,
      estimateCandidate: { month: "2026-09", amount: 154_000, recordCount: 18, heldCount: 0 },
    });
    renderFinancialPosition();
    expect(await screen.findByRole("button", { name: "Mark September 2026 complete" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Use as my estimate" })).toBeNull();
  });

  it("refreshes the financial panel only for its business", async () => {
    const refreshedPosition: FinancialPosition = {
      ...financialPosition,
      availableFunds: {
        ...financialPosition.availableFunds,
        calculatedAmount: 81_000,
        confirmedSalesAdded: 28_500,
      },
    };
    getFinancialPosition
      .mockResolvedValueOnce(financialPosition)
      .mockResolvedValueOnce(refreshedPosition);
    renderFinancialPosition();

    expect(await screen.findByText("₱72,500.00")).toBeVisible();
    expect(getFinancialPosition).toHaveBeenCalledTimes(1);

    act(() => {
      invalidateServerState({
        businessProfileId: 99,
        tags: ["financial"],
      });
    });
    expect(getFinancialPosition).toHaveBeenCalledTimes(1);

    act(() => {
      invalidateServerState({
        businessProfileId: selectedProfile.id,
        tags: ["financial"],
      });
    });

    expect(await screen.findByText("₱81,000.00")).toBeVisible();
    expect(getFinancialPosition).toHaveBeenCalledTimes(2);
  });

  it("retries a failed financial-position load", async () => {
    const user = userEvent.setup();
    getFinancialPosition
      .mockRejectedValueOnce(new Error("Financial position unavailable"))
      .mockResolvedValueOnce(financialPosition);
    renderFinancialPosition();

    expect(await screen.findByRole("alert")).toHaveTextContent("Financial position unavailable");
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("₱72,500.00")).toBeVisible();
    expect(getFinancialPosition).toHaveBeenCalledTimes(2);
  });

  it("aborts the previous business financial load and ignores its late response after a switch", async () => {
    let resolvePrevious!: (position: FinancialPosition) => void;
    getFinancialPosition.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePrevious = resolve;
    }));
    const view = renderFinancialPosition();
    const previousSignal = getFinancialPosition.mock.calls[0]![1]!;
    const otherProfile = { ...selectedProfile, id: 99, name: "Other business" };
    const otherPosition: FinancialPosition = {
      ...financialPosition,
      availableFunds: { ...financialPosition.availableFunds, calculatedAmount: 12_345 },
    };
    getFinancialPosition.mockResolvedValueOnce(otherPosition);
    view.rerender(financialPositionView(otherProfile));

    expect(previousSignal.aborted).toBe(true);
    expect(await screen.findByText("₱12,345.00")).toBeVisible();
    await act(async () => resolvePrevious(financialPosition));
    expect(screen.queryByText("₱72,500.00")).not.toBeInTheDocument();
    expect(getFinancialPosition).toHaveBeenLastCalledWith(99, expect.any(AbortSignal));
  });
});
