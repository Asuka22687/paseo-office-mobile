import { Icon } from "../../../host/ui";
import { useEffect, useState } from "react";
import { Animated, Platform, StyleSheet, View, type ViewStyle } from "react-native";
import type { NativeColors } from "../../../kit/design/native";
import { corner, MARKS } from "../../../kit/design/look";
import type { SpaceState } from "./model";

// What a workspace is doing, before its name, as Paseo's own list has it: the same marks, sizes, colors and turn (0.22.4). Gray has nothing to
// do, green is to be read, red has failed. Blue in a ring that turns is at work, a broken ring waits, and amber asks for an answer.
const DOT = 6, RING = 12, BOX = 14, STROKE = 1.5, TURN_MS = 900, STEPS = 27;
const center = { alignItems: "center", justifyContent: "center" } as const, ring = { position: "absolute", width: RING, height: RING, borderRadius: corner.pill, borderWidth: STROKE } as const;

/** A browser turns it by itself, and all of them stand alike at any time. */
let turning: ViewStyle | undefined;
const turn = () => turning ??= StyleSheet.create({ turn: { animationKeyframes: [{ "0%": { transform: "rotate(0deg)" }, "100%": { transform: "rotate(360deg)" } }], animationDuration: TURN_MS + "ms", animationTimingFunction: `steps(${STEPS})`, animationIterationCount: "infinite" } as ViewStyle }).turn;
function WebArc({ color }: { color: string }) {
  const [since] = useState(() => performance.now() % TURN_MS);
  return <View style={[ring, turn(), { borderColor: "transparent", borderTopColor: color, opacity: 0.9, animationDelay: -since + "ms" } as ViewStyle]} />;
}
/** On a phone one wheel, which needs no JavaScript while it turns, turns all of them. */
let wheel: { value: Animated.Value; users: number; loop?: Animated.CompositeAnimation } | undefined;
function PhoneArc({ color }: { color: string }) {
  const own = wheel ??= { value: new Animated.Value(0), users: 0 };
  useEffect(() => {
    if (!own.users++) {
      own.value.setValue(0);
      // `isInteraction` would keep all that waits for the end of animations waiting for good.
      own.loop = Animated.loop(Animated.timing(own.value, { toValue: 1, duration: TURN_MS, easing: at => Math.floor(at * STEPS) / STEPS, useNativeDriver: true, isInteraction: false }));
      own.loop.start();
    }
    return () => { if (!--own.users) own.loop?.stop(); };
  }, [own]);
  return <Animated.View style={[ring, { borderColor: "transparent", borderTopColor: color, opacity: 0.9, transform: [{ rotate: own.value.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] }]} />;
}
const Arc = Platform.OS === "web" ? WebArc : PhoneArc;

/** Drawn as they are in Paseo, where no icon of a name is quite the same. */
const pictures = new Map<string, { svg: string }>();
function picture(svg: string) {
  const known = pictures.get(svg) ?? { svg };
  pictures.set(svg, known);
  return known;
}
const waitingRing = (color: string) => picture(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" fill="none"><circle cx="5" cy="5" r="4.25" stroke="${color}" stroke-width="1.5" stroke-dasharray="1.669 1.669" transform="rotate(-101.25 5 5)"/></svg>`);
const alert = (color: string, ground: string) => picture(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${color}" stroke="${ground}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>`);

export function Mark({ state, colors }: { state: SpaceState; colors: NativeColors }) {
  const hues = MARKS[colors.dark ? "dark" : "light"], dot = (color: string, opacity = 1) => <View style={{ width: DOT, height: DOT, borderRadius: corner.pill, backgroundColor: color, opacity }} />;
  return <View style={{ width: BOX, height: BOX, ...center }}>
    {state === "running" ? <><View style={[ring, { borderColor: hues.running, opacity: 0.3 }]} /><Arc color={hues.running} />{dot(hues.running)}</> :
      state === "waiting" ? <Icon icon={waitingRing(hues.running)} size={10} /> : state === "needs_input" ? <Icon icon={alert(hues.needs_input, colors.surface0)} size={12} /> :
      state === "done" ? dot(colors.foregroundExtraMuted, 0.3) : dot(hues[state])}
  </View>;
}
