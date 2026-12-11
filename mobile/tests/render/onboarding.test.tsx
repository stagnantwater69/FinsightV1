import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../src/context/ThemeContext';
import type { BusinessProfileInput } from '../../src/lib/types';

const createProfile = vi.fn(async (_input: BusinessProfileInput) => ({ id: 7 }));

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
  expect(q.queryByRole('button', { name: 'Choose starter categories' })).toBeNull();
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

  it('creates the selected business type and lands on the ready step', async () => {
    const q = await toStartingFigures();
    await fireEvent.changeText(q.getByLabelText('Opening balance (PHP)'), '5000');
    await fireEvent.changeText(q.getByLabelText('Starting monthly expense estimate (PHP)'), '30000');
    await fireEvent.changeText(q.getByLabelText('Operating days per month'), '25');
    await fireEvent.press(q.getByRole('button', { name: 'Create my business' }));

    await waitFor(() => expect(createProfile).toHaveBeenCalledTimes(1));
    const [payload] = createProfile.mock.calls[0]!;
    expect(payload.type).toBe('Sari-sari store');
    expect(payload).not.toHaveProperty('starterCategoryKeys');
    expect(await q.findByText("Nena's Store is set up")).toBeTruthy();
  });
});
