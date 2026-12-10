import React, { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render } from '@testing-library/react-native';
import { InfoTip } from '../../src/components/InfoTip';
import { Field } from '../../src/components/ui';
import { ThemeProvider } from '../../src/context/ThemeContext';
import { NetGuide } from '../../src/lib/figureGuides';

function Threshold() {
  const [value, setValue] = useState('');
  return (
    <ThemeProvider initialMode="light">
      <Field
        label="Flag single expenses over (PHP), optional"
        value={value}
        onChangeText={setValue}
        labelInfo={
          <InfoTip title="What the large-expense flag does" label="About the large-expense flag">
            <NetGuide sales={18000} expenses={2500} net={15500} />
          </InfoTip>
        }
      />
    </ThemeProvider>
  );
}

describe('InfoTip', () => {
  it('opens its guide in a centred popup and keeps the field named by its label alone', async () => {
    const q = await render(<Threshold />);
    // The (i) beside the label must not leak into the input's accessible name.
    expect(q.getByLabelText('Flag single expenses over (PHP), optional')).toBeTruthy();
    expect(q.queryByText('What the large-expense flag does')).toBeNull();

    await fireEvent.press(q.getByRole('button', { name: 'About the large-expense flag' }));

    expect(q.getByText('What the large-expense flag does')).toBeTruthy();
    expect(q.getByText(/18,000\.00 − .*2,500\.00 = .*15,500\.00/)).toBeTruthy();
  });

  it('closes the popup from its × button', async () => {
    const q = await render(<Threshold />);
    await fireEvent.press(q.getByRole('button', { name: 'About the large-expense flag' }));
    await fireEvent.press(q.getByRole('button', { name: 'Close What the large-expense flag does' }));
    expect(q.queryByText('What the large-expense flag does')).toBeNull();
  });
});
