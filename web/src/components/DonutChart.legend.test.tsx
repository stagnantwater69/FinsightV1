// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DonutChart } from "./DonutChart";

vi.mock("../context/ThemeContext", () => ({ useTheme: () => ({ theme: "light" }) }));

/**
 * The legend is the chart's readable form (name, share, amount per slice). In
 * the half-width dashboard card the old two-column grid left the legend's name
 * track at 0px beside the fixed-width donut and figure columns, so every
 * category name vanished. jsdom has no layout, so this pins the names and the
 * layout rule that lets the legend wrap under the donut instead of shrinking.
 */
describe("DonutChart legend", () => {
  const breakdown = [
    { categoryName: "Inventory and stock", total: 9000 },
    { categoryName: "Utilities", total: 2500 },
    { categoryName: "Transport", total: 500 },
  ];

  it("names every category in the legend", () => {
    render(<DonutChart breakdown={breakdown} />);
    const legend = screen.getAllByRole("listitem");
    expect(legend.map((li) => within(li).getByText(/^[A-Z][a-z]/).textContent)).toEqual([
      "Inventory and stock",
      "Utilities",
      "Transport",
    ]);
  });

  it("wraps the legend under the donut rather than squeezing its name column to zero", () => {
    render(<DonutChart breakdown={breakdown} />);
    const list = screen.getAllByRole("listitem")[0].parentElement!;
    const container = list.parentElement!;
    const classes = (el: Element) => el.className.split(/\s+/);

    // The old combination: a grid whose second track is minmax(0,1fr) beside
    // the fixed-size donut, holding a legend with fixed figure columns.
    expect(classes(container).some((c) => /grid-cols-\[auto_minmax\(0,1fr\)\]/.test(c))).toBe(false);
    expect(classes(container)).toContain("flex-wrap");
    // A non-zero flex basis is what makes the legend wrap before it shrinks.
    const basis = classes(list).find((c) => /^basis-/.test(c));
    expect(basis, "legend needs a flex basis").toBeTruthy();
    expect(basis).not.toMatch(/^basis-(0|auto|px)$/);
  });
});
