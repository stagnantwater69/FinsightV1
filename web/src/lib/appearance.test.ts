// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, applyAppearance, isOwnBackgroundUsable, readAppearance } from "./appearance";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("style");
});

describe("appearance", () => {
  it("writes nothing for the defaults, so the stylesheet's theme values stay in charge", () => {
    applyAppearance(DEFAULT_APPEARANCE, "light");
    expect(document.documentElement.getAttribute("style") ?? "").toBe("");
  });

  it("fills controls with the dark half in Light and the light half in Dark, with readable ink", () => {
    const pine = { ...DEFAULT_APPEARANCE, primary: "#1f4a3a", secondary: "#bfd6c8" };
    applyAppearance(pine, "light");
    expect(document.documentElement.style.getPropertyValue("--control")).toBe("31 74 58");
    expect(document.documentElement.style.getPropertyValue("--on-control")).toBe("250 250 248");
    applyAppearance(pine, "dark");
    expect(document.documentElement.style.getPropertyValue("--control")).toBe("191 214 200");
    expect(document.documentElement.style.getPropertyValue("--on-control")).toBe("20 20 20");
  });

  it("refuses a custom page colour too dark for Light's secondary text, and ignores it in Dark", () => {
    expect(isOwnBackgroundUsable("#edede9")).toBe(true);
    expect(isOwnBackgroundUsable("#555555")).toBe(false);
    applyAppearance({ ...DEFAULT_APPEARANCE, ownBackground: "#edede9" }, "dark");
    expect(document.documentElement.style.getPropertyValue("--paper-50")).toBe("");
  });

  it("drops malformed saved values back to their defaults", () => {
    localStorage.setItem("finsight.appearance", JSON.stringify({ primary: "red", roundness: 400, textSize: "huge", glow: "x" }));
    const a = readAppearance();
    expect(a.primary).toBe(DEFAULT_APPEARANCE.primary);
    expect(a.roundness).toBe(24);
    expect(a.textSize).toBe("m");
    expect(a.glow).toBe(0);
  });
});

describe("theme cycle", () => {
  it("steps Light → Dark → Classic → Light, and Classic takes the light half of a palette", async () => {
    const { nextTheme } = await import("../context/ThemeContext");
    expect(nextTheme("light")).toBe("dark");
    expect(nextTheme("dark")).toBe("classic");
    expect(nextTheme("classic")).toBe("light");
    expect(nextTheme(undefined)).toBe("light");
    applyAppearance({ ...DEFAULT_APPEARANCE, primary: "#1f4a3a", secondary: "#bfd6c8" }, "classic");
    expect(document.documentElement.style.getPropertyValue("--control")).toBe("31 74 58");
  });
});
