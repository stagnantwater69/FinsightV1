import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { GrowFill } from '../../src/components/GrowFill';

let reduced = false;
vi.mock('../../src/lib/useReducedMotion', () => ({ useReducedMotion: () => reduced }));

afterEach(() => {
  reduced = false;
});

const layout = (width: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width, height: 8 } } });

/** The fill's resting offset: a full-width bar slid so `percent` of it shows. */
function restingOffset(q: Awaited<ReturnType<typeof render>>) {
  const style = StyleSheet.flatten(q.getByTestId('grow-fill').props.style) as { width: number; transform: { translateX: number }[] };
  return { width: style.width, translateX: style.transform[0].translateX };
}

describe('GrowFill', () => {
  it('shows the final fill before the track is measured under reduced motion', async () => {
    reduced = true;
    const q = await render(<GrowFill percent={40} style={{ backgroundColor: 'red' }} />);
    expect(StyleSheet.flatten(q.getByTestId('grow-fill').props.style).width).toBe('40%');
  });

  it('draws nothing before measuring when it is about to grow from empty', async () => {
    const q = await render(<GrowFill percent={40} />);
    expect(q.queryByTestId('grow-fill')).toBeNull();
  });

  it('rests at the final value once measured, and clamps out-of-range values', async () => {
    reduced = true;
    const q = await render(<GrowFill percent={40} />);
    await act(async () => fireEvent(q.getByTestId('grow-fill-track'), 'layout', layout(200)));
    expect(restingOffset(q)).toEqual({ width: 200, translateX: -120 });

    await q.rerender(<GrowFill percent={150} />);
    expect(restingOffset(q).translateX).toBeCloseTo(0);
  });

  it('grows leftward from the right edge with anchor="end"', async () => {
    reduced = true;
    const q = await render(<GrowFill anchor="end" percent={25} />);
    await act(async () => fireEvent(q.getByTestId('grow-fill-track'), 'layout', layout(200)));
    expect(restingOffset(q)).toEqual({ width: 200, translateX: 150 });
  });
});
