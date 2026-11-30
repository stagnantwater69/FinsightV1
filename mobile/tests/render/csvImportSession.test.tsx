// D12: a finished CSV import must not reappear as a later session's result. Real React Navigation
// routers (tabs around the Records stack) drive the screen; they stand in for native-stack/bottom-tabs, not a device.
import { testScreen } from "./support/screen";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { BackHandler, Text, View } from "react-native";
import * as fixtures from "./support/fixtures";

const upload = vi.fn();
const post = vi.fn();
const get = vi.fn();
const remove = vi.fn();
const document = vi.fn();
vi.mock("../../src/lib/api", () => ({
  api: { upload, post, get, delete: remove },
  getFieldErrors: (error: { fieldErrors?: Record<string, string> } | null) => error?.fieldErrors ?? {},
}));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: document }));
vi.mock("@react-navigation/native", async () => await import("@react-navigation/core"));
vi.mock("../../src/context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: fixtures.businessProfile, categories: fixtures.categories }),
}));

const core = await import("@react-navigation/core");
const { BaseNavigationContainer, CommonActions, StackRouter, TabRouter, createNavigationContainerRef, createNavigatorFactory, useNavigationBuilder } = core;
const { ThemeProvider } = await import("../../src/context/ThemeContext");
const { ImportCsvScreen: TypedImportCsvScreen } = await import("../../src/screens/records/ImportCsvScreen");
const ImportCsvScreen = testScreen(TypedImportCsvScreen) as React.ComponentType<object>;

// Routes stay mounted once shown, as native-stack and bottom-tabs keep them; tabs mount lazily, like bottom-tabs.
function routeNavigator(router: typeof StackRouter | typeof TabRouter, prefix: string) {
  return function Navigator(props: { children: React.ReactNode; initialRouteName?: string }) {
    const { state, descriptors, NavigationContent } = useNavigationBuilder(router as typeof StackRouter, props);
    const visited = React.useRef(new Set<string>());
    visited.current.add(state.routes[state.index].key);
    return <NavigationContent>{state.routes.map((route, index) => prefix === "tab" && !visited.current.has(route.key) ? null : (
      <View key={route.key} testID={index === state.index ? `${prefix}-shown` : `${prefix}-hidden`}>{descriptors[route.key].render()}</View>
    ))}</NavigationContent>;
  };
}
const Stack = createNavigatorFactory(routeNavigator(StackRouter, "records"))();
const Tabs = createNavigatorFactory(routeNavigator(TabRouter, "tab"))();
const RecordsList = () => <Text>Records list</Text>;
const Home = () => <Text>Home screen</Text>;
// No initialRouteName, as in App.tsx: a cold "+" > Import builds the stack as [ImportCsv].
const Records = () => <Stack.Navigator>
  <Stack.Screen name="RecordsList" component={RecordsList} />
  <Stack.Screen name="ImportCsv" component={ImportCsvScreen} />
</Stack.Navigator>;

const mapping = { date: "date", description: "description", amount: "amount", category: "category", vendor: "vendor" };
const sample = Array.from({ length: 3 }, (_, index) => ({
  date: "2026-09-01", description: `Coffee order ${index + 1}`, amount: `${100 + index}`, category: "Stock", vendor: "Synthetic supplier",
}));
const stageId = (n: number) => `12345678-1234-4123-8123-00000000000${n}`;
let stages = 0;

let backListeners: Array<() => boolean | null | undefined> = [];
const hardwareBack = () => act(() => { backListeners.at(-1)?.(); });

async function app(start: Start) {
  const nav = createNavigationContainerRef();
  const q = await render(<ThemeProvider initialMode="light">
    <BaseNavigationContainer ref={nav}>
      <Tabs.Navigator initialRouteName="Home">
        <Tabs.Screen name="Home" component={Home} />
        <Tabs.Screen name="Records" component={Records} />
      </Tabs.Navigator>
    </BaseNavigationContainer>
  </ThemeProvider>);
  // The same actions App.tsx dispatches: the "+" menu's openInRecords, a tab press, and the Records tab's reset-to-list.
  const go = (action: ReturnType<typeof CommonActions.navigate>) => act(() => { nav.dispatch(action); });
  const shown = () => within(within(q.getByTestId("tab-shown")).queryByTestId("records-shown") ?? q.getByTestId("tab-shown"));
  if (start === "Records visited first") { await go(CommonActions.navigate("Records")); await go(CommonActions.navigate("Home")); }
  return {
    q, nav, shown,
    openImport: () => go(CommonActions.navigate("Records", { screen: "ImportCsv" })),
    openHome: () => go(CommonActions.navigate("Home")),
    openRecordsList: () => go(CommonActions.navigate("Records", { screen: "RecordsList" })),
  };
}

async function stageFile(shown: () => ReturnType<typeof within>) {
  const calls = post.mock.calls.length;
  await fireEvent.press(shown().getByRole("button", { name: "Choose a CSV file" }));
  await waitFor(() => expect(post.mock.calls.length).toBe(calls + 1));
  await waitFor(() => expect(shown().getByRole("button", { name: "Check & continue" })).toBeEnabled());
}

async function completeImport(shown: () => ReturnType<typeof within>) {
  await stageFile(shown);
  await fireEvent.press(shown().getByRole("button", { name: "Check & continue" }));
  await waitFor(() => expect(shown().getByRole("button", { name: /^Import [\d,]+ records?$/ })).toBeEnabled());
  await fireEvent.press(shown().getByRole("button", { name: /^Import [\d,]+ records?$/ }));
  await waitFor(() => expect(shown().getByText("Import complete")).toBeTruthy());
}

type Start = "cold start" | "Records visited first";
let unhandled: { mock: { calls: unknown[][] } };

const routeNames = (nav: ReturnType<typeof createNavigationContainerRef>) =>
  (nav.getRootState()?.routes.find((route) => route.name === "Records")?.state?.routes ?? []).map((route) => route.name);

beforeEach(() => {
  stages = 0;
  backListeners = [];
  upload.mockReset(); post.mockReset(); get.mockReset(); remove.mockReset(); document.mockReset();
  vi.spyOn(BackHandler, "addEventListener").mockImplementation((_event, listener) => {
    const entry = () => listener({ type: "hardwareBackPress", timeStamp: 0 } as never);
    backListeners.push(entry);
    return { remove: () => { backListeners = backListeners.filter((item) => item !== entry); } };
  });
  document.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///synthetic-records.csv", name: "synthetic-records.csv", size: 2_000, mimeType: "text/csv" }] });
  upload.mockImplementation(async () => ({
    stagedUploadId: stageId(++stages), stageExpiresAt: "2099-10-12T00:00:00.000Z",
    headers: Object.keys(mapping), previewRows: sample, totalRows: 3, suggestedMapping: mapping,
  }));
  post.mockImplementation(async (path: string) => path.endsWith("confirm")
    ? { imported: 3, totalRows: 3, skippedCount: 0, skipped: [], importedExpenses: 3, importedSales: 0 }
    : {
      headers: Object.keys(mapping), previewRows: sample, totalRows: 3, suggestedMapping: mapping,
      validation: { validRows: 3, invalidRows: 0, skipped: [], skippedTruncated: false, possibleDuplicateRows: 0, duplicateRows: [], duplicateRowsTruncated: false },
      reviewRows: [], reviewRowsTruncated: false,
      categorySummary: { newCategories: [], uncategorised: 0, fromFile: 3, suggested: 0 },
    });
  remove.mockResolvedValue({});
  unhandled = vi.spyOn(console, "error");
});
afterEach(() => {
  const calls = unhandled.mock.calls.filter((call) => String(call[0]).includes("was not handled"));
  vi.restoreAllMocks();
  expect(calls, "unhandled navigation actions").toEqual([]);
});

// Assertions count matches rather than print elements: printing a mounted screen walks React Navigation's
// context defaults, whose getters throw and hide the real failure.
describe.each<Start>(["cold start", "Records visited first"])("CSV import sessions across navigation (D12), %s", (start) => {
  it("never shows an earlier import's result after a later import is cancelled and Back is pressed", async () => {
    const { q, nav, shown, openImport, openHome, openRecordsList } = await app(start);
    await openImport();
    await completeImport(shown);
    expect(shown().getByText(/Imported 3 of 3 rows/)).toBeTruthy();

    // Done is not pressed: the owner leaves through the tab bar and comes back to Records.
    await openHome();
    await openRecordsList();
    expect(shown().getByText("Records list")).toBeTruthy();

    // A new import through the "+" menu starts at Step 1 and stages a file.
    await openImport();
    expect(shown().queryAllByText("Import complete").length, "on screen: Import complete").toBe(0);
    await stageFile(shown);
    await fireEvent.press(shown().getByRole("button", { name: /^Row 2, Coffee order 1\. Edit this row\./ }));
    await hardwareBack();
    await fireEvent.press(shown().getByRole("button", { name: "Discard edit" }));

    // The new session is cancelled and its staging purged; the confirmed one is not touched.
    await waitFor(() => expect(remove).toHaveBeenCalledWith(`/records/csv-imports/stages/${stageId(2)}`, undefined, expect.anything()));
    expect(remove).not.toHaveBeenCalledWith(`/records/csv-imports/stages/${stageId(1)}`, undefined, expect.anything());
    expect(post.mock.calls.filter(([path]) => path.endsWith("confirm"))).toHaveLength(1);
    expect(shown().getByText("Records list")).toBeTruthy();
    expect(shown().queryAllByText("Import complete").length, "on screen: Import complete").toBe(0);

    // Back leaves Records for the tab it came from: nothing is left under the list, least of all the old result.
    await act(() => { nav.goBack(); });
    expect(shown().queryAllByText("Import complete").length, "on screen after Back: Import complete").toBe(0);
    expect(shown().getByText("Home screen")).toBeTruthy();
    expect(q.queryAllByText("Import complete").length, "mounted anywhere: Import complete").toBe(0);
    expect(q.queryAllByText(/Imported 3 of 3 rows/).length, "mounted anywhere: /Imported 3 of 3 rows/").toBe(0);
    expect(routeNames(nav)).toEqual(["RecordsList"]);
  });

  it("opens a fresh Step 1 from the + menu instead of the result left on top of Records", async () => {
    const { q, shown, openImport, openHome } = await app(start);
    await openImport();
    await completeImport(shown);
    await openHome();
    await openImport();
    expect(shown().getByRole("button", { name: "Choose a CSV file" })).toBeTruthy();
    expect(q.queryAllByText("Import complete").length, "mounted anywhere: Import complete").toBe(0);
  });

  it("keeps a completed import's own result on screen until the owner leaves it, and Done leaves nothing stranded", async () => {
    const { q, nav, shown, openImport } = await app(start);
    await openImport();
    await completeImport(shown);
    expect(shown().getByText("Import complete")).toBeTruthy();
    expect(shown().getByText(/Imported 3 of 3 rows/)).toBeTruthy();
    expect(remove).not.toHaveBeenCalled();
    await fireEvent.press(shown().getByRole("button", { name: "Done" }));
    // Done goes back: to the list when one is underneath, otherwise out of Records to Home.
    expect(shown().getByText(start === "cold start" ? "Home screen" : "Records list")).toBeTruthy();
    expect(q.queryAllByText("Import complete").length, "mounted anywhere: Import complete").toBe(0);
    expect(routeNames(nav)).toEqual(["RecordsList"]);
  });

  // The Records tab's reset-to-list pushes a fresh list over the result; leaving it must not leave a second list behind.
  it("leaves a single list when the Records tab is pressed on a completed import", async () => {
    const { q, nav, shown, openImport, openRecordsList } = await app(start);
    await openImport();
    await completeImport(shown);
    await openRecordsList();
    expect(shown().getByText("Records list")).toBeTruthy();
    expect(routeNames(nav)).toEqual(["RecordsList"]);
    expect(post.mock.calls.filter(([path]) => path.endsWith("confirm"))).toHaveLength(1);
    expect(remove).not.toHaveBeenCalled();
    await act(() => { nav.goBack(); });
    expect(shown().getByText("Home screen")).toBeTruthy();
    expect(q.queryAllByText("Import complete").length, "mounted anywhere: Import complete").toBe(0);
  });

  it("keeps an import in progress under the list when the Records tab is pressed", async () => {
    const { nav, shown, openImport, openRecordsList } = await app(start);
    await openImport();
    await stageFile(shown);
    await openRecordsList();
    expect(shown().getByText("Records list")).toBeTruthy();
    expect(routeNames(nav)).toEqual(start === "cold start" ? ["ImportCsv", "RecordsList"] : ["RecordsList", "ImportCsv", "RecordsList"]);
    expect(remove).not.toHaveBeenCalled();
  });
});
