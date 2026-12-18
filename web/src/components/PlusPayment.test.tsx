// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SubscriptionSummary } from "../lib/types";
import { PlusPayment } from "./PlusPayment";

const QR = "data:image/png;base64,iVBORw0KGgo=";

function summary(paymentQr: SubscriptionSummary["paymentQr"]) {
  return {
    plan: "FREE",
    catalogue: { plus: { priceCentavos: 19900, periodDays: 30 } },
    payments: [],
    paymentAccounts: { GOTYME: { name: "Test GoTyme Owner", number: "09000000001" }, MAYA: { name: "Test Maya Owner", number: "09000000002" } },
    paymentQr,
  } as unknown as SubscriptionSummary;
}

describe("Pro payment QR codes", () => {
  it("shows a QR beside the account that has one", () => {
    render(<PlusPayment summary={summary({ GOTYME: QR, MAYA: null })} onSent={() => {}} />);
    expect(screen.getByRole("img", { name: "GoTyme QR code for Test GoTyme Owner" })).toHaveAttribute("src", QR);
    expect(screen.queryByRole("img", { name: /Maya QR code/ })).toBeNull();
  });

  it("shows names and numbers only when no QR is uploaded", () => {
    render(<PlusPayment summary={summary({ GOTYME: null, MAYA: null })} onSent={() => {}} />);
    expect(screen.getByText("09000000001")).toBeInTheDocument();
    expect(screen.getByDisplayValue(/^199(?:\.00)?$/)).toBeInTheDocument();
    expect(screen.getByText(/Pro runs 30 days/)).toHaveTextContent(/199/);
    expect(screen.queryByRole("img")).toBeNull();
  });
});
