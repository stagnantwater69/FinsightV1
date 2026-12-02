import type { TabStacks } from "./types";

/** Anything with React Navigation's navigate(): a screen's navigation prop, useNavigation(), or the container ref. */
type Navigates = { navigate(...args: never[]): void };

/**
 * Opens a screen in another tab ON TOP of that tab's root, never as the root.
 *
 * WHY. `navigate("Records", { screen: "AddSales" })` into a tab whose stack has
 * not mounted yet builds that stack as `[AddSales]` alone (React Navigation's
 * getStateFromParams). A stack of one draws no back arrow, `goBack()` after a
 * save leaves the Records tab, and the stale form stays as the tab's root, so
 * the next + > Add sale opens it again with no way back. On a More screen,
 * where the tab bar is hidden, the owner was left with no way out at all.
 * `initial: false` makes the root screen (RecordsList, DashboardHome,
 * ExpenseBehavior, MoreHome) the first route and pushes the target above it.
 *
 * Every cross-tab navigation goes through here; tests/crossTabNavigation.test.ts
 * fails on a raw `navigate("<Tab>", { screen })` anywhere else.
 */
export function openInTab<Tab extends keyof TabStacks, Screen extends keyof TabStacks[Tab] & string>(
  navigation: Navigates,
  tab: Tab,
  screen: Screen,
  params?: TabStacks[Tab][Screen],
): void {
  const navigate = navigation.navigate as unknown as (tab: string, nested: { screen: string; initial: false; params?: object }) => void;
  navigate(tab, { screen, initial: false, ...(params !== undefined ? { params: params as object } : {}) });
}
