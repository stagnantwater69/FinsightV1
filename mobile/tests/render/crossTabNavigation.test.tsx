// Opening a screen in another tab must leave a way back. Real React Navigation routers (tabs around one
// stack per tab, with the stacks' real root screens) stand in for native-stack/bottom-tabs, not a device.
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react-native";
import { Text, View } from "react-native";

vi.mock("@react-navigation/native", async () => await import("@react-navigation/core"));

const core = await import("@react-navigation/core");
const { BaseNavigationContainer, StackRouter, TabRouter, createNavigationContainerRef, createNavigatorFactory, useNavigationBuilder } = core;
const { openInTab } = await import("../../src/navigation/openInTab");
const { recordsTabPressAction, RECORDS_LIST_SCREEN } = await import("../../src/lib/tabSelection");
const { isFullscreenSubpage } = await import("../../src/lib/subpageNavigation");

// Routes stay mounted once shown, as native-stack and bottom-tabs keep them; tabs mount lazily, like bottom-tabs.
function routeNavigator(router: typeof StackRouter | typeof TabRouter, lazy: boolean) {
  return function Navigator(props: { children: React.ReactNode; initialRouteName?: string }) {
    const { state, descriptors, NavigationContent } = useNavigationBuilder(router as typeof StackRouter, props);
    const visited = React.useRef(new Set<string>());
    visited.current.add(state.routes[state.index].key);
    return <NavigationContent>{state.routes.map((route) => lazy && !visited.current.has(route.key) ? null : (
      <View key={route.key}>{descriptors[route.key].render()}</View>
    ))}</NavigationContent>;
  };
}
const Stack = createNavigatorFactory(routeNavigator(StackRouter, false))();
const Tabs = createNavigatorFactory(routeNavigator(TabRouter, true))();

// Every screen reports whether it can go back: the native header draws its arrow from the same answer.
const Probe = ({ navigation, route }: { navigation: { canGoBack(): boolean }; route: { name: string } }) =>
  <Text>{`${route.name}${navigation.canGoBack() ? " (back)" : ""}`}</Text>;

// No initialRouteName on any stack, as in App.tsx: the first screen listed is each tab's root.
const STACKS = {
  Dashboard: ["DashboardHome", "PaymentCalendar", "Notifications"],
  Records: ["RecordsList", "AddExpense", "AddSales", "EditRecord", "ImportCsv"],
  Insights: ["ExpenseBehavior", "SpendingImpact", "RecoveryTarget", "RecurringSchedule"],
  More: ["MoreHome", "Settings", "BusinessProfileForm", "OperatingSchedule"],
} as const;
type Tab = keyof typeof STACKS;
const stackFor = (tab: Tab) => function TabStack() {
  return <Stack.Navigator>{STACKS[tab].map((name) => <Stack.Screen key={name} name={name} component={Probe as never} />)}</Stack.Navigator>;
};
const TAB_STACKS = { Dashboard: stackFor("Dashboard"), Records: stackFor("Records"), Insights: stackFor("Insights"), More: stackFor("More") };

async function app() {
  const nav = createNavigationContainerRef<Record<string, object | undefined>>();
  await render(<BaseNavigationContainer ref={nav}>
    <Tabs.Navigator initialRouteName="Dashboard">
      {(Object.keys(STACKS) as Tab[]).map((tab) => <Tabs.Screen key={tab} name={tab} component={TAB_STACKS[tab]} />)}
    </Tabs.Navigator>
  </BaseNavigationContainer>);
  const tabRoute = (tab: Tab) => nav.getRootState()!.routes.find((route) => route.name === tab)!;
  const routes = (tab: Tab) => (tabRoute(tab).state?.routes ?? []).map((route) => route.name);
  const run = (fn: () => void) => act(() => { fn(); });
  return {
    nav, routes,
    open: (tab: Tab, screen: string, params?: object) => run(() => (openInTab as (n: unknown, t: string, s: string, p?: object) => void)(nav, tab, screen, params)),
    // The "+" menu: App.tsx's openInRecords.
    quickAdd: (screen: "AddSales" | "AddExpense") => run(() => openInTab(nav, "Records", screen)),
    back: () => run(() => nav.goBack()),
    /** A tab-bar press: Records' own listener (App.tsx), then FloatingTabBar's default for every tab. */
    pressTab: (tab: Tab) => run(() => {
      const route = tabRoute(tab);
      const focused = nav.getRootState()!.routes[nav.getRootState()!.index]!.name === tab;
      if (tab === "Records") {
        const sticky = (route.params as { screen?: string } | undefined)?.screen;
        if (recordsTabPressAction(focused, sticky) === "reset-to-list") { openInTab(nav, "Records", RECORDS_LIST_SCREEN); return; }
      }
      if (!focused) (nav.navigate as (name: string, params?: object) => void)(route.name, route.params);
    }),
    focused: () => nav.getCurrentRoute()?.name,
    canGoBack: () => nav.canGoBack(),
  };
}

describe("the reported bug: + > Add sale, another tab, + > Add sale", () => {
  it("keeps the Records list under Add sales, so back is there both times", async () => {
    const a = await app();
    await a.quickAdd("AddSales");
    expect(a.routes("Records")).toEqual(["RecordsList", "AddSales"]);
    expect(a.canGoBack()).toBe(true);
    await a.pressTab("Insights");
    await a.quickAdd("AddSales");
    expect(a.focused()).toBe("AddSales");
    expect(a.routes("Records")).toEqual(["RecordsList", "AddSales"]);
    expect(a.canGoBack()).toBe(true);
    await a.back();
    expect(a.focused()).toBe("RecordsList");
  });

  it("does the same after the first Add sale was closed with back", async () => {
    const a = await app();
    await a.quickAdd("AddSales");
    await a.back();
    expect(a.routes("Records")).toEqual(["RecordsList"]);
    await a.pressTab("More");
    await a.quickAdd("AddSales");
    expect(a.routes("Records")).toEqual(["RecordsList", "AddSales"]);
  });

  it("does not stack a second Add sales when it is opened again while showing", async () => {
    const a = await app();
    await a.quickAdd("AddSales");
    await a.quickAdd("AddSales");
    expect(a.routes("Records")).toEqual(["RecordsList", "AddSales"]);
  });
});

describe.each<[Tab, string, Tab]>([
  ["Records", "EditRecord", "Dashboard"],
  ["Insights", "RecoveryTarget", "Dashboard"],
  ["Insights", "RecurringSchedule", "Dashboard"],
  ["More", "OperatingSchedule", "Insights"],
  ["Dashboard", "PaymentCalendar", "Records"],
])("opening %s > %s from %s", (tab, screen, from) => {
  it("lands on top of the tab's root, with back returning to the root", async () => {
    const a = await app();
    await a.pressTab(from);
    await a.open(tab, screen);
    expect(a.focused()).toBe(screen);
    expect(a.routes(tab)).toEqual([STACKS[tab][0], screen]);
    expect(a.canGoBack()).toBe(true);
    await a.back();
    expect(a.focused()).toBe(STACKS[tab][0]);
  });
});

describe("the trapped case: Home's recovery card opens the business profile form in More", () => {
  it("has a back control even though More hides the tab bar there", async () => {
    const a = await app();
    await a.open("More", "BusinessProfileForm", { profile: { id: 1 } });
    expect(isFullscreenSubpage("More", a.focused())).toBe(true);
    expect(a.routes("More")).toEqual(["MoreHome", "BusinessProfileForm"]);
    expect(a.canGoBack()).toBe(true);
    await a.back();
    expect(a.focused()).toBe("MoreHome");
  });
});

describe.each<[Tab, string, Tab]>([
  ["Records", "AddExpense", "Dashboard"],
  ["Insights", "SpendingImpact", "Dashboard"],
  ["More", "Settings", "Dashboard"],
  ["Dashboard", "PaymentCalendar", "More"],
])("tapping %s after %s was opened there and closed", (tab, screen, from) => {
  it("shows the tab's root, not the closed screen again", async () => {
    const a = await app();
    await a.pressTab(from);
    await a.open(tab, screen);
    await a.back();
    await a.pressTab(from);
    await a.pressTab(tab);
    expect(a.focused()).toBe(STACKS[tab][0]);
    expect(a.routes(tab)).toEqual([STACKS[tab][0]]);
  });
});

describe("the Records tab keeps its own rules", () => {
  it("pressing Records while on Add sales lands on the list", async () => {
    const a = await app();
    await a.quickAdd("AddSales");
    await a.pressTab("Records");
    expect(a.focused()).toBe("RecordsList");
  });

  it("returning to Records after a + screen was left open lands on the list, with the form kept under it", async () => {
    const a = await app();
    await a.quickAdd("AddExpense");
    await a.pressTab("Dashboard");
    await a.pressTab("Records");
    expect(a.focused()).toBe("RecordsList");
    expect(a.routes("Records")).toEqual(["RecordsList", "AddExpense", "RecordsList"]);
  });
});
