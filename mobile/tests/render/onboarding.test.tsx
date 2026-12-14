import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../src/context/ThemeContext';
import type { BusinessProfileInput } from '../../src/lib/types';

const apiGet = vi.fn();
vi.mock('../../src/lib/api', () => ({ api: { get: (...args: unknown[]) => apiGet(...args) }, errorMessage: () => 'Error' }));
const createProfile = vi.fn(async (_input: BusinessProfileInput) => ({ id: 7 }));

vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 41, firstName: 'Ana', lastName: 'Reyes' } }),
}));
vi.mock('../../src/context/BusinessProfileContext', () => ({
  useBusinessProfiles: () => ({ createProfile }),
}));
vi.mock('../../src/lib/onboardingDraft', () => ({
  readOnboarding: async () => ({}),
  saveOnboardingDraft: async () => {},
  clearOnboarding: async () => {},
  dismissOnboarding: async () => {},
}));

const { OnboardingScreen } = await import('../../src/screens/OnboardingScreens');

beforeEach(() => {
  createProfile.mockClear();
  apiGet.mockReset();
});
afterEach(cleanup);

async function toOperatingDays() {
  const q = await render(
    <ThemeProvider initialMode="light">
      <OnboardingScreen onDone={vi.fn()} />
    </ThemeProvider>,
  );
  expect(q.getByText('Ana Reyes')).toBeTruthy();
  await fireEvent.changeText(q.getByLabelText('Business name'), "Nena's Store");
  await fireEvent.press(q.getByRole('button', { name: 'Sari-sari store' }));
  expect(q.queryByRole('button', { name: 'Choose starter categories' })).toBeNull();
  await fireEvent.press(q.getByRole('button', { name: 'Continue' }));
  return q;
}

describe('business setup', () => {
  it('adds optional starter categories to the first profile', async () => {
    apiGet.mockResolvedValue({ categories: [{ key: 'inventory', name: 'Inventory', description: 'For resale.' }] });
    const q = await toOperatingDays();
    expect(apiGet).not.toHaveBeenCalled();
    await fireEvent.press(q.getByRole('button', { name: /Starter categories/ }));
    await fireEvent.press(await q.findByRole('checkbox', { name: /Inventory/ }));
    await fireEvent.press(q.getByRole('button', { name: 'Create my business' }));
    expect(createProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ starterCategoryKeys: ['inventory'] }));
  });

  it('requires a valid number of operating days without asking for starting figures', async () => {
    const q = await toOperatingDays();
    expect(q.queryByLabelText(/opening balance|monthly expense estimate/i)).toBeNull();
    await fireEvent.changeText(q.getByLabelText('Operating days per month'), '32');
    await fireEvent.press(q.getByRole('button', { name: 'Create my business' }));
    expect(q.getByText('Enter a number between 1 and 31.')).toBeTruthy();
    expect(createProfile).not.toHaveBeenCalled();
  });

  it('creates the selected business type and lands on the ready step', async () => {
    const q = await toOperatingDays();
    await fireEvent.changeText(q.getByLabelText('Operating days per month'), '25');
    await fireEvent.press(q.getByRole('button', { name: 'Create my business' }));

    await waitFor(() => expect(createProfile).toHaveBeenCalledTimes(1));
    const [payload] = createProfile.mock.calls[0]!;
    expect(payload).toEqual({
      name: "Nena's Store", type: 'Sari-sari store', operatingDays: 25,
      availableFunds: 0, expectedMonthlyExpenses: null, largeExpenseThresholdPercent: 20,
    });
    expect(await q.findByText("Nena's Store is set up")).toBeTruthy();
  });
});
