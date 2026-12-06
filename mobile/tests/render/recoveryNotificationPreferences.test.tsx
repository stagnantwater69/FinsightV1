import React from 'react';
import { Alert } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, fireEvent, waitFor } from '@testing-library/react-native';

import * as fixtures from './support/fixtures';
import type { RecoveryNotificationPreference } from '../../src/lib/types';

/**
 * Rendered coverage for the Recovery Target notification preferences screen
 * — Recovery Target Improvement Plan §7.5/§10.8/§11 Phase 6.
 *
 * Follows the same mocking shape as operatingSchedule.test.tsx: useFocusEffect
 * stands in for a mount effect since there is no NavigationContainer in this
 * harness, and api.get/api.put are routed by path.
 */

const apiGet = vi.fn();
const apiPut = vi.fn();
let selected = fixtures.businessProfile;

// The discard guard's latest arguments, and a switch for blurring and refocusing the screen.
const guard: { enabled: boolean; onRemove?: (event: { data: { action: unknown } }) => void } = { enabled: false };
const focusSetters = new Set<React.Dispatch<React.SetStateAction<boolean>>>();
const navigation = { dispatch: vi.fn() };
vi.mock('@react-navigation/native', () => ({
  useNavigation: () => navigation,
  usePreventRemove: (enabled: boolean, onRemove: (event: { data: { action: unknown } }) => void) => {
    guard.enabled = enabled;
    guard.onRemove = onRemove;
  },
  useFocusEffect: (effect: () => void | (() => void)) => {
    const [focused, setFocused] = React.useState(true);
    React.useEffect(() => { focusSetters.add(setFocused); return () => { focusSetters.delete(setFocused); }; }, []);
    React.useEffect(() => (focused ? effect() : undefined), [effect, focused]);
  },
}));
async function refocus() {
  await act(() => { for (const focused of focusSetters) focused(false); });
  await act(() => { for (const focused of focusSetters) focused(true); });
}

vi.mock('../../src/lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    put: (...args: unknown[]) => apiPut(...args),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.'),
  ApiError: class ApiError extends Error {},
}));

vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({
    profiles: [fixtures.businessProfile],
    selected,
    categories: fixtures.categories,
    loading: false,
    error: null,
    selectProfile: vi.fn(),
    refresh: vi.fn(),
    refreshCategories: vi.fn(),
    createCategory: vi.fn(),
  }),
  BusinessProfileProvider: ({ children }: { children: React.ReactNode }) => children,
}));

const DEFAULT_PREFERENCE: RecoveryNotificationPreference = {
  targetIncreaseAlertEnabled: true,
  targetIncreaseThresholdPercent: 15,
  behindThreeDaysAlertEnabled: true,
  openDayNoSalesAlertEnabled: true,
  projectionShortfallAlertEnabled: true,
  coverageReachedAlertEnabled: true,
  quietHoursStart: null,
  quietHoursEnd: null,
  minHoursBetweenNotifications: 24,
};

async function renderScreen(preference: RecoveryNotificationPreference = DEFAULT_PREFERENCE) {
  apiGet.mockImplementation((path: string) => {
    if (path.endsWith('/recovery-notification-preferences')) return Promise.resolve(preference);
    return Promise.reject(new Error(`unexpected path ${path}`));
  });
  const { RecoveryNotificationPreferencesScreen } = await import(
    '../../src/screens/RecoveryNotificationPreferencesScreen'
  );
  const { ThemeProvider } = await import('../../src/context/ThemeContext');
  return render(
    <ThemeProvider initialMode="light">
      <RecoveryNotificationPreferencesScreen />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  selected = fixtures.businessProfile;
  guard.enabled = false; guard.onRemove = undefined; navigation.dispatch.mockReset();
  vi.restoreAllMocks();
  apiGet.mockReset();
  apiPut.mockReset();
  apiPut.mockImplementation((_path: string, body: unknown) =>
    Promise.resolve({ ...DEFAULT_PREFERENCE, ...(body as object) }),
  );
});

describe('Recovery preferences request scope', () => {
  it('ignores a previous business preference response after a business switch', async () => {
    let finish!: (value: RecoveryNotificationPreference) => void;
    const pending = new Promise<RecoveryNotificationPreference>((resolve) => { finish = resolve; });
    apiGet.mockImplementation((path: string) => path.includes('/1/') ? pending : Promise.resolve({ ...DEFAULT_PREFERENCE, targetIncreaseThresholdPercent: 25 }));
    const { RecoveryNotificationPreferencesScreen } = await import('../../src/screens/RecoveryNotificationPreferencesScreen');
    const { ThemeProvider } = await import('../../src/context/ThemeContext');
    const tree = () => <ThemeProvider initialMode="light"><RecoveryNotificationPreferencesScreen /></ThemeProvider>;
    const screen = await render(tree());
    selected = { ...selected, id: 2 };
    await screen.rerender(tree());
    expect((await screen.findByLabelText('Increase threshold (%)')).props.value).toBe('25');
    await act(async () => { finish({ ...DEFAULT_PREFERENCE, targetIncreaseThresholdPercent: 90 }); await pending; });
    expect(screen.getByLabelText('Increase threshold (%)').props.value).toBe('25');
  });

  it('locks same-frame saves and suppresses an old save confirmation after switching businesses', async () => {
    let finish!: (value: RecoveryNotificationPreference) => void;
    const pending = new Promise<RecoveryNotificationPreference>((resolve) => { finish = resolve; });
    const screen = await renderScreen();
    await screen.findByLabelText('Increase threshold (%)');
    apiPut.mockReturnValue(pending);
    type Fiber = { return?: Fiber; memoizedProps?: { onPress?: () => void } };
    const button = screen.getByRole('button', { name: 'Save preferences' });
    let fiber = (button as unknown as { unstable_fiber: Fiber }).unstable_fiber;
    while (!fiber.memoizedProps?.onPress && fiber.return) fiber = fiber.return;
    const save = fiber.memoizedProps!.onPress!;
    await act(async () => { void save(); void save(); });
    expect(apiPut).toHaveBeenCalledTimes(1);
    selected = { ...selected, id: 2 };
    const { RecoveryNotificationPreferencesScreen } = await import('../../src/screens/RecoveryNotificationPreferencesScreen');
    const { ThemeProvider } = await import('../../src/context/ThemeContext');
    await screen.rerender(<ThemeProvider initialMode="light"><RecoveryNotificationPreferencesScreen /></ThemeProvider>);
    await act(async () => { finish(DEFAULT_PREFERENCE); await pending; });
    expect(screen.queryByText('Preferences saved.')).toBeNull();
  });
});

describe('RecoveryNotificationPreferencesScreen — defaults', () => {
  it('renders the active defaults: three toggles on, 15% threshold, no quiet hours, 24h cooldown', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');

    expect(queries.getAllByRole('switch')).toHaveLength(3);
    expect(queries.getByRole('switch', { name: /Daily target increase/ }).props.accessibilityState.checked).toBe(true);
    expect(queries.getByRole('switch', { name: /Behind for three days/ }).props.accessibilityState.checked).toBe(true);
    expect(queries.getByRole('switch', { name: /Monthly target reached/ }).props.accessibilityState.checked).toBe(true);

    expect(queries.getByLabelText('Increase threshold (%)')).toHaveProp('value', '15');
    expect(queries.getByLabelText('Hours between notifications')).toHaveProp('value', '24');
    expect(queries.getByLabelText('Quiet hours start')).toHaveProp('value', '');
    expect(queries.getByLabelText('Quiet hours end')).toHaveProp('value', '');
  });

  it('preserves stored upcoming-alert flags without offering inactive switches', async () => {
    const queries = await renderScreen({
      ...DEFAULT_PREFERENCE,
      openDayNoSalesAlertEnabled: false,
      projectionShortfallAlertEnabled: true,
    });
    await queries.findByLabelText('Increase threshold (%)');
    expect(queries.getAllByRole('switch')).toHaveLength(3);
    await fireEvent.press(queries.getByRole('button', { name: 'Save preferences' }));
    await waitFor(() => expect(apiPut).toHaveBeenCalled());
    expect(apiPut.mock.calls[0][1]).toMatchObject({
      openDayNoSalesAlertEnabled: false,
      projectionShortfallAlertEnabled: true,
    });
  });
});

describe('RecoveryNotificationPreferencesScreen — save', () => {
  it('persists a toggle change and the threshold percent via PUT', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');

    await fireEvent.press(queries.getByRole('switch', { name: /Behind for three days/ }));
    await fireEvent.changeText(queries.getByLabelText('Increase threshold (%)'), '25');
    await fireEvent.press(queries.getByRole('button', { name: 'Save preferences' }));

    await waitFor(() => expect(apiPut).toHaveBeenCalled());
    const [path, body] = apiPut.mock.calls[0];
    expect(path).toBe(`/business-profiles/${fixtures.businessProfile.id}/recovery-notification-preferences`);
    expect(body).toMatchObject({
      behindThreeDaysAlertEnabled: false,
      targetIncreaseThresholdPercent: 25,
    });
    expect(await queries.findByText('Notification preferences saved.')).toBeTruthy();
    await fireEvent.changeText(queries.getByLabelText('Increase threshold (%)'), '30');
    expect(queries.queryByText('Notification preferences saved.')).toBeNull();
  });

  it('rejects a threshold percent outside 1-100 before calling the server', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');

    await fireEvent.changeText(queries.getByLabelText('Increase threshold (%)'), '150');
    await fireEvent.press(queries.getByRole('button', { name: 'Save preferences' }));

    expect(await queries.findByText('Enter a percentage between 1 and 100.')).toBeTruthy();
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('rejects an hours-between value outside 1-168 before calling the server', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');

    await fireEvent.changeText(queries.getByLabelText('Hours between notifications'), '200');
    await fireEvent.press(queries.getByRole('button', { name: 'Save preferences' }));

    expect(await queries.findByText('Enter a whole number of hours between 1 and 168.')).toBeTruthy();
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('rejects setting only one quiet-hours time — both or neither', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');

    await fireEvent.changeText(queries.getByLabelText('Quiet hours start'), '21:00');
    await fireEvent.press(queries.getByRole('button', { name: 'Save preferences' }));

    expect(
      await queries.findByText('Set both a start and an end time for quiet hours, or leave both blank.'),
    ).toBeTruthy();
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('accepts both quiet-hours times set together and saves them', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');

    await fireEvent.changeText(queries.getByLabelText('Quiet hours start'), '21:00');
    await fireEvent.changeText(queries.getByLabelText('Quiet hours end'), '07:00');
    await fireEvent.press(queries.getByRole('button', { name: 'Save preferences' }));

    await waitFor(() => expect(apiPut).toHaveBeenCalled());
    const [, body] = apiPut.mock.calls[0];
    expect(body).toMatchObject({ quietHoursStart: '21:00', quietHoursEnd: '07:00' });
  });

  it('rejects an invalid time shape for a quiet-hours field', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');

    await fireEvent.changeText(queries.getByLabelText('Quiet hours start'), '21:00');
    await fireEvent.changeText(queries.getByLabelText('Quiet hours end'), 'not a time');
    await fireEvent.press(queries.getByRole('button', { name: 'Save preferences' }));

    expect(await queries.findByText('Enter a time as HH:MM, e.g. 21:00.')).toBeTruthy();
    expect(apiPut).not.toHaveBeenCalled();
  });
});

describe('RecoveryNotificationPreferencesScreen — unsaved edits', () => {
  const loads = () => apiGet.mock.calls.length;

  it('is clean after loading', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');
    expect(guard.enabled).toBe(false);
  });

  it('counts a toggle-only change as unsaved and asks before discarding it', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');
    await fireEvent.press(queries.getByRole('switch', { name: /Behind for three days/ }));
    expect(guard.enabled).toBe(true);
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => {});
    await act(async () => { guard.onRemove!({ data: { action: { type: 'GO_BACK' } } }); });
    expect(alert).toHaveBeenCalledWith('Discard changes?', expect.any(String), expect.any(Array));
    expect(navigation.dispatch).not.toHaveBeenCalled();
  });

  it('treats a toggle flipped back as unchanged', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');
    await fireEvent.press(queries.getByRole('switch', { name: /Behind for three days/ }));
    expect(guard.enabled).toBe(true);
    await fireEvent.press(queries.getByRole('switch', { name: /Behind for three days/ }));
    expect(guard.enabled).toBe(false);
  });

  it('keeps typed edits when the screen is focused again', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');
    await fireEvent.changeText(queries.getByLabelText('Increase threshold (%)'), '40');
    const before = loads();
    await refocus();
    await act(async () => { await Promise.resolve(); });
    expect(loads()).toBe(before);
    expect(queries.getByLabelText('Increase threshold (%)').props.value).toBe('40');
    expect(guard.enabled).toBe(true);
  });

  it('reloads on refocus when nothing was edited', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');
    const before = loads();
    await refocus();
    await waitFor(() => expect(loads()).toBe(before + 1));
  });

  it('is clean once a change saves, and a later refocus reloads', async () => {
    const queries = await renderScreen();
    await queries.findByLabelText('Increase threshold (%)');
    await fireEvent.press(queries.getByRole('switch', { name: /Behind for three days/ }));
    await fireEvent.changeText(queries.getByLabelText('Increase threshold (%)'), '25');
    expect(guard.enabled).toBe(true);
    await fireEvent.press(queries.getByRole('button', { name: 'Save preferences' }));
    expect(await queries.findByText('Notification preferences saved.')).toBeTruthy();
    expect(guard.enabled).toBe(false);
    const before = loads();
    await refocus();
    await waitFor(() => expect(loads()).toBe(before + 1));
  });
});
