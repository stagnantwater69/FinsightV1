import { beforeEach, describe, expect, it, vi } from 'vitest';

// A native module with no JS implementation; see themePreference.test.ts.
const store = new Map<string, string>();
const state = { failReads: false };
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => {
    if (state.failReads) throw new Error('locked');
    return store.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => { store.set(key, value); },
}));

const { markLaunchSeen, readLaunchSeen } = await import('../src/lib/launchStore');

beforeEach(() => {
  store.clear();
  state.failReads = false;
});

describe('launch seen flag', () => {
  it('is unset on a fresh install and set once the sequence has played', async () => {
    expect(await readLaunchSeen()).toBe(false);
    await markLaunchSeen();
    expect(await readLaunchSeen()).toBe(true);
  });

  it('reads as unseen when the keystore fails, so the worst case is the full sequence again', async () => {
    await markLaunchSeen();
    state.failReads = true;
    expect(await readLaunchSeen()).toBe(false);
  });
});
