import React from 'react';
import { Dimensions, Keyboard, Platform, StyleSheet, type KeyboardEvent, type KeyboardEventName } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react-native';
import { HeaderHeightContext } from '@react-navigation/elements';
import { FormScreen } from '../../src/components/FormScreen';
import { Button, T } from '../../src/components/ui';
import { ThemeProvider } from '../../src/context/ThemeContext';
import { barAreaHeight } from '../../src/components/floatingTabBarLayout';

const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
afterEach(() => {
  Object.defineProperty(Platform, 'OS', originalPlatform);
  vi.restoreAllMocks();
});

type Fiber = { memoizedProps?: Record<string, any>; return?: Fiber };
function ancestor(node: unknown, property: string): { props: Record<string, any> } {
  let current: Fiber | undefined = (node as { unstable_fiber: Fiber }).unstable_fiber;
  while (current && !(property in (current.memoizedProps ?? {}))) current = current.return;
  expect(current, `ancestor containing ${property}`).not.toBeNull();
  return { props: current!.memoizedProps! };
}

it('uses the actual native header height as the iOS keyboard offset and bounds expanded form content', async () => {
  const screen = await render(<ThemeProvider initialMode="light"><HeaderHeightContext.Provider value={96}>
    <FormScreen><T>Long form content</T></FormScreen>
  </HeaderHeightContext.Provider></ThemeProvider>);
  const label = screen.getByText('Long form content');
  const keyboard = ancestor(label, 'keyboardVerticalOffset');
  expect(keyboard.props.keyboardVerticalOffset).toBe(96);
  expect(keyboard.props.behavior).toBe('padding');
  const scroll = ancestor(label, 'contentContainerStyle');
  expect(StyleSheet.flatten(scroll.props.contentContainerStyle)).toMatchObject({ width: '100%', maxWidth: 720, alignSelf: 'center' });
  expect(scroll.props.keyboardShouldPersistTaps).toBe('handled');
  expect(scroll.props.keyboardDismissMode).toBe('on-drag');
});

it('respects an explicit keyboard offset and lets a long action label wrap', async () => {
  const title = 'Save this business profile and return to the complete list of businesses';
  const screen = await render(<ThemeProvider initialMode="light"><FormScreen keyboardVerticalOffset={140}>
    <Button title={title} onPress={() => {}} />
  </FormScreen></ThemeProvider>);
  const label = screen.getByText(title);
  expect(ancestor(label, 'keyboardVerticalOffset').props.keyboardVerticalOffset).toBe(140);
  expect(label.props.numberOfLines).toBeUndefined();
  expect(screen.getByRole('button', { name: title })).toBeTruthy();
});

function bottomPadding(screen: Awaited<ReturnType<typeof render>>) {
  return StyleSheet.flatten(ancestor(screen.getByText('Save'), 'contentContainerStyle').props.contentContainerStyle).paddingBottom;
}

it('ends the form above the floating tab bar unless the screen hides the bar', async () => {
  const form = (overTabBar?: boolean) => <ThemeProvider initialMode="light"><FormScreen overTabBar={overTabBar}><T>Save</T></FormScreen></ThemeProvider>;
  // The safe-area stub's bottom inset is 34pt.
  expect(bottomPadding(await render(form()))).toBe(48 + barAreaHeight(34, Dimensions.get('window').fontScale));
  expect(bottomPadding(await render(form(false)))).toBe(48);
});

it('pads an Android form by the keyboard overlap the edge-to-edge window no longer resizes away', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const listeners = new Map<KeyboardEventName, Array<(event: KeyboardEvent) => void>>();
  vi.spyOn(Keyboard, 'metrics').mockReturnValue(undefined);
  const addListener = Keyboard.addListener.bind(Keyboard);
  vi.spyOn(Keyboard, 'addListener').mockImplementation((event, listener) => {
    listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    return addListener(event, listener);
  });
  const screen = await render(<ThemeProvider initialMode="light"><FormScreen><T>Amount</T></FormScreen></ThemeProvider>);
  let fiber = (screen.getByTestId('csv-keyboard-frame') as unknown as { unstable_fiber: any }).unstable_fiber;
  while (fiber && typeof fiber.stateNode?.measureInWindow !== 'function') fiber = fiber.return;
  vi.mocked(fiber.stateNode.measureInWindow).mockImplementation((callback: (x: number, y: number, w: number, h: number) => void) => callback(0, 0, 390, 844));
  const event = { duration: 250, easing: 'keyboard', isEventFromThisApp: true,
    startCoordinates: { screenX: 0, screenY: 844, width: 390, height: 320 },
    endCoordinates: { screenX: 0, screenY: 524, width: 390, height: 320 } } as KeyboardEvent;
  await act(() => { for (const listener of listeners.get('keyboardDidShow') ?? []) listener(event); });
  const keyboard = ancestor(screen.getByText('Amount'), 'keyboardVerticalOffset');
  expect(StyleSheet.flatten(keyboard.props.style).paddingBottom).toBe(320);
  expect(keyboard.props.behavior).toBeUndefined();
});
