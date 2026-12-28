import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, type ViewStyle } from "react-native";
import { motion } from "./tokens";

/** Android's "Remove animations", which React Native does not follow by itself. */
let none = false, spoken = false, asked = false;
function ask() {
  if (asked) return;
  asked = true;
  AccessibilityInfo?.isReduceMotionEnabled?.().then(on => { none = on; }, () => {});
  AccessibilityInfo?.addEventListener?.("reduceMotionChanged", on => { none = on; });
  // A browser says yes to everybody.
  if (Platform.OS === "web") return;
  AccessibilityInfo?.isScreenReaderEnabled?.().then(on => { spoken = on; }, () => {});
  AccessibilityInfo?.addEventListener?.("screenReaderChanged", on => { spoken = on; });
}
/** Whether the screen is read aloud (TalkBack). Nothing goes out of the way by itself then. */
export const isSpoken = () => { ask(); return spoken; };
/** Moves a value there, on the phone's own thread. Everything that moves by itself goes through here. `done` is not for what is stopped by the next move. */
export function glide(value: Animated.Value, toValue: number, duration: number, done?: () => void) {
  ask();
  Animated.timing(value, { toValue, duration: none ? 0 : duration, easing: Easing?.out(Easing.cubic), useNativeDriver: Platform.OS !== "web" }).start(done && (({ finished }) => { if (finished) done(); }));
}

/** What fades away and comes back, and keeps its place meanwhile. */
export function Show({ on, children }: { on: boolean; children: ReactNode }) {
  const [shown] = useState(() => new Animated.Value(on ? 1 : 0));
  useEffect(() => { glide(shown, on ? 1 : 0, motion.show); }, [on]);
  return <Animated.View collapsable={false} pointerEvents={on ? "auto" : "none"} style={{ opacity: shown }}>{children}</Animated.View>;
}

/**
 * One page after another in the same place. Another `at` comes in from the right, and what one goes `back` to from the left: so is one of less
 * `depth`. What was there is gone at once, so that nothing is seen through something else. Nothing moves for an empty `at`, which is still being
 * read, nor for the first. `up` is for a bar along the lower edge: it comes from there.
 */
export function Enter({ at, depth = 0, back = false, up, style, children }: { at: string; depth?: number; back?: boolean; up?: boolean; style?: ViewStyle; children: ReactNode }) {
  const seen = useRef({ at, depth }), [{ move, shown }] = useState(() => ({ move: new Animated.Value(0), shown: new Animated.Value(1) }));
  useLayoutEffect(() => {
    const { at: was, depth: deep } = seen.current;
    if (!at || at === was) return;
    seen.current = { at, depth };
    if (!was) return;
    const left = !up && (back || depth < deep);
    move.setValue(left ? -motion.slide : motion.slide);
    shown.setValue(0);
    glide(move, 0, up ? motion.shift : left ? motion.leave : motion.enter);
    glide(shown, 1, motion.show);
  }, [at]);
  // The view keeps all of this at rest too: Android takes a field in it from the keyboard when it comes or goes.
  return <Animated.View collapsable={false} style={{ ...up ? {} : { flex: 1, minHeight: 0 }, ...style, opacity: shown, transform: [up ? { translateY: move } : { translateX: move }] }}>{children}</Animated.View>;
}
