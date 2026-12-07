// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { InfoTip } from "./InfoTip";

function setup() {
  render(
    // A label parent: the popup is portalled out so its clicks can't reach it.
    <label>
      Net
      <InfoTip title="What Net means" label="About Net">
        <p>Sales minus confirmed expenses.</p>
      </InfoTip>
    </label>,
  );
  return { user: userEvent.setup(), trigger: screen.getByRole("button", { name: "About Net" }) };
}

describe("InfoTip", () => {
  it("opens a centred popup named after its title, outside the (i)'s parent", async () => {
    const { user, trigger } = setup();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "What Net means" });
    expect(dialog).toHaveTextContent("Sales minus confirmed expenses.");
    expect(dialog.parentElement).toBe(document.body);
  });

  it("closes on the close button and on Escape, returning focus to the (i)", async () => {
    const { user, trigger } = setup();
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    // The browser fires `cancel` on the dialog for Escape.
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("closes on a backdrop click", async () => {
    const { user, trigger } = setup();
    await user.click(trigger);
    // A click on the <dialog> element itself is a click on its backdrop.
    await user.click(screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
