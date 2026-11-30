import { testScreen } from "./support/screen";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { Dimensions, Keyboard, Platform, StyleSheet, type KeyboardEvent, type KeyboardEventName } from "react-native";
import * as fixtures from "./support/fixtures";
import { barAreaHeight } from "../../src/components/floatingTabBarLayout";

const upload = vi.fn();
const post = vi.fn();
const document = vi.fn();
vi.mock("../../src/lib/api", () => ({
  api: { upload, post, get: vi.fn(), delete: vi.fn(async () => ({})) },
  getFieldErrors: () => ({}),
}));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: document }));
vi.mock("@react-navigation/native", () => ({
  useFocusEffect: (effect: () => (() => void)) => { React.useEffect(() => effect(), [effect]); },
}));
vi.mock("../../src/context/BusinessProfileContext", () => ({
  useBusinessProfiles: () => ({ selected: fixtures.businessProfile, categories: fixtures.categories }),
}));

const { ThemeProvider } = await import("../../src/context/ThemeContext");
const { ImportCsvScreen: TypedImportCsvScreen } = await import("../../src/screens/records/ImportCsvScreen");
const ImportCsvScreen = testScreen(TypedImportCsvScreen);
const navigation = { navigate: vi.fn(), goBack: vi.fn(), canGoBack: vi.fn(() => false), setOptions: vi.fn(), addListener: vi.fn(() => vi.fn()) };

const mapping = { date: "date", description: "description", amount: "amount" };
const sample = [{ date: "2026-09-01", description: "Coffee order", amount: "100" }];
const stage = { stagedUploadId: "12345678-1234-4123-8123-123456789abc", stageExpiresAt: "2099-10-12T00:00:00.000Z", headers: Object.keys(mapping), previewRows: sample, totalRows: 1, suggestedMapping: mapping };
const checked = { ...stage, validation: { validRows: 1, invalidRows: 0, skipped: [], possibleDuplicateRows: 0, duplicateRows: [] }, reviewRows: [] };

// The safe-area stub's bottom inset is 34pt; the floating tab bar strip already includes it.
const BAR_CLEARANCE = barAreaHeight(34, Dimensions.get("window").fontScale);
const KEYBOARD_PADDING = 34;

let listeners: Map<KeyboardEventName, Array<(event: KeyboardEvent) => void>>;
const keyboardEvent = { duration: 250, easing: "keyboard", isEventFromThisApp: true,
  startCoordinates: { screenX: 0, screenY: 844, width: 390, height: 320 },
  endCoordinates: { screenX: 0, screenY: 524, width: 390, height: 320 } } as KeyboardEvent;
const emit = (name: KeyboardEventName) => act(() => { for (const listener of listeners.get(name) ?? []) listener(keyboardEvent); });

type Queries = Awaited<ReturnType<typeof render>>;
/** paddingBottom of the bordered footer that holds this button. */
function footerPadding(q: Queries, button: string | RegExp): number {
  let fiber = q.getByRole("button", { name: button }).unstable_fiber;
  while (fiber && StyleSheet.flatten(fiber.memoizedProps?.style)?.borderTopWidth !== 1) fiber = fiber.return;
  if (!fiber) throw new Error(`${button} is not in a footer`);
  return StyleSheet.flatten(fiber.memoizedProps.style).paddingBottom as number;
}

const originalPlatform = Object.getOwnPropertyDescriptor(Platform, "OS")!;
beforeEach(() => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
  listeners = new Map();
  vi.spyOn(Keyboard, "metrics").mockReturnValue(undefined);
  vi.spyOn(Keyboard, "isVisible").mockReturnValue(false);
  const addListener = Keyboard.addListener.bind(Keyboard);
  vi.spyOn(Keyboard, "addListener").mockImplementation((event, listener) => {
    listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    return addListener(event, listener);
  });
  upload.mockReset().mockResolvedValue(stage);
  post.mockReset().mockImplementation(async (path: string) => path.endsWith("confirm")
    ? { imported: 1, totalRows: 1, skippedCount: 0, skipped: [], importedExpenses: 1, importedSales: 0 }
    : checked);
  document.mockReset().mockResolvedValue({ canceled: false, assets: [{ uri: "file:///synthetic.csv", name: "synthetic.csv", size: 2_000, mimeType: "text/csv" }] });
});
afterEach(() => {
  Object.defineProperty(Platform, "OS", originalPlatform);
  vi.restoreAllMocks();
});

const screen = () => render(<ThemeProvider initialMode="light"><ImportCsvScreen navigation={navigation} /></ThemeProvider>);
async function review() {
  const q = await screen();
  await fireEvent.press(q.getByRole("button", { name: "Choose a CSV file" }));
  await waitFor(() => expect(q.getByRole("button", { name: "Check & continue" })).toBeEnabled());
  return q;
}
async function confirmStage() {
  const q = await review();
  await fireEvent.press(q.getByRole("button", { name: "Check & continue" }));
  await waitFor(() => expect(q.getByRole("button", { name: IMPORT })).toBeEnabled());
  return q;
}
const IMPORT = /^Import [\d,]+ records?$/;

describe("Import CSV footers clear the floating tab bar", () => {
  it("file selection footer sits above the bar and drops only the bar clearance while the keyboard is open", async () => {
    const q = await screen();
    expect(footerPadding(q, "Choose a CSV file")).toBe(BAR_CLEARANCE);
    await emit("keyboardDidShow");
    expect(footerPadding(q, "Choose a CSV file")).toBe(KEYBOARD_PADDING);
    await emit("keyboardDidHide");
    expect(footerPadding(q, "Choose a CSV file")).toBe(BAR_CLEARANCE);
  });

  it("mapping and review footer sits above the bar and drops only the bar clearance while the keyboard is open", async () => {
    const q = await review();
    expect(q.getByTestId("csv-review-footer")).toBeTruthy();
    expect(footerPadding(q, "Check & continue")).toBe(BAR_CLEARANCE);
    await emit("keyboardDidShow");
    expect(footerPadding(q, "Check & continue")).toBe(KEYBOARD_PADDING);
    await emit("keyboardDidHide");
    expect(footerPadding(q, "Check & continue")).toBe(BAR_CLEARANCE);
  });

  it("final import footer sits above the bar without sending the import", async () => {
    const q = await confirmStage();
    expect(footerPadding(q, IMPORT)).toBe(BAR_CLEARANCE);
    expect(post.mock.calls.filter(([path]) => path.endsWith("confirm"))).toHaveLength(0);
  });

  it("result scroll ends above the bar", async () => {
    const q = await confirmStage();
    await fireEvent.press(q.getByRole("button", { name: IMPORT }));
    await waitFor(() => expect(q.getByText("Import complete")).toBeTruthy());
    expect(StyleSheet.flatten(q.getByTestId("csv-result-scroll").props.contentContainerStyle).paddingBottom).toBe(48 + BAR_CLEARANCE);
  });
  it("stopped batch import scroll ends above the bar", async () => {
    const q = await confirmStage();
    post.mockResolvedValueOnce({ batchId: 12, processingStatus: "FAILED", totalRows: 1, imported: 0, skippedCount: 0 });
    await fireEvent.press(q.getByRole("button", { name: IMPORT }));
    await waitFor(() => expect(q.getByRole("button", { name: "Review saved records" })).toBeTruthy());
    expect(StyleSheet.flatten(q.getByTestId("csv-batch-scroll").props.contentContainerStyle).paddingBottom).toBe(48 + BAR_CLEARANCE);
  });

  it("reading-file scroll with Cancel upload ends above the bar", async () => {
    upload.mockReturnValue(new Promise(() => {}));
    const q = await screen();
    await fireEvent.press(q.getByRole("button", { name: "Choose a CSV file" }));
    await waitFor(() => expect(q.getByRole("button", { name: "Cancel upload" })).toBeTruthy());
    expect(StyleSheet.flatten(q.getByTestId("csv-reading-scroll").props.contentContainerStyle).paddingBottom).toBe(48 + BAR_CLEARANCE);
  });
});
