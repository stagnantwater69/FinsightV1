import { Easing, Platform } from "react-native";

/** Fast start, long settle: the curve every FinSight entrance and fill uses. */
export const SETTLE = Easing.bezier(0.16, 1, 0.3, 1);

/** Durations in ms. UI stays within 180–320; chart fills within 320–450. */
export const DURATION = {
  quick: 180,
  ui: 260,
  sheet: 320,
  chart: 450,
} as const;

/** transform/opacity can run on the native driver everywhere but web. Read at call time. */
export const nativeDriver = (): boolean => Platform.OS !== "web";
