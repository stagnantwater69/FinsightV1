import { testScreen } from './support/screen';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../src/context/ThemeContext';

const apiGet = vi.fn();
const apiPost = vi.fn();

vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
  useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
}));
vi.mock('../../src/lib/api', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args), post: (...args: unknown[]) => apiPost(...args) },
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : 'Request failed.'),
}));

const { SupportScreen, SupportTicketScreen } = await import('../../src/screens/SupportScreens');
const Support = testScreen(SupportScreen);
const Ticket = testScreen(SupportTicketScreen);

const thread = {
  id: 7, subject: 'Scan stuck', category: 'RECEIPT_SCAN', status: 'OPEN', lastMessageAt: '2026-12-10T02:00:00.000Z',
  resolvedAt: null, createdAt: '2026-12-10T01:00:00.000Z',
  messages: [
    { id: 1, fromAdmin: false, body: 'It spins forever.', readAt: null, createdAt: '2026-12-10T01:00:00.000Z' },
    { id: 2, fromAdmin: true, body: 'Try updating the app.', readAt: null, createdAt: '2026-12-10T02:00:00.000Z' },
  ],
};
const navigation = { navigate: vi.fn(), goBack: vi.fn() };

beforeEach(() => {
  apiGet.mockReset();
  apiPost.mockReset().mockResolvedValue({});
  navigation.navigate.mockReset();
});

describe('Report a problem (Android)', () => {
  it('asks for a subject and message, then sends and opens the thread', async () => {
    apiGet.mockResolvedValue({ tickets: [] });
    apiPost.mockResolvedValue(thread);
    const screen = await render(<ThemeProvider initialMode="light"><Support navigation={navigation} /></ThemeProvider>);
    expect(await screen.findByText('None yet.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Send to support' }));
    expect(screen.getByText('Add a short subject.')).toBeTruthy();
    expect(apiPost).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByLabelText(/^Subject/), 'Scan stuck');
    await fireEvent.changeText(screen.getByLabelText(/What happened/), 'It spins forever.');
    await fireEvent.press(screen.getByRole('button', { name: 'Send to support' }));
    await waitFor(() => expect(navigation.navigate).toHaveBeenCalledWith('SupportTicket', { id: 7 }));
    expect(apiPost).toHaveBeenCalledWith('/support/tickets', { subject: 'Scan stuck', category: 'OTHER', body: 'It spins forever.' });
  });

  it('shows the thread and marks replies read up to the last one shown', async () => {
    apiGet.mockResolvedValue(thread);
    const screen = await render(<ThemeProvider initialMode="light"><Ticket navigation={navigation} route={{ params: { id: 7 } }} /></ThemeProvider>);
    expect(await screen.findByText('Try updating the app.')).toBeTruthy();
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/support/tickets/7/read', { upTo: 2 }));
  });
});
