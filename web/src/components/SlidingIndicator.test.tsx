// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SlidingIndicator } from "./SlidingIndicator";

// jsdom does no layout: the list is 300px wide at the origin, and each option
// is a 90x40 box at x = index * 100, y = 4.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute("role") === "tablist") return new DOMRect(0, 0, 300, 48);
    const index = Number(this.dataset.index ?? 0);
    return new DOMRect(index * 100, 4, 90, 40);
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(48);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function Tabs() {
  const [active, setActive] = useState(0);
  return (
    <div role="tablist">
      <SlidingIndicator activeKey={active} className="bg-paper" />
      {["One", "Two"].map((label, index) => (
        <button key={label} role="tab" data-index={index} aria-selected={active === index} onClick={() => setActive(index)}>
          {label}
        </button>
      ))}
    </div>
  );
}

describe("SlidingIndicator", () => {
  it("sits behind the selected option and follows a new selection", () => {
    render(<Tabs />);
    const indicator = screen.getByTestId("sliding-indicator");
    expect(indicator.style.left).toBe("0px");
    expect(indicator.style.right).toBe("210px");
    expect(indicator.style.top).toBe("4px");
    expect(indicator.style.bottom).toBe("4px");

    fireEvent.click(screen.getByRole("tab", { name: "Two" }));
    expect(indicator.style.left).toBe("100px");
    expect(indicator.style.right).toBe("110px");
  });

  it("leads with the edge nearest the new option and trails with the other", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 0;
    });
    render(<Tabs />);
    const indicator = screen.getByTestId("sliding-indicator");
    await act(async () => {});

    fireEvent.click(screen.getByRole("tab", { name: "Two" }));
    // Moving right: the right edge is quick, the left edge catches up.
    expect(indicator.style.transition).toMatch(/left 440ms.*right 260ms/);

    fireEvent.click(screen.getByRole("tab", { name: "One" }));
    expect(indicator.style.transition).toMatch(/left 260ms.*right 440ms/);
  });

  it("renders nothing when no option is selected", () => {
    function Empty() {
      return (
        <div>
          <SlidingIndicator activeKey={null} className="" />
          <button aria-pressed={false}>Off</button>
        </div>
      );
    }
    render(<Empty />);
    expect(screen.getByTestId("sliding-indicator").className).toContain("hidden");
  });
});
