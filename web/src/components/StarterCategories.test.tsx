// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BusinessProfileForm } from "./BusinessProfileForm";
import { Onboarding } from "../pages/Onboarding";

const { get, createProfile } = vi.hoisted(() => ({ get: vi.fn(), createProfile: vi.fn() }));
vi.mock("../lib/api", () => ({ api: { get } }));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ profile: null }) }));
vi.mock("../context/BusinessProfileContext", () => ({ useBusinessProfiles: () => ({ profiles: [], createProfile, loading: false }) }));
vi.mock("./ConfirmDialog", () => ({ useConfirm: () => vi.fn() }));

const categories = [
  { key: "inventory", name: "Inventory", description: "Goods for resale." },
  { key: "rent", name: "Rent", description: "Rent for the business space." },
];

function fillBasics() {
  fireEvent.change(screen.getByLabelText(/^Business name/), { target: { value: "Corner Shop" } });
  fireEvent.change(screen.getByLabelText(/^Business type/), { target: { value: "Sari-sari store" } });
}

function form() {
  const submit = vi.fn().mockResolvedValue(undefined);
  render(<MemoryRouter><BusinessProfileForm submitLabel="Create business" onSubmit={submit} /></MemoryRouter>);
  fillBasics();
  fireEvent.change(screen.getByLabelText(/^Opening balance/), { target: { value: "1000" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /not sure yet/i }));
  return submit;
}

const toggle = () => fireEvent.click(screen.getByRole("button", { name: /suggested expense categories/i }));
const submit = async () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create business" })); });

describe("optional starter categories", () => {
  beforeEach(() => {
    get.mockReset().mockResolvedValue({ data: { categories } });
    createProfile.mockReset().mockResolvedValue({ id: 10 });
  });

  it("requests suggestions only on demand and sends only the owner's selection when collapsed", async () => {
    const save = form();
    expect(get).not.toHaveBeenCalled();
    toggle();
    const inventory = await screen.findByRole("checkbox", { name: "Inventory" });
    expect(get).toHaveBeenCalledWith("/business-profiles/starter-categories", expect.objectContaining({
      params: { type: "Sari-sari store" }, signal: expect.any(AbortSignal),
    }));
    expect(inventory).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(inventory).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(inventory).not.toBeChecked();
    fireEvent.click(inventory);
    toggle();
    await submit();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ starterCategoryKeys: ["inventory"] }));
  });

  it("discards a late response and clears previous choices when switching types", async () => {
    const save = form();
    let resolve!: (data: unknown) => void;
    get.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    toggle();
    fireEvent.change(screen.getByLabelText(/^Business type/), { target: { value: "Services" } });
    toggle();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Rent" }));
    await act(async () => { resolve({ data: { categories: [{ key: "fuel", name: "Fuel", description: "Gas." }] } }); });
    expect(screen.queryByText("Fuel")).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Business type/), { target: { value: "Food business" } });
    await submit();
    expect(save.mock.calls[0][0]).not.toHaveProperty("starterCategoryKeys");
  });

  it("keeps creation available if suggestions fail", async () => {
    get.mockRejectedValueOnce(new Error("offline"));
    const save = form();
    toggle();
    expect(await screen.findByRole("button", { name: "Retry" })).toBeVisible();
    await submit();
    expect(save.mock.calls[0][0]).not.toHaveProperty("starterCategoryKeys");
  });

  it("does not offer creation-only choices on an edited business", () => {
    render(<MemoryRouter><BusinessProfileForm submitLabel="Save" onSubmit={vi.fn()} initialValues={{
      name: "Corner Shop", type: "Retail store", availableFunds: 0, expectedMonthlyExpenses: null,
      operatingDays: 24, largeExpenseThresholdPercent: 20,
    }} /></MemoryRouter>);
    expect(screen.queryByRole("button", { name: /suggested expense categories/i })).toBeNull();
  });

  it("forwards explicit selections from onboarding", async () => {
    render(<MemoryRouter><Onboarding /></MemoryRouter>);
    fillBasics();
    toggle();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Rent" }));
    fireEvent.click(screen.getByRole("button", { name: "Create my business" }));
    await waitFor(() => expect(createProfile).toHaveBeenCalledWith(expect.objectContaining({ starterCategoryKeys: ["rent"] })));
  });
});
