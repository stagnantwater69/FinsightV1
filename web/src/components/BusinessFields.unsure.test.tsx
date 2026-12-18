// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { BusinessProfileForm } from "./BusinessProfileForm";

describe("editing a business with legacy starting figures", () => {
  it.each([null, 1, 26000])("allows edits without prompting about estimate %s", async (expectedMonthlyExpenses) => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(
      <MemoryRouter>
        <BusinessProfileForm
          compact
          submitLabel="Save changes"
          onSubmit={save}
          initialValues={{
            name: "Cafe", type: "Food business", expectedMonthlyExpenses, operatingDays: 26,
            availableFunds: 100, largeExpenseThresholdPercent: 20,
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/daily sales target|very low|starting figures/i)).toBeNull();
    expect(screen.queryByLabelText(/^Starting monthly expense estimate/)).toBeNull();
    expect(screen.queryByLabelText(/^Operating days per month/)).toBeNull();
    await userEvent.type(screen.getByLabelText(/^Business name/), " 2");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: "Cafe 2", type: "Food business" }));
  });
});
