// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { BusinessNumbersFields } from "./BusinessFields";
import { EMPTY_DRAFT, applyExpensesUnsure, applyFieldUpdate, type BusinessProfileDraft } from "../lib/businessProfileDraft";

function Harness({ initial }: { initial: BusinessProfileDraft }) {
  const [draft, setDraft] = useState(initial);
  return (
    <MemoryRouter>
      <BusinessNumbersFields
        draft={draft}
        errors={{}}
        update={(k, v) => setDraft((d) => applyFieldUpdate(d, k, v))}
        setExpensesUnsure={(u) => setDraft((d) => applyExpensesUnsure(d, u))}
      />
    </MemoryRouter>
  );
}

describe("monthly estimate: not sure, and very low", () => {
  it("shows no daily target once the owner is not sure", async () => {
    render(<Harness initial={{ ...EMPTY_DRAFT, expectedMonthlyExpenses: "26000" }} />);
    await userEvent.click(screen.getByRole("checkbox", { name: "I'm not sure yet" }));
    expect(screen.getByText(/No daily sales target yet\. Record a complete month, then choose whether to use its confirmed expenses as your estimate\./)).toBeVisible();
    expect(screen.getByLabelText(/^Starting monthly expense estimate/)).toBeDisabled();
  });

  it("asks once about a very low estimate and keeps it on request", async () => {
    render(<Harness initial={{ ...EMPTY_DRAFT, expectedMonthlyExpenses: "1" }} />);
    expect(screen.getByText(/That.s very low for rent, stock, wages and bills in a month\. Keep it\?/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.queryByText(/very low/)).toBeNull();
    expect(screen.getByLabelText(/^Starting monthly expense estimate/)).toHaveValue(1);
  });
});
