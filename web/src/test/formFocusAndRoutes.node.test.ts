/**
 * Two source-level guards that jsdom cannot check (named *.node.test.ts for the
 * same reason as inkContrast.node.test.ts: they read src through node:fs).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { matchPath } from "react-router-dom";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => fs.readFileSync(path.join(SRC, file), "utf8");

describe("a focused invalid field keeps its error border", () => {
  it("the focused-input border rule skips aria-invalid fields", () => {
    const css = read("index.css").replace(/\/\*[\s\S]*?\*\//g, "");
    // Every selector list that gives a focused input/select/textarea a border colour.
    const rules = [...css.matchAll(/([^{}]*(?:input|select|textarea):focus(?:-visible)?[^{}]*)\{([^}]*)\}/g)]
      .filter(([, , body]) => /@apply[^;]*\bborder-[\w-]+/.test(body));
    expect(rules.length, "expected the focused-field border rule in index.css").toBeGreaterThan(0);
    for (const [, selectors] of rules) {
      for (const selector of selectors.split(",").map((s) => s.trim()).filter(Boolean)) {
        expect(selector, "a focus border would hide the danger border").toContain(':not([aria-invalid="true"])');
      }
    }
  });
});

describe("dashboard setup links go to real routes", () => {
  it("every SetupProgress href on the Dashboard matches a route in App.tsx", () => {
    const routes = [...read("App.tsx").matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]);
    const dashboard = read("pages/Dashboard.tsx");
    const setup = dashboard.slice(dashboard.indexOf("<SetupProgress"), dashboard.indexOf("/>", dashboard.indexOf("<SetupProgress")));
    const hrefs = [...setup.matchAll(/href:\s*(?:selected\s*\?\s*)?[`"]([^`"]+)[`"]/g)].map((m) => m[1].replace(/\$\{[^}]+\}/g, "1"));
    expect(hrefs).toContain("/records/categories");
    for (const href of hrefs) {
      expect(routes.some((route) => matchPath(route, href)), `${href} has no route`).toBe(true);
    }
  });
});
