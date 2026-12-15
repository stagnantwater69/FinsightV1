// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ManualCreateRecovery } from "./ManualCreateRecovery";

type Recovery = Parameters<typeof ManualCreateRecovery>[0]["recovery"];
const box = (overrides: Partial<Recovery>) => ({ pending: null, corrupt: false, error: null, ...overrides }) as unknown as Recovery;

describe("ManualCreateRecovery", () => {
  it("shows no notice for a pending save, only a failed save's message", () => {
    const { container, rerender } = render(<ManualCreateRecovery recovery={box({ pending: { body: { idempotencyKey: "k" } } as Recovery["pending"] })} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ManualCreateRecovery recovery={box({ error: "Network Error" })} />);
    expect(screen.getByText("Network Error")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
