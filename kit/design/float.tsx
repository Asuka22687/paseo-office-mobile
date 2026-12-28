import type { PluginTheme } from "../../host/contract";
import { Icon } from "../../host/ui";
import { createContext, type ReactNode, type Ref, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { Animated, type GestureResponderEvent, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, Text, View } from "react-native";
import { useFold } from "./fold";
import { Grip } from "./grip";
import { glide, Show } from "./motion";
import { Pressable } from "./press";
import { blockColors, blockOf, corner, HEAD, lifted, line, motion, raised, scrolling, TOUCH, type, veil } from "./tokens";
import { t } from "../../core/shared/words";

type Scrolled = NativeSyntheticEvent<NativeScrollEvent>;
type List = { scrollToOffset?(to: { offset: number; animated: boolean }): void; scrollTo?(to: { y: number; animated: boolean }): void };
/** What a list says of the row that is so far down in it, below the room for the bars: the name of the part it is in, which stays in sight, and what the grip shows of it, for a list that may be long.
 * With `row`, which stands there, a finger that holds one and is pulled on picks all it passes: `pick` gets the first and the last of them. */
export interface Tells { part?(y: number): string | undefined; mark?(y: number): string; row?(y: number, x: number): number; pick?(first: number, last: number): void }
interface Page { top: number; bottom: number; pulling: boolean; hold(row: number): void; list: { current: List | null }; tells: { current: Tells }; onScroll(event: Scrolled): void; sized(content: number): void }
const Around = createContext<Page | null>(null);

/** So many times as high as the page, a list has a grip. */
const LONG = 4;
const STRIPS = 10, STRIP = 2, OVER = 0.96;
/** This near the bars a list goes along with the finger that picks. */
const NEAR = 48;
/** What passes under the bars fades away toward the edge. Drawn in strips: a gradient is not to be had in every version of React Native. */
const Edge = ({ color, solid = 0, up }: { color: string; solid?: number; up?: boolean }) => <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, [up ? "bottom" : "top"]: 0, flexDirection: up ? "column-reverse" : "column" }}>
  <View style={{ height: solid, backgroundColor: veil(color, OVER) }} />
  {Array.from({ length: STRIPS }, (_, at) => <View key={at} style={{ height: STRIP, backgroundColor: veil(color, OVER * (1 - (at + 1) / (STRIPS + 1))) }} />)}
</View>;

/**
 * A page of a phone with a long list, as in Samsung's own apps: the head (`title`, `field`, `head`) and `foot` lie over the list, go out of the way when it goes down, and are
 * back as soon as it goes up a little or is at its top. The list in it takes `useFloat`. While something is picked or typed the page is `still`.
 * `lines`, which say what was just done, stay over the foot. Another `list` begins as it was left. `up` takes the list to its top.
 * In a `sheet` nothing goes away; a long list has the way back to its top. On a computer all of it stands one below the other.
 */
export function Floating({ theme, compact, list, sheet, still = sheet, title, field, head: under, foot, lines, up, children }: {
  theme: PluginTheme; compact: boolean; list: string; sheet?: boolean; still?: boolean; title?: ReactNode; /** The `SearchBox` of a phone, while there is one: where it stands on all pages is said here. */ field?: ReactNode; /** What is below the title. */ head?: ReactNode; foot?: ReactNode; lines?: ReactNode; up?: Ref<() => void>; children: ReactNode;
}) {
  const head = title || field ? <>{title}{field && <View style={{ ...line, minHeight: HEAD, paddingHorizontal: blockOf(true).edge }}>{field}</View>}{under}</> : under;
  const { colors } = theme, { ground } = blockColors(colors), fold = useFold(list);
  const [high, setHigh] = useState({ head: head ? HEAD : 0, foot: 0, lines: 0, view: 0, /** -1 until it is known. */ content: -1 }), [away, setAway] = useState(false), [part, setPart] = useState(""), [mark, setMark] = useState("");
  const [{ move, y, now }] = useState(() => ({ move: new Animated.Value(0), y: new Animated.Value(0), now: { y: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined } }));
  // What is as short as the page does not move, and would not bring them back. A page is measured after what is in it.
  const hidden = compact && fold.folded && !still && (high.content < 0 || high.content - high.view >= 1);
  const held = useRef<List | null>(null), tells = useRef<Tells>({}), show = useRef<() => void>(null), over = hidden ? 0 : high.head, latest = useRef({ high, over });
  latest.current = { high, over };
  useEffect(() => { glide(move, hidden ? 1 : 0, motion.shift); }, [hidden]);
  useEffect(() => { setAway(false); setPart(""); }, [list]);
  useEffect(() => () => clearTimeout(now.timer), []);
  // What is not seen for now has no width, and will be as high as before.
  const measured = (what: "head" | "foot" | "lines" | "view") => ({ nativeEvent: { layout: { width, height } } }: LayoutChangeEvent) => setHigh(high => width < 1 || Math.abs(high[what] - height) < 1 ? high : { ...high, [what]: height });
  const go = (offset: number, animated: boolean) => held.current?.scrollToOffset ? held.current.scrollToOffset({ offset, animated }) : held.current?.scrollTo?.({ y: offset, animated });
  const toTop = () => { setAway(false); go(0, true); };
  useImperativeHandle(up, () => toTop);
  /** The row that was held, the one the finger is at, and where that is on the page, which begins at `top`. */
  const pulled = useRef<{ from: number; to: number; x: number; y: number; top: number } | null>(null), box = useRef<View>(null), down = useRef(false), [pulling, setPulling] = useState(false);
  const reach = () => {
    const at = pulled.current, to = at && at.y >= 0 ? tells.current.row?.(now.y + at.y - latest.current.high.head, at.x) ?? -1 : -1;
    if (!at || to < 0 || to === at.to) return;
    at.to = to;
    tells.current.pick?.(Math.min(at.from, to), Math.max(at.from, to));
  };
  useEffect(() => {
    if (!pulling) return;
    const timer = setInterval(() => {
      const { y = -1 } = pulled.current ?? {}, { head, foot, lines, view, content } = latest.current.high, above = head + NEAR - y, below = y - (view - foot - lines - NEAR), way = y < 0 ? 0 : above > 0 ? -above : below > 0 ? below : 0;
      if (way) go(Math.max(0, Math.min(content - view, now.y + way / 3)), false);
      reach();
    }, 32);
    return () => clearInterval(timer);
  }, [pulling]);
  const touch = {
    onTouchStart: () => { down.current = true; },
    // A browser tells the place of each finger alone.
    onTouchMove: ({ nativeEvent }: GestureResponderEvent) => { const { pageX, pageY } = nativeEvent.touches?.[0] ?? nativeEvent; if (pulled.current) { Object.assign(pulled.current, { x: pageX, y: pageY - pulled.current.top }); reach(); } },
    onTouchEnd: () => { down.current = false; pulled.current = null; setPulling(false); },
  };
  /** The row that is held may get so far away that it is no longer drawn. What its finger does would not come up here from it any more, not even that it is gone. */
  const taken = { onMoveShouldSetResponderCapture: () => !!pulled.current, onResponderTerminationRequest: () => false, onResponderMove: touch.onTouchMove, onResponderRelease: touch.onTouchEnd, onResponderTerminate: touch.onTouchEnd };
  const { onScroll, unfold } = fold;
  const page = useMemo<Page>(() => ({ top: high.head, bottom: high.foot + high.lines, list: held, tells, pulling,
    hold: from => box.current?.measure?.((_x, _y, _width, _height, _pageX, top) => { if (!down.current) return; pulled.current = { from, to: from, x: 0, y: -1, top }; setPulling(true); }),
    onScroll(event) {
      const at = event.nativeEvent.contentOffset.y, was = now.y, { high, over } = latest.current;
      onScroll(event);
      now.y = at;
      y.setValue(at);
      setPart(at > 0 && tells.current.part?.(at + over - high.head) || "");
      if (at !== 0 && !pulled.current && high.content > high.view * LONG) show.current?.();
      // A list that has come to rest says again where it is.
      if (at === was) return;
      // Far down, whoever turns round may want to go all the way.
      if (at > was || at < high.view) return setAway(false);
      setAway(true);
      clearTimeout(now.timer);
      now.timer = setTimeout(() => setAway(false), scrolling.stay);
    },
    sized(content) { setHigh(high => high.content === content ? high : { ...high, content }); if (content && content <= latest.current.high.view) unfold(); },
  }), [high.head, high.foot, high.lines, pulling, onScroll, unfold]);
  if (!compact) return <>{head}{children}{lines}{foot}</>;
  const { head: top, foot: bottom, view, content } = high, goes = (from: number, to: number) => ({ transform: [{ translateY: move.interpolate({ inputRange: [0, 1], outputRange: [from, to] }) }] }), fades = { opacity: move.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) };
  const bar = hidden ? "none" : "box-none";
  return <Around.Provider value={page}><View ref={box} {...touch} {...taken} onTouchCancel={touch.onTouchEnd} collapsable={false} style={{ flex: 1, minHeight: 0, overflow: "hidden" }} onLayout={measured("view")}>
    {children}
    <Edge color={ground} />
    <Edge color={ground} up />
    {!!part && <Animated.View pointerEvents="none" style={{ position: "absolute", top: 6, left: 48, right: 48, alignItems: "center", ...goes(top, 0) }}>
      <Text numberOfLines={1} ellipsizeMode="middle" style={{ ...lifted, paddingHorizontal: 14, paddingVertical: 5, borderRadius: corner.pill, overflow: "hidden", backgroundColor: raised(colors), color: colors.foreground, fontSize: type(theme).small, fontWeight: "600" }}>{part}</Text>
    </Animated.View>}
    {!!tells.current.mark && content > view * LONG && <Grip theme={theme} quiet y={y} maxY={content - view} top={top} height={view - top - bottom} label={mark} showRef={show} onStart={() => now.y}
      onMove={at => { const to = Math.max(0, Math.min(content - view, at)); go(to, false); setMark(tells.current.mark?.(to) ?? ""); }} onStep={delta => go(Math.max(0, now.y + delta * view), true)} />}
    <Animated.View pointerEvents={bar} accessibilityElementsHidden={hidden} style={{ position: "absolute", top: 0, left: 0, right: 0, ...fades, ...goes(0, -top) }}>
      <Edge color={ground} solid={Math.max(0, top - 8)} />
      <View pointerEvents="box-none" onLayout={measured("head")}>{head}</View>
    </Animated.View>
    <View pointerEvents="box-none" style={{ position: "absolute", bottom: bottom + high.lines + 10, left: 0, right: 0, alignItems: "center" }}><Show on={away && !hidden}>
      <Pressable accessibilityRole="button" accessibilityLabel={t("Back to top")} onPress={toTop} style={{ ...lifted, width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center", borderRadius: corner.pill, backgroundColor: raised(colors) }}>
        <Icon name="ArrowUpToLine" size={20} color={colors.foreground} />
      </Pressable>
    </Show></View>
    <Animated.View pointerEvents="box-none" style={{ position: "absolute", bottom: 0, left: 0, right: 0, ...goes(0, bottom) }}>
      <View pointerEvents="box-none" onLayout={measured("lines")}>{lines}</View>
      <Animated.View pointerEvents={bar} accessibilityElementsHidden={hidden} style={fades} onLayout={measured("foot")}>
        {!!foot && <Edge color={ground} solid={bottom / 2} up />}
        {foot}
      </Animated.View>
    </Animated.View>
  </View></Around.Provider>;
}

/** `onScroll` says true while the list is on its way to where it was left: the bars stay as they are. */
type Own = { ref?(list: unknown): void; onScroll?(event: Scrolled): unknown; onContentSizeChange?(width: number, height: number): void };
/** What a list or a scrolling view in a `Floating` page takes: the room for its bars, and `list` with all that it was to have by `own`. Elsewhere there is no room, and it has its own alone. */
export function useFloat<T extends Own>(own: T = {} as T, tells: Tells = {}) {
  const page = useContext(Around);
  if (!page) return { top: 0, bottom: 0, hold: undefined, list: own };
  page.tells.current = tells;
  return { top: page.top, bottom: page.bottom, hold: page.hold, list: { scrollEventThrottle: 32, ...own, ...page.pulling && { scrollEnabled: false }, progressViewOffset: page.top, keyboardDismissMode: "on-drag" as const, keyboardShouldPersistTaps: "handled" as const,
    ref: (list: unknown) => { own.ref?.(list); page.list.current = list as List | null; },
    onScroll: (event: Scrolled) => { if (own.onScroll?.(event) !== true) page.onScroll(event); },
    onContentSizeChange: (width: number, height: number) => { own.onContentSizeChange?.(width, height); page.sized(height); } } };
}
/** The same for a list that is drawn where the page is. */
export const Float = <T extends Own>({ own, tells, children }: { own?: T; tells?: Tells; children(float: ReturnType<typeof useFloat<T>>): ReactNode }) => children(useFloat(own, tells));
/** What stands there instead of a list, between the bars. */
export function Between({ children }: { children: ReactNode }) {
  const { top, bottom } = useFloat(), page = useContext(Around);
  return <View onLayout={() => page?.sized(0)} style={{ flex: 1, paddingTop: top, paddingBottom: bottom }}>{children}</View>;
}
