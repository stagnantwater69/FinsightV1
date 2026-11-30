import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Animated } from 'react-native';
import { render } from '@testing-library/react-native';
import { AskFinSightFab } from '../../src/components/AskFinSightFab';
import { FinAvatar } from '../../src/components/FinAvatar';
import { ThemeProvider } from '../../src/context/ThemeContext';

let reduced = false;
vi.mock('../../src/lib/useReducedMotion', () => ({ useReducedMotion: () => reduced }));
vi.mock('../../src/components/tour/targets', () => ({ useTourTarget: () => ({ ref: () => undefined, onLayout: () => undefined }) }));

afterEach(() => {
  reduced = false;
  vi.restoreAllMocks();
});

/** Persistent controls may draw attention briefly, never forever. */
describe('attention loops', () => {
  it('bobs the Ask FinSight button a few times, then stops', async () => {
    const loop = vi.spyOn(Animated, 'loop');
    await render(<AskFinSightFab onPress={() => undefined} />);
    expect(loop).toHaveBeenCalledTimes(1);
    const iterations = loop.mock.calls[0][1]?.iterations;
    expect(iterations).toBeGreaterThan(0);
    expect(iterations).toBeLessThanOrEqual(3);
  });

  it('keeps the button still under reduced motion', async () => {
    reduced = true;
    const loop = vi.spyOn(Animated, 'loop');
    await render(<AskFinSightFab onPress={() => undefined} />);
    expect(loop).not.toHaveBeenCalled();
  });

  it("pulses Fin's ring only while an answer is being worked out, and stops it after", async () => {
    const stop = vi.fn();
    const loop = vi.spyOn(Animated, 'loop').mockReturnValue({ start: vi.fn(), stop, reset: vi.fn() });
    const q = await render(<FinAvatar />, { wrapper: ({ children }) => <ThemeProvider initialMode="light">{children}</ThemeProvider> });
    expect(loop).not.toHaveBeenCalled();
    await q.rerender(<FinAvatar thinking />);
    expect(loop).toHaveBeenCalledTimes(1);
    await q.rerender(<FinAvatar />);
    expect(stop).toHaveBeenCalled();
  });
});
