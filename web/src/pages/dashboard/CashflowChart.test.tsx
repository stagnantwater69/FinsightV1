// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { CashflowChart } from "./CashflowChart";

beforeAll(() => {
  // Recharts' ResponsiveContainer needs it; jsdom has none.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

function netFigure() {
  const label = screen.getAllByText("Net").find((el) => el.tagName === "DT")!;
  return label.nextElementSibling as HTMLElement;
}

function tableNet() {
  const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
  return rows.map((row) => within(row).getAllByRole("cell").at(-1)!.textContent);
}

describe("cashflow net", () => {
  it("reads floating residue as an even break, not a loss", () => {
    // 0.3 - (0.1 + 0.2) is about -5.5e-17 in floating point.
    render(<CashflowChart granularity="daily" points={[{ date: "2026-11-01", sales: 0.3, expenses: 0.1 + 0.2 }]} />);
    expect(netFigure()).toHaveTextContent(/^\+PHP 0$/);
    expect(netFigure().className).toContain("text-tone-brand");
    expect(tableNet()).toEqual(["+PHP 0"]);
  });

  it("keeps a one-centavo loss visible and red", () => {
    render(<CashflowChart granularity="daily" points={[{ date: "2026-11-01", sales: 100, expenses: 100.01 }]} />);
    expect(netFigure()).toHaveTextContent("−PHP 0.01");
    expect(netFigure().className).toContain("text-tone-danger");
    expect(tableNet()).toEqual(["−PHP 0.01"]);
  });
});
