// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ReceiptResultNotes } from "./ReceiptResultNotes";

it("says a photo may not be a receipt even when there are no other warnings", () => {
  render(<ReceiptResultNotes warnings={[]} notReceipt />);
  expect(screen.getByText("This may not be a receipt. Check every field before saving.")).toBeInTheDocument();
});

it("shows nothing for a receipt with no warnings", () => {
  const { container } = render(<ReceiptResultNotes warnings={[]} />);
  expect(container).toBeEmptyDOMElement();
});
