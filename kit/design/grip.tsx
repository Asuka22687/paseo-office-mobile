import type { PluginTheme } from "../../host/contract";
import { Icon } from "../../host/ui";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Animated, PanResponder, Platform, Text } from "react-native";
import { glide } from "./motion";
import { blockColors, blockOf, corner, ink, lifted, line, motion, raised, REACH, TOUCH, type } from "./tokens";
import { t } from "../../core/shared/words";

const web = Platform.OS === "web", EDGE = 8, SIDE = blockOf(true).edge, STAY_MS = 1500;

/**
 * At the right edge of a long document or list, there while it moves and a moment longer. Pulled up or down it goes through all of it, and says
 * where that is: a page, a day, a letter. It lets go of a finger that moves sideways, which is meant for the page. `showRef` makes it appear.
 */
export function Grip({ theme, y, maxY, height, top = 0, label, quiet, showRef, onStart, onMove, onStep }: {
  theme: PluginTheme; /** How far down the document is, of at most `maxY`. */ y: Animated.Value; maxY: number; /** What it goes along, below `top`. */ height: number; top?: number; label: string; /** Only while it is held. */ quiet?: boolean;
  showRef: Ref<() => void>; onStart(): number; onMove(y: number): void; onStep(delta: number): void;
}) {
  const c = theme.colors, paint = blockColors(c), room = Math.max(1, height - TOUCH - 2 * EDGE), latest = useRef({ onStart, onMove, scale: 1 });
  latest.current = { onStart, onMove, scale: maxY / room };
  const [shown, setShown] = useState(false), [held, setHeld] = useState(false);
  const [{ opacity, state, show, pan }] = useState(() => {
    const opacity = new Animated.Value(0), state = { shown: false, held: false, from: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined };
    const fade = (toValue: number, then?: () => void) => glide(opacity, toValue, motion.shift, then);
    const show = () => {
      clearTimeout(state.timer);
      if (!state.held) state.timer = setTimeout(() => { state.shown = false; fade(0, () => { if (!state.shown) setShown(false); }); }, STAY_MS);
      if (state.shown) return;
      state.shown = true;
      setShown(true);
      fade(1);
    };
    const hold = (held: boolean) => { state.held = held; setHeld(held); show(); };
    const pan = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => { state.from = latest.current.onStart(); show(); },
      onPanResponderTerminationRequest: (_event, { dx, dy }) => !state.held && Math.abs(dx) > Math.abs(dy),
      onPanResponderMove: (_event, { dx, dy }) => {
        if (!state.held && Math.abs(dy) > 4 && Math.abs(dy) >= Math.abs(dx)) hold(true);
        if (state.held) latest.current.onMove(state.from + dy * latest.current.scale);
      },
      onPanResponderRelease: () => hold(false),
      onPanResponderTerminate: () => hold(false),
    });
    return { opacity, state, show, pan };
  });
  useImperativeHandle(showRef, () => show, [show]);
  useEffect(() => () => clearTimeout(state.timer), [state]);
  // Two views, as the one moves along with the page and the other fades by itself.
  return <Animated.View pointerEvents={shown ? "box-none" : "none"} style={{ position: "absolute", right: 0, top: top + EDGE - REACH.top, paddingVertical: REACH.top, paddingRight: SIDE,
    transform: [{ translateY: y.interpolate({ inputRange: [0, Math.max(1, maxY)], outputRange: [0, room], extrapolate: "clamp" }) }] }}>
    <Animated.View {...pan.panHandlers} hitSlop={{ ...REACH, right: SIDE }} accessible accessibilityRole="adjustable" accessibilityLabel={quiet ? t("Fast scroll") : t("Jump to page")} accessibilityValue={{ text: label }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]} onAccessibilityAction={({ nativeEvent }) => onStep(nativeEvent.actionName === "increment" ? 1 : -1)}
      style={[{ ...lifted, borderRadius: corner.pill, ...line, gap: 6, minHeight: TOUCH, paddingLeft: quiet && !held ? 8 : 16, paddingRight: quiet && !held ? 8 : 12, opacity, backgroundColor: held ? paint.on : raised(c) },
        // Beside the thumb, which would cover the number.
        held && { marginRight: 60 },
        // A browser would scroll what is below.
        web && { touchAction: "none", userSelect: "none", cursor: "grab" } as object]}>
      {(!quiet || held) && <Text numberOfLines={1} style={{ color: held ? ink(c) : c.foreground, fontSize: held ? type(theme).title : type(theme).text, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{label}</Text>}
      <Icon name="ChevronsUpDown" size={18} color={held ? ink(c) : c.foregroundMuted} />
    </Animated.View>
  </Animated.View>;
}
