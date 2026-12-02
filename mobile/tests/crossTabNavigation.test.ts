import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";

/**
 * Every navigation into another tab's stack goes through openInTab.
 *
 * A raw `navigate("Records", { screen: "AddSales" })` into a tab that has not
 * mounted builds that stack with the screen as its only route: no back arrow,
 * and on a More screen no tab bar either, so the owner is stuck. openInTab adds
 * `initial: false`, which keeps the tab's root underneath. See
 * src/navigation/openInTab.ts, and tests/render/crossTabNavigation.test.tsx for
 * the behaviour itself.
 */

const ROOT = join(__dirname, "..");
const HELPER = join("src", "navigation", "openInTab.ts");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** `navigate("<Tab>", {` or `CommonActions.navigate("<Tab>", {`, with comments removed first. */
const RAW_CROSS_TAB = /navigate\(\s*["'`](Records|Insights|More|Dashboard)["'`]\s*,\s*\{/g;
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function rawCrossTabCalls(): string[] {
  const files = [...sourceFiles(join(ROOT, "src")), join(ROOT, "App.tsx")];
  return files.flatMap((file) => {
    if (file.endsWith(HELPER)) return [];
    const source = withoutComments(readFileSync(file, "utf8"));
    return [...source.matchAll(RAW_CROSS_TAB)].map((m) => `${file.slice(ROOT.length + 1)}:${source.slice(0, m.index).split("\n").length} ${m[0]}`);
  });
}

describe("cross-tab navigation", () => {
  it("goes through openInTab everywhere", () => {
    expect(rawCrossTabCalls()).toEqual([]);
  });

  it("recognises the raw form it guards against", () => {
    const sample = withoutComments(`
      // navigate("Records", { screen: "AddSales" }) in a comment is fine
      navigation.navigate("More", {
        screen: "BusinessProfileForm",
      });
      navigationRef.dispatch(CommonActions.navigate("Records", { screen }));
      navigation.navigate("Records");
    `);
    expect([...sample.matchAll(RAW_CROSS_TAB)].map((m) => m[1])).toEqual(["More", "Records"]);
  });
});
