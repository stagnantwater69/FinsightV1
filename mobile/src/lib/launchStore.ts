import * as SecureStore from "expo-secure-store";

/**
 * Whether this device has already watched the full launch sequence.
 *
 * The first launch after install plays it; later launches skip it and fade
 * straight into the app (product decision, 2026-11-30). Per device, like the
 * theme, and in SecureStore for the reason themeStore.ts gives. Errors read as
 * "not seen": the worst case is the full sequence once more.
 */
const KEY = "finsight.launch-seen";

export async function readLaunchSeen(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(KEY)) === "1";
  } catch {
    return false;
  }
}

export async function markLaunchSeen(): Promise<void> {
  try {
    await SecureStore.setItemAsync(KEY, "1");
  } catch {
    // Not saved means the sequence plays again next time, nothing worse.
  }
}
