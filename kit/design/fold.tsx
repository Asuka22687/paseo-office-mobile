import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Animated, type NativeScrollEvent, type NativeSyntheticEvent, View } from "react-native";
import { glide, isSpoken } from "./motion";
import { HEAD, motion, scrolling } from "./tokens";

const { down: DOWN, up: UP } = scrolling;
/** How the lists were left that were folded. */
const left = new Set<string>();

/**
 * Whether what stands above a phone's list is out of the way: it goes when the list goes down, and is back as soon as the
 * list goes up a little, as Android's app bars do. Another `list` begins with it, unless it was left without. `go` is told how far down it is.
 */
export function useFold(list: string) {
  const [folded, setFolded] = useState(() => left.has(list)), seen = useRef<{ at: number; turn: number; down: boolean } | null>(null);
  useEffect(() => { seen.current = null; setFolded(left.has(list)); }, [list]);
  useEffect(() => { if (folded) left.add(list); else left.delete(list); }, [folded]);
  const go = useCallback((y: number) => {
    // The first is often the list going to where it was left.
    const last = seen.current ?? { at: y, turn: y, down: true }, down = y === last.at ? last.down : y > last.at, turn = down === last.down ? last.turn : last.at;
    seen.current = { at: y, turn, down };
    if (y <= DOWN) setFolded(false);
    else if (down ? y - turn > DOWN : turn - y > UP) setFolded(down);
  }, []);
  return { folded: folded && !isSpoken(), unfold: useCallback(() => setFolded(false), []), go, onScroll: useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => go(event.nativeEvent.contentOffset.y), [go]) };
}

/** The head of a `file` that is open over a phone's page: `bar` is for `Fold`, and the viewer calls `onDown` when it moves. One that never does keeps its head. */
export function useHead(file: string) {
  const { folded, go } = useFold("file|" + file), [on, setOn] = useState(false);
  return { bar: { on, folded, height: HEAD }, onDown: useCallback((y: number) => { setOn(true); go(y); }, [go]) };
}

const Under = createContext<{ room: number; style?: object }>({ room: 0 });
/** For a page in `Fold`, whose lower edge is below the screen while the line is there: how much `room` its content needs at the end, and the `style` of what is to stand at that edge. */
export const useUnder = () => useContext(Under);

/**
 * `head`, which is `height` high, over a table or a document. Both are pushed up together, so that nothing is laid out anew while a finger
 * is on it. Until something in it goes down (`on`), nothing of it is below the screen.
 */
export function Fold({ on, folded, height, head, children }: { on: boolean; folded: boolean; height: number; head: ReactNode; children: ReactNode }) {
  const [y] = useState(() => new Animated.Value(0)), room = on ? height : 0;
  useEffect(() => { glide(y, folded && on ? -height : 0, motion.shift); }, [folded && on, height]);
  return <View style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
    <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: -room, transform: [{ translateY: y }] }}>
      <View style={{ height, justifyContent: "center" }}>{head}</View>
      <Under.Provider value={{ room, style: on ? { transform: [{ translateY: y.interpolate({ inputRange: [-height, 0], outputRange: [0, -height] }) }] } : undefined }}>{children}</Under.Provider>
    </Animated.View>
  </View>;
}
