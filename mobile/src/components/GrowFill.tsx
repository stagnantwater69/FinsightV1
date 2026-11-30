import { useEffect, useRef, useState } from "react";
import { Animated, type DimensionValue, type ViewStyle } from "react-native";
import { DURATION, nativeDriver, SETTLE } from "../lib/motion";
import { useReducedMotion } from "../lib/useReducedMotion";

/**
 * The filled part of a bar, growing to `percent` whenever the value changes,
 * so the eye reads "how much" before it reads the number. Reduced motion, and
 * a repeat render with the same value, just show the final fill.
 *
 * The fill is a full-width bar slid in from the side with `translateX`, so it
 * runs on the native driver; Home starts several fills during its first
 * render, when the JS thread is busiest. It clips itself, because not every
 * track has `overflow: hidden`, and a slide keeps the rounded tip that a
 * `scaleX` would squash. `anchor="end"` grows leftward from the right edge.
 */
export function GrowFill({ percent, style, anchor = "start" }: { percent: number; style?: ViewStyle; anchor?: "start" | "end" }) {
  const reduceMotion = useReducedMotion();
  const to = Math.max(0, Math.min(100, percent));
  const progress = useRef(new Animated.Value(reduceMotion ? to / 100 : 0)).current;
  const [trackWidth, setTrackWidth] = useState(0);

  useEffect(() => {
    if (reduceMotion) {
      progress.setValue(to / 100);
      return;
    }
    const animation = Animated.timing(progress, { toValue: to / 100, duration: DURATION.chart, easing: SETTLE, useNativeDriver: nativeDriver() });
    animation.start();
    return () => animation.stop();
  }, [to, reduceMotion, progress]);

  const { height = "100%", borderRadius } = style ?? {};
  const fill: Animated.WithAnimatedValue<ViewStyle> | null = trackWidth > 0
    ? {
        width: trackWidth,
        transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [anchor === "end" ? trackWidth : -trackWidth, 0] }) }],
      }
    // Not measured yet: reduced motion shows the final fill at once; otherwise
    // the grow starts from empty anyway, so draw nothing rather than flash full.
    : reduceMotion ? { width: `${to}%` as DimensionValue, alignSelf: anchor === "end" ? "flex-end" : "flex-start" } : null;

  return (
    <Animated.View
      testID="grow-fill-track"
      pointerEvents="none"
      onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
      style={{ width: "100%", height, borderRadius, overflow: "hidden" }}
    >
      {fill ? <Animated.View testID="grow-fill" style={[{ height: "100%" }, style, fill]} /> : null}
    </Animated.View>
  );
}
