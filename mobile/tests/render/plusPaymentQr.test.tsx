import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react-native';
import type { SubscriptionSummary } from '../../src/lib/types';

vi.mock('@react-native-community/datetimepicker', () => ({ default: () => null }));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: vi.fn() }), useIsFocused: () => true, useFocusEffect: () => {} }));
vi.mock('expo-image-picker', () => ({ launchImageLibraryAsync: vi.fn() }));
vi.mock('../../src/lib/api', () => ({ api: { post: vi.fn() }, errorMessage: () => 'Request failed.' }));

const { ThemeProvider } = await import('../../src/context/ThemeContext');
const { PlusPayment } = await import('../../src/components/PlusPayment');

const QR = 'data:image/png;base64,iVBORw0KGgo=';

function summary(paymentQr: SubscriptionSummary['paymentQr']) {
  return {
    plan: 'FREE',
    catalogue: { plus: { priceCentavos: 9900, periodDays: 30 } },
    payments: [],
    paymentAccounts: { GOTYME: { name: 'Test GoTyme Owner', number: '09000000001' }, MAYA: { name: 'Test Maya Owner', number: '09000000002' } },
    paymentQr,
  } as unknown as SubscriptionSummary;
}

const show = (qr: SubscriptionSummary['paymentQr']) =>
  render(
    <ThemeProvider initialMode="light">
      <PlusPayment summary={summary(qr)} onSent={() => {}} />
    </ThemeProvider>,
  );

describe('Plus payment QR codes (Android)', () => {
  it('shows a QR beside the account that has one', async () => {
    const screen = await show({ GOTYME: QR, MAYA: null });
    expect(screen.getByLabelText('GoTyme QR code for Test GoTyme Owner').props.source).toEqual({ uri: QR });
    expect(screen.queryByLabelText(/Maya QR code/)).toBeNull();
  });

  it('shows names and numbers only when no QR is uploaded', async () => {
    const screen = await show({ GOTYME: null, MAYA: null });
    expect(screen.getByText('09000000001')).toBeTruthy();
    expect(screen.queryByLabelText(/QR code for/)).toBeNull();
  });
});
