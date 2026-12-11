import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../src/context/ThemeContext';

const createProfile = vi.fn(async () => ({ id: 7 }));
const get = vi.fn();

vi.mock('../../src/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/api')>();
  return { ...actual, api: { ...actual.api, get: (...args: unknown[]) => get(...args) } };
});

vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ profile: { id: 41 } }),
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
  get.mockReset();
});
afterEach(cleanup);

async function toStartingFigures() {
  const q = await render(
    <ThemeProvider initialMode="light">
      <OnboardingScreen onDone={vi.fn()} />
    </ThemeProvider>,
  );
  await fireEvent.changeText(q.getByLabelText('Business name'), "Nena's Store");
  await fireEvent.press(q.getByRole('button', { name: 'Sari-sari store' }));
  await fireEvent.press(q.getByRole('button', { name: 'Continue' }));
  return q;
}

describe('business setup', () => {
  it('works the starting daily target out of the owner\'s own figures', async () => {
    const q = await toStartingFigures();
    expect(q.getByLabelText(/Enter monthly expenses and open days/)).toBeTruthy();

    await fireEvent.changeText(q.getByLabelText('Starting monthly expense estimate (PHP)'), '30,000');
    await fireEvent.changeText(q.getByLabelText('Operating days per month'), '25');

    expect(q.getByLabelText(/Starting daily sales target ₱1,200\.00,/)).toBeTruthy();
  });

  it('creates the business from step 2 and lands on the ready step', async () => {
    const q = await toStartingFigures();
    await fireEvent.changeText(q.getByLabelText('Opening balance (PHP)'), '5000');
    await fireEvent.changeText(q.getByLabelText('Starting monthly expense estimate (PHP)'), '30000');
    await fireEvent.changeText(q.getByLabelText('Operating days per month'), '25');
    await fireEvent.press(q.getByRole('button', { name: 'Create my business' }));

    await waitFor(() => expect(createProfile).toHaveBeenCalledTimes(1));
    expect(await q.findByText("Nena's Store is set up")).toBeTruthy();
  });

  it('creates only the starter categories the owner selects', async () => {
    get.mockResolvedValue({
      categories: [
        { key: 'inventory', name: 'Inventory', description: 'Goods for resale.' },
        { key: 'rent', name: 'Rent', description: 'Rent for your store.' },
      ],
    });
    const q = await render(
      <ThemeProvider initialMode="light"><OnboardingScreen onDone={vi.fn()} /></ThemeProvider>,
    );
    await fireEvent.changeText(q.getByLabelText('Business name'), "Nena's Store");
    await fireEvent.press(q.getByRole('button', { name: 'Sari-sari store' }));
    await fireEvent.press(q.getByRole('button', { name: 'Choose starter categories' }));
    await fireEvent.press(await q.findByRole('checkbox', { name: /Inventory/ }));
    await fireEvent.press(q.getByRole('button', { name: 'Continue' }));
    await fireEvent.changeText(q.getByLabelText('Opening balance (PHP)'), '5000');
    await fireEvent.changeText(q.getByLabelText('Starting monthly expense estimate (PHP)'), '30000');
    await fireEvent.changeText(q.getByLabelText('Operating days per month'), '25');
    await fireEvent.press(q.getByRole('button', { name: 'Create my business' }));

    expect(get).toHaveBeenCalledWith('/business-profiles/starter-categories', { type: 'Sari-sari store' }, expect.any(AbortSignal));
    await waitFor(() => expect(createProfile).toHaveBeenCalledWith(expect.objectContaining({ starterCategoryKeys: ['inventory'] })));
  });
});
