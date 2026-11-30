import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, type ViewStyle } from "react-native";
import { DURATION, nativeDriver, SETTLE } from "../lib/motion";
import { useReducedMotion } from "../lib/useReducedMotion";

/**
 * Fades and lifts content in once, when it mounts. Put it where loaded content
 * replaces a skeleton: a refresh keeps it mounted, so it never replays.
 * Reduced motion shows the content at once.
 *
 * `leaving` fades it back out and then calls `onLeft`, so the caller can
 * unmount it; reduced motion calls `onLeft` straight away.
 */
export function Reveal({
  children,
  style,
  leaving = false,
  onLeft,
}: {
  children: ReactNode;
  style?: ViewStyle;
  leaving?: boolean;
  onLeft?: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const progress = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;

  useEffect(() => {
    if (reduceMotion) {
      progress.setValue(1);
      return;
    }
    const animation = Animated.timing(progress, { toValue: 1, duration: DURATION.ui, easing: SETTLE, useNativeDriver: nativeDriver() });
    animation.start();
    return () => animation.stop();
  }, [reduceMotion, progress]);

  const onLeftRef = useRef(onLeft);
  onLeftRef.current = onLeft;
  useEffect(() => {
    if (!leaving) return;
    if (reduceMotion) {
      onLeftRef.current?.();
      return;
    }
    const animation = Animated.timing(progress, { toValue: 0, duration: DURATION.quick, easing: Easing.in(Easing.cubic), useNativeDriver: nativeDriver() });
    animation.start(({ finished }) => {
      if (finished) onLeftRef.current?.();
    });
    return () => animation.stop();
  }, [leaving, reduceMotion, progress]);

  return (
    <Animated.View
      style={[
        style,
        {
          opacity: progress,
          transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}
