import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Animated, Text } from 'react-native';
import { render } from '@testing-library/react-native';
import { Reveal } from '../../src/components/Reveal';

let reduced = false;
vi.mock('../../src/lib/useReducedMotion', () => ({ useReducedMotion: () => reduced }));

afterEach(() => {
  reduced = false;
  vi.restoreAllMocks();
});

/** Finishes every timing at once, so tests see the end state only. */
function finishTimings() {
  return vi.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: (done?: (result: { finished: boolean }) => void) => done?.({ finished: true }),
    stop: vi.fn(),
    reset: vi.fn(),
  }));
}

describe('Reveal leaving', () => {
  it('calls onLeft at once under reduced motion', async () => {
    reduced = true;
    const onLeft = vi.fn();
    await render(<Reveal leaving onLeft={onLeft}><Text>Saved</Text></Reveal>);
    expect(onLeft).toHaveBeenCalledTimes(1);
  });

  it('keeps the content readable until the fade-out finishes, then calls onLeft', async () => {
    finishTimings();
    const onLeft = vi.fn();
    const q = await render(<Reveal onLeft={onLeft}><Text>Saved</Text></Reveal>);
    expect(q.getByText('Saved')).toBeTruthy();
    expect(onLeft).not.toHaveBeenCalled();
    await q.rerender(<Reveal leaving onLeft={onLeft}><Text>Saved</Text></Reveal>);
    expect(onLeft).toHaveBeenCalledTimes(1);
  });
});
