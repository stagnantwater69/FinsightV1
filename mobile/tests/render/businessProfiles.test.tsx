import { testScreen } from './support/screen';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import type { BusinessProfile, FinancialPosition } from '../../src/lib/types';
import { ThemeProvider } from '../../src/context/ThemeContext';
import * as fixtures from './support/fixtures';

const selectProfile = vi.fn();
const archiveProfile = vi.fn();
const restoreProfile = vi.fn();
const listArchived = vi.fn();
const refresh = vi.fn();
const navigate = vi.fn();
const goBack = vi.fn();
const apiGet = vi.fn();
const apiPut = vi.fn();
const createProfile = vi.fn();
const updateProfile = vi.fn();
const owner = { firstName: 'Ana', lastName: 'Reyes', email: 'ana@example.test' };
const first: BusinessProfile = { ...fixtures.businessProfile, id: 1, name: 'First store', availableFunds: 17000, expectedMonthlyExpenses: 6400, operatingDays: 22, expenseRecordsCompleteThroughMonth: null };
const active: BusinessProfile = { ...first, id: 2, name: 'Current bakery', availableFunds: 24500, expectedMonthlyExpenses: 8100, operatingDays: 26, expenseRecordsCompleteThroughMonth: '2026-08' };
const archivedProfile: BusinessProfile = { ...first, id: 3, name: 'Archived kiosk', archivedAt: '2026-08-29T00:00:00Z', isArchived: true };
let profiles: BusinessProfile[] = [];
let selected: BusinessProfile | null = null;
let profilesLoading = false;
let profilesError: string | null = null;
let refocus: (() => void | (() => void)) | undefined;

vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true, usePreventRemove: () => {}, useFocusEffect: (effect: () => void | (() => void)) => {
  refocus = effect;
  React.useEffect(effect, [effect]);
} }));
vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({ profiles, selected, loading: profilesLoading, error: profilesError, selectProfile, archiveProfile, restoreProfile, listArchived, refresh, createProfile, updateProfile }),
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => ({ profile: owner }) }));
vi.mock('../../src/lib/api', () => ({ api: { get: (...args: unknown[]) => apiGet(...args), put: (...args: unknown[]) => apiPut(...args) }, ApiError: class ApiError extends Error { code?: string; }, errorMessage: (error: unknown) => error instanceof Error ? error.message : 'Could not finish.' }));
const { BusinessProfilesScreen: TypedBusinessProfilesScreen, BusinessProfileFormScreen: TypedBusinessProfileFormScreen } = await import('../../src/screens/BusinessScreens');
const { FinancialPositionCard } = await import('../../src/components/FinancialPositionCard');
const { useInsight } = await import('../../src/lib/useInsight');
const BusinessProfilesScreen = testScreen(TypedBusinessProfilesScreen);
const BusinessProfileFormScreen = testScreen(TypedBusinessProfileFormScreen);
const tree = () => <ThemeProvider initialMode="light"><BusinessProfilesScreen navigation={{ navigate, goBack }} /></ThemeProvider>;

beforeEach(() => {
  profiles = [first, active]; selected = active;
  profilesLoading = false; profilesError = null;
  selectProfile.mockReset(); archiveProfile.mockReset().mockResolvedValue(undefined);
  restoreProfile.mockReset().mockResolvedValue(undefined); listArchived.mockReset().mockResolvedValue([archivedProfile]);
  refresh.mockReset().mockResolvedValue(undefined); navigate.mockReset(); goBack.mockReset();
  apiGet.mockReset().mockResolvedValue(null); apiPut.mockReset();
  createProfile.mockReset().mockResolvedValue(active); updateProfile.mockReset().mockResolvedValue(active);
});
afterEach(async () => { await cleanup(); vi.restoreAllMocks(); });

describe('BusinessProfileFormScreen', () => {
  const form = (profile?: BusinessProfile) => render(<ThemeProvider initialMode="light">
    <BusinessProfileFormScreen navigation={{ navigate, goBack }} route={{ params: { profile } }} />
  </ThemeProvider>);

  it('edits the chosen profile details and omits the saved financial fields', async () => {
    const screen = await form(first);
    expect(screen.queryByText('Starter categories')).toBeNull();
    expect(screen.getByText('Ana Reyes')).toBeTruthy();
    expect(screen.queryByLabelText('Owner')).toBeNull();
    expect(screen.queryByLabelText(/opening balance|monthly expense estimate/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit operating schedule' })).toBeNull();
    expect(screen.queryByText('Financial position')).toBeNull();
    expect(apiGet).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('Business name'), 'Renamed store');
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateProfile).toHaveBeenCalledExactlyOnceWith(first.id, { name: 'Renamed store', type: first.type, operatingDays: first.operatingDays });
    expect(goBack).toHaveBeenCalledOnce();
  });

  const suggestions = { categories: [
    { key: 'tools', name: 'Tools', description: 'For work supplies.' },
    { key: 'software', name: 'Software', description: 'Subscriptions and apps.' },
  ] };

  it('loads starter categories only on request and submits the chosen keys', async () => {
    apiGet.mockResolvedValueOnce(suggestions);
    const screen = await form();
    await fireEvent.changeText(screen.getByLabelText('Business name'), 'Studio');
    await fireEvent.changeText(screen.getByLabelText('Business type'), ' Services ');
    expect(apiGet).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: /Starter categories/ }));
    expect(apiGet).toHaveBeenCalledWith('/business-profiles/starter-categories', { type: 'Services' }, expect.anything());
    await fireEvent.press(await screen.findByRole('button', { name: 'Select all' }));
    expect(screen.getByRole('checkbox', { name: /Tools/ }).props.accessibilityState.checked).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Clear selection' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: /Software/ }));
    await fireEvent.press(screen.getByRole('button', { name: /Starter categories/ }));
    expect(screen.getByText('1 selected')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));
    expect(createProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ starterCategoryKeys: ['software'] }));
  });

  it('discards stale starter responses and resets selections when the business type changes', async () => {
    let resolve!: (response: typeof suggestions) => void;
    apiGet.mockReturnValueOnce(new Promise((done) => { resolve = done; })).mockResolvedValueOnce(suggestions);
    const screen = await form();
    await fireEvent.changeText(screen.getByLabelText('Business name'), 'Market');
    await fireEvent.press(screen.getByRole('button', { name: /Starter categories/ }));
    await fireEvent.changeText(screen.getByLabelText('Business type'), 'Services');
    await fireEvent.press(screen.getByRole('button', { name: /Starter categories/ }));
    await fireEvent.press(await screen.findByRole('checkbox', { name: /Software/ }));
    await act(async () => resolve({ categories: [{ key: 'inventory', name: 'Stock', description: 'For resale.' }] }));
    expect(screen.queryByText('Stock')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Business type'), 'Food business');
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));
    expect(createProfile).toHaveBeenCalledOnce();
    expect(createProfile.mock.calls[0]![0]).not.toHaveProperty('starterCategoryKeys');
  });

  it('allows business creation when starter categories are unavailable', async () => {
    apiGet.mockRejectedValueOnce(new Error('offline'));
    const screen = await form();
    await fireEvent.changeText(screen.getByLabelText('Business name'), 'Bakeshop');
    await fireEvent.press(screen.getByRole('button', { name: /Starter categories/ }));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));
    expect(createProfile).toHaveBeenCalledOnce();
    expect(createProfile.mock.calls[0]![0]).not.toHaveProperty('starterCategoryKeys');
  });

  it('creates a business with only the profile details entered', async () => {
    const screen = await form();
    await fireEvent.changeText(screen.getByLabelText('Business name'), 'New business');
    await fireEvent.changeText(screen.getByLabelText('Business type'), 'Services');
    await fireEvent.changeText(screen.getByLabelText('Operating days per month'), '19');
    await fireEvent.press(screen.getByRole('button', { name: 'Create business' }));
    expect(createProfile).toHaveBeenCalledExactlyOnceWith({
      name: 'New business', type: 'Services', operatingDays: 19,
      availableFunds: 0, expectedMonthlyExpenses: null, largeExpenseThresholdPercent: 20,
    });
  });
});

describe('financial position card', () => {
  const position = (previousMonth: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    asOfDate: '2026-10-15',
    availableFunds: { calculatedAmount: 1000, baselineAmount: 1000, baselineAt: '2026-09-01T00:00:00.000Z', baselineDate: '2026-09-01', confirmedSalesAdded: 0, confirmedExpensesDeducted: 0, confirmedSalesRecordCount: 0, confirmedExpenseRecordCount: 0, asOfDate: '2026-10-15' },
    monthlyExpenseBasis: { amount: 1, source: 'owner_estimate', sourceMonth: null, ownerEstimate: 1, eligibleRecordCount: 0, recordsCompleteThroughMonth: null, recordsCompleteThroughConfirmedAt: null },
    previousMonth: { month: '2026-09', recordedAmount: 0, recordCount: 0, awaitingReviewCount: 0, missingBills: [], ...previousMonth },
    ownerEstimate: { amount: 1, sourceMonth: null },
    estimateCandidate: null,
    ...extra,
  });
  function Position() {
    const state = useInsight<FinancialPosition>(`/business-profiles/${active.id}/financial-position`, {}, [active.id]);
    return <FinancialPositionCard businessProfileId={active.id} positionState={state} onProfileRefresh={refresh} />;
  }
  const form = async () => {
    const screen = await render(<ThemeProvider initialMode="light"><Position /></ThemeProvider>);
    expect(screen.queryByText('Recorded available funds')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: /^Financial position/, expanded: false }));
    expect(screen.getByRole('button', { name: /^Financial position/, expanded: true })).toBeTruthy();
    return screen;
  };

  it('keeps the starting estimate when past months have records but none is marked complete', async () => {
    apiGet.mockImplementation(async (path: string) => path.endsWith('/financial-position')
      ? position({ missingBills: [{ label: 'Stall rent', monthsRecorded: 3 }] }, {
        monthlyExpenseBasis: { amount: 55000, source: 'owner_estimate', sourceMonth: null, ownerEstimate: 55000, eligibleRecordCount: 0, recordsCompleteThroughMonth: null, recordsCompleteThroughConfirmedAt: null },
      })
      : null);
    const screen = await form();
    expect(await screen.findByText('Your starting estimate, until you mark a past month of expenses complete.')).toBeTruthy();
    expect(screen.getByText('No Stall rent recorded in September 2026. You recorded it in each of the last 3 months.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mark September 2026 complete' })).toBeTruthy();
  });

  it('marks an empty month only after the owner ticks that it had no expenses', async () => {
    apiGet.mockImplementation(async (path: string) => path.endsWith('/financial-position') ? position({}) : null);
    apiPut.mockResolvedValue(position({}));
    const screen = await form();
    const mark = await screen.findByRole('button', { name: 'Mark September 2026 complete' });
    await fireEvent.press(mark);
    expect(apiPut).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('checkbox', { name: /I had no expenses in September 2026/ }));
    await fireEvent.press(mark);
    await waitFor(() => expect(apiPut).toHaveBeenCalledWith(
      '/business-profiles/2/expense-records-completeness',
      { completeThroughMonth: '2026-09', noExpensesConfirmed: true },
      { cacheScope: { businessProfileId: 2 } },
    ));
  });

  it('waits for held expenses before a month can be marked', async () => {
    apiGet.mockImplementation(async (path: string) => path.endsWith('/financial-position')
      ? position({ recordCount: 4, recordedAmount: 900, awaitingReviewCount: 2 })
      : null);
    const screen = await form();
    expect(await screen.findByText('2 September 2026 expenses need review first, in Records.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Mark September 2026 complete' }));
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('does not offer to replace the starting estimate with a past month', async () => {
    apiGet.mockImplementation(async (path: string) => path.endsWith('/financial-position')
      ? position({ recordCount: 4, recordedAmount: 900 }, { estimateCandidate: { month: '2026-09', amount: 900, recordCount: 4, heldCount: 0 } })
      : null);
    const screen = await form();
    expect(await screen.findByRole('button', { name: 'Mark September 2026 complete' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use as my estimate' })).toBeNull();
  });

  it('says monthly expenses are not set yet instead of ₱0.00, and clears an old complete mark on request', async () => {
    apiGet.mockImplementation(async (path: string) => path.endsWith('/financial-position')
      ? position({}, { ownerEstimate: { amount: null, sourceMonth: null } })
      : null);
    const screen = await form();
    expect(await screen.findByText('Not set yet')).toBeTruthy();

    await cleanup();
    apiGet.mockImplementation(async (path: string) => path.endsWith('/financial-position')
      ? position({}, { monthlyExpenseBasis: { amount: 900, source: 'previous_complete_month', sourceMonth: '2026-09', ownerEstimate: 1, eligibleRecordCount: 2, recordsCompleteThroughMonth: '2026-09', recordsCompleteThroughConfirmedAt: '2026-10-01T00:00:00.000Z' } })
      : null);
    apiPut.mockResolvedValue(position({}));
    const marked = await form();
    await fireEvent.press(await marked.findByRole('button', { name: 'Remove mark' }));
    await waitFor(() => expect(apiPut).toHaveBeenCalledWith(
      '/business-profiles/2/expense-records-completeness',
      { completeThroughMonth: null, replacing: '2026-09' },
      { cacheScope: { businessProfileId: 2 } },
    ));
  });
});

describe('BusinessProfilesScreen', () => {
  it('returns through its own back control without changing the active business', async () => {
    const screen = await render(tree());
    expect(screen.getByRole('header', { name: 'Businesses' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
    expect(goBack).toHaveBeenCalledExactlyOnceWith();
    expect(selectProfile).not.toHaveBeenCalled();
  });

  it('uses each business photo URL for the current and other business', async () => {
    const current = { ...active, logoUrl: 'https://images.example/current-bakery.png' };
    profiles = [{ ...first, logoUrl: 'https://images.example/first-store.png' }, current]; selected = current;
    const screen = await render(tree());
    expect(screen.getByLabelText(`${current.name} business photo`).props.source).toEqual({ uri: current.logoUrl });
    expect(screen.getByLabelText(`${first.name} business photo`).props.source).toEqual({ uri: 'https://images.example/first-store.png' });
    expect(screen.getAllByText('Ionicons:storefront-outline', { includeHiddenElements: true })).toHaveLength(3);
    await fireEvent(screen.getByLabelText(`${current.name} business photo`), 'load');
    await fireEvent(screen.getByLabelText(`${first.name} business photo`), 'load');
    expect(screen.queryAllByText('Ionicons:storefront-outline', { includeHiddenElements: true })).toHaveLength(1);
  });

  it('keeps the default business icon when no photo URL is available', async () => {
    const current = { ...active, logoUrl: null };
    profiles = [{ ...first, logoUrl: '  ' }, current]; selected = current;
    const screen = await render(tree());
    expect(screen.queryByLabelText(`${current.name} business photo`)).toBeNull();
    expect(screen.queryByLabelText(`${first.name} business photo`)).toBeNull();
    expect(screen.getAllByText('Ionicons:storefront-outline', { includeHiddenElements: true })).toHaveLength(3);
  });

  it('falls back after photo failure, keeps the other photo, and retries a changed URL or business identity', async () => {
    const current = { ...active, logoUrl: 'https://images.example/current.png' };
    profiles = [{ ...first, logoUrl: 'https://images.example/other.png' }, current]; selected = current;
    const screen = await render(tree());
    await fireEvent(screen.getByLabelText(`${current.name} business photo`), 'error', { nativeEvent: { error: 'Image unavailable' } });
    expect(screen.queryByLabelText(`${current.name} business photo`)).toBeNull();
    expect(screen.getByLabelText(`${first.name} business photo`).props.source).toEqual({ uri: 'https://images.example/other.png' });
    expect(screen.getAllByText('Ionicons:storefront-outline', { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(1);
    const updated = { ...current, logoUrl: 'https://images.example/current-updated.png' };
    profiles = [profiles[0]!, updated]; selected = updated;
    await screen.rerender(tree());
    expect(screen.getByLabelText(`${updated.name} business photo`).props.source).toEqual({ uri: updated.logoUrl });
    await fireEvent(screen.getByLabelText(`${updated.name} business photo`), 'error', { nativeEvent: { error: 'Image unavailable' } });
    const replacement = { ...updated, id: 4, name: 'Replacement cafe' };
    profiles = [profiles[0]!, replacement]; selected = replacement;
    await screen.rerender(tree());
    expect(screen.getByLabelText(`${replacement.name} business photo`).props.source).toEqual({ uri: replacement.logoUrl });
    expect(screen.queryByLabelText(`${updated.name} business photo`)).toBeNull();
  });

  it.each(['success', 'failure'])('keeps archived businesses hidden when an older refresh finishes with %s', async (outcome) => {
    let finish!: (rows: BusinessProfile[]) => void;
    let fail!: (error: Error) => void;
    const pending = new Promise<BusinessProfile[]>((resolve, reject) => { finish = resolve; fail = reject; });
    listArchived.mockResolvedValueOnce([archivedProfile]).mockReturnValueOnce(pending);
    const screen = await render(tree());
    await fireEvent.press(screen.getByRole('button', { name: 'Show archived businesses' }));
    expect(await screen.findByText(archivedProfile.name)).toBeTruthy();
    await act(async () => { refocus!(); });
    expect(listArchived).toHaveBeenCalledTimes(2);
    await fireEvent.press(screen.getByRole('button', { name: 'Hide archived businesses' }));
    await act(async () => {
      if (outcome === 'success') finish([archivedProfile]);
      else fail(new Error('Old archived refresh failed.'));
      await pending.catch(() => {});
    });
    expect(screen.queryByText(archivedProfile.name)).toBeNull();
    expect(screen.queryByText('Old archived refresh failed.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show archived businesses' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Show archived businesses' }));
    expect(await screen.findByText(archivedProfile.name)).toBeTruthy();
  });

  it.each(['loading', 'error'])('does not offer first-business setup for an unknown profile list (%s)', async (state) => {
    profiles = []; selected = null;
    profilesLoading = state === 'loading';
    profilesError = state === 'error' ? 'Businesses could not load.' : null;
    const screen = await render(tree());
    expect(screen.queryByText("Let's set up your first business")).toBeNull();
    expect(screen.queryByText('0 businesses')).toBeNull();
    if (state === 'loading') expect(screen.getByLabelText('Loading businesses')).toBeTruthy();
    else {
      expect(screen.getByText('Businesses could not load.')).toBeTruthy();
      await fireEvent.press(screen.getByRole('button', { name: 'Retry businesses' }));
      expect(refresh).toHaveBeenCalledExactlyOnceWith();
    }
  });

  it('puts the selected business first without changing the context array and switches only the chosen business', async () => {
    const screen = await render(tree());
    const names = screen.getAllByRole('header').map((heading) => heading.props.children);
    expect(names.indexOf(active.name)).toBeLessThan(names.indexOf(first.name));
    expect(profiles.map((profile) => profile.id)).toEqual([1, 2]);
    expect(screen.queryByRole('button', { name: `Switch to ${active.name}` })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: `Switch to ${first.name}` }));
    expect(selectProfile).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('shows the owner and operating days for the chosen business', async () => {
    const screen = await render(tree());
    await fireEvent.press(screen.getByRole('button', { name: `Details for ${active.name}` }));
    expect(screen.getByText('Ana Reyes')).toBeTruthy();
    expect(screen.queryByText('Opening balance')).toBeNull();
    expect(screen.queryByText('Starting monthly estimate')).toBeNull();
    expect(screen.getByText('Operating days per month')).toBeTruthy();
    expect(screen.getByText('26')).toBeTruthy();
    expect(screen.queryByText('Expense records complete through')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Close business details' }));
    await fireEvent.press(screen.getByRole('button', { name: `Details for ${first.name}` }));
    expect(screen.getByText('22')).toBeTruthy();
  });

  it.each(['close', 'backdrop', 'native back'])('dismisses business details through %s without changing businesses', async (dismissal) => {
    const screen = await render(tree());
    await fireEvent.press(screen.getByRole('button', { name: `Details for ${first.name}` }));
    if (dismissal === 'close') await fireEvent.press(screen.getByRole('button', { name: 'Close business details' }));
    else {
      let target = screen.getByRole('header', { name: 'Business details' });
      while (!target.props.onRequestClose && target.parent) target = target.parent;
      if (dismissal === 'backdrop') {
        type Fiber = { return?: Fiber; child?: Fiber; sibling?: Fiber; memoizedProps?: Record<string, unknown> };
        let fiber = (target as unknown as { unstable_fiber: Fiber }).unstable_fiber;
        while (fiber.return && !fiber.memoizedProps?.transparent) fiber = fiber.return;
        const nodes = [fiber];
        let dismissBackdrop: (() => void) | undefined;
        while (nodes.length) {
          const node = nodes.pop()!;
          if (node.memoizedProps?.accessible === false && typeof node.memoizedProps.onPress === 'function') { dismissBackdrop = node.memoizedProps.onPress as () => void; break; }
          if (node.sibling) nodes.push(node.sibling);
          if (node.child) nodes.push(node.child);
        }
        expect(dismissBackdrop).toBeTypeOf('function');
        await act(async () => { dismissBackdrop!(); });
      } else {
        expect(target.props.onRequestClose).toBeTypeOf('function');
        await fireEvent(target, 'requestClose');
      }
    }
    expect(screen.queryByRole('header', { name: 'Business details' })).toBeNull();
    expect(selectProfile).not.toHaveBeenCalled();
    expect(archiveProfile).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: `Details for ${first.name}` })).toBeTruthy();
  });

  it('reports a switch error without pretending another business became active', async () => {
    selectProfile.mockImplementation(() => { throw new Error('Cannot switch this business.'); });
    const screen = await render(tree());
    await fireEvent.press(screen.getByRole('button', { name: `Switch to ${first.name}` }));
    expect(await screen.findByText('Cannot switch this business.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: `Switch to ${active.name}` })).toBeNull();
  });

  it('opens edit with the chosen profile and add with an empty form', async () => {
    const screen = await render(tree());
    await fireEvent.press(screen.getByRole('button', { name: `Details for ${first.name}` }));
    await fireEvent.press(screen.getByRole('button', { name: `Edit ${first.name}` }));
    expect(navigate).toHaveBeenLastCalledWith('BusinessProfileForm', { profile: first });
    await fireEvent.press(screen.getByRole('button', { name: /Add another business/ }));
    expect(navigate).toHaveBeenLastCalledWith('BusinessProfileForm', {});
  });

  it('confirms archiving and keeps restore reachable after the final profile is archived', async () => {
    profiles = [first]; selected = first;
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => {});
    archiveProfile.mockImplementation(async () => { profiles = []; selected = null; });
    const screen = await render(tree());
    await fireEvent.press(screen.getByRole('button', { name: `Details for ${first.name}` }));
    await fireEvent.press(screen.getByRole('button', { name: `Archive ${first.name}` }));
    expect(archiveProfile).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(`Archive "${first.name}"?`, expect.stringContaining('Nothing is deleted'), expect.any(Array));
    await act(async () => { await alert.mock.calls[0]![2]!.find((button) => button.text === 'Archive')!.onPress!(); });
    expect(archiveProfile).toHaveBeenCalledExactlyOnceWith(1);
    await screen.rerender(tree());
    expect(screen.getByText("Let's set up your first business")).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Show archived businesses' }));
    await fireEvent.press(await screen.findByRole('button', { name: `Restore ${archivedProfile.name}` }));
    expect(restoreProfile).toHaveBeenCalledExactlyOnceWith(3);
    await waitFor(() => expect(listArchived).toHaveBeenCalledTimes(2));
    await fireEvent.press(screen.getByRole('button', { name: 'Create a business profile' }));
    expect(navigate).toHaveBeenLastCalledWith('BusinessProfileForm', {});
  });

  it.each(['list', 'restore', 'archive'])('reports a failed %s action and keeps businesses available', async (action) => {
    const screen = await render(tree());
    if (action === 'archive') {
      archiveProfile.mockRejectedValue(new Error('Archive unavailable.'));
      const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => {});
      await fireEvent.press(screen.getByRole('button', { name: `Details for ${first.name}` }));
      await fireEvent.press(screen.getByRole('button', { name: `Archive ${first.name}` }));
      await act(async () => { await alert.mock.calls[0]![2]!.find((button) => button.text === 'Archive')!.onPress!(); });
      expect(await screen.findByText('Archive unavailable.')).toBeTruthy();
    } else {
      if (action === 'list') listArchived.mockRejectedValue(new Error('Archived businesses unavailable.'));
      else restoreProfile.mockRejectedValue(new Error('Restore unavailable.'));
      await fireEvent.press(screen.getByRole('button', { name: 'Show archived businesses' }));
      if (action === 'restore') await fireEvent.press(await screen.findByRole('button', { name: `Restore ${archivedProfile.name}` }));
      expect(await screen.findByText(action === 'list' ? 'Archived businesses unavailable.' : 'Restore unavailable.')).toBeTruthy();
      if (action === 'restore') expect(screen.getByText(archivedProfile.name)).toBeTruthy();
    }
    expect(screen.getByRole('header', { name: active.name })).toBeTruthy();
    expect(screen.getByRole('header', { name: first.name })).toBeTruthy();
  });
});
