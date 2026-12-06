// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { SettingsLayout } from "./SettingsTabs";
import { PageHead } from "./ui";

function app(entry: string | { pathname: string; state: unknown }) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route element={<SettingsLayout />}>
          <Route path="/profile" element={<PageHead title="My profile" />} />
          <Route path="/business-profiles" element={<PageHead title="Business profile" />} />
          <Route path="/settings/appearance" element={<PageHead title="Appearance" />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("settings tabs", () => {
  it("are not shown on My profile or Business profile opened from elsewhere", () => {
    app("/profile");
    expect(screen.queryByRole("navigation", { name: "Settings" })).not.toBeInTheDocument();
  });

  it("stay while moving between tabs inside Settings", () => {
    app("/settings/appearance");
    expect(screen.getByRole("navigation", { name: "Settings" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Business profile" }));
    expect(screen.getByRole("heading", { name: "Business profile" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Settings" })).toBeInTheDocument();
  });
});
