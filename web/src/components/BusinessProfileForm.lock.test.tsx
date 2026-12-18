// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { BusinessProfileForm } from "./BusinessProfileForm";

vi.mock("../lib/api", () => ({
  api: { get: async () => ({ data: [] }) },
}));

describe("business identity", () => {
  it("shows saved values until Edit and restores them on Escape", () => {
    render(
      <MemoryRouter>
        <BusinessProfileForm
          initialValues={{ name: "Shop", type: "Retail", availableFunds: 1000, expectedMonthlyExpenses: 500, operatingDays: 26, largeExpenseThresholdPercent: 20 }}
          submitLabel="Save changes"
          onSubmit={vi.fn()}
          identityOnly
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("Shop")).toBeVisible();
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit business identity" }));
    const name = screen.getByLabelText(/^Business name/);
    expect(name).toHaveValue("Shop");
    expect(screen.queryByRole("button", { name: "Edit business identity" })).toBeNull();

    fireEvent.change(name, { target: { value: "New shop" } });
    expect(screen.getByText("Unsaved changes")).toBeVisible();
    fireEvent.keyDown(name, { key: "Escape" });
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();
    expect(screen.getByText("Shop")).toBeVisible();
  });
});

describe("creating a business", () => {
  it("saves the business type without asking for starter categories", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <MemoryRouter>
        <BusinessProfileForm submitLabel="Create business" onSubmit={onSubmit} />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText(/^Business name/), { target: { value: "Corner Shop" } });
    fireEvent.change(screen.getByLabelText(/^Business type/), { target: { value: "Sari-sari store" } });
    expect(screen.queryByRole("button", { name: "Choose starter categories" })).toBeNull();

    expect(screen.queryByLabelText(/^Opening balance/)).toBeNull();
    expect(screen.queryByLabelText(/^Starting monthly expense estimate/)).toBeNull();
    expect(screen.queryByText(/daily sales target/i)).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Operating days per month/), { target: { value: "24" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create business" }));
    });

    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      name: "Corner Shop", type: "Sari-sari store", operatingDays: 24, expectedMonthlyExpenses: null, availableFunds: 0,
    });
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty("starterCategoryKeys");
  });
});
