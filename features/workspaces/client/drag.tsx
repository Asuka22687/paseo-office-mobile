import { type ReactNode, useEffect, useRef, useState } from "react";
import { type GestureResponderEvent, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, Platform, type ScrollView, View } from "react-native";
import { followPointer, isWeb } from "../../../kit/web";
import { landing, seenFrom } from "./model";

/** So far a finger that only holds still may stray. */
const STILL = 6;
/** This near the end of what is seen the list moves along. */
const EDGE = 56;

interface Item { readonly y: number; height: number; move(shift: number): void }
interface Held {
  list: string; id: string; keys: string[]; from: number; to: number; still?(): void;
  /** Where the finger was first and is now, and how far the list was scrolled and where in it this stood at first. */
  start: number | null; at: number; scrolled: number; top: number;
  moved: boolean; /** How far the finger has gone on past the first or last place. */ over: number; height: number;
}
const nameOf = (list: string, id: string) => list + "\n" + id;
/** The list of the blocks themselves, beside those of what is in each. */
export const PROJECTS = "";

/**
 * Lets things in a scrolled list be held and pulled to another place among their own. The touch stays with what was pressed: all of it is
 * heard by the view around the list (`box`), and only the things that move are drawn meanwhile. `drop` gets the new order.
 */
export function useDrag(drop: (list: string, keys: string[], from: number, to: number) => void) {
  const [lifted, setLifted] = useState<{ list: string; id: string } | null>(null), latest = useRef(drop);
  latest.current = drop;
  const [drag] = useState(() => {
    const items = new Map<string, Item>(), view = { y: 0, top: 0, height: 0 }, box = { current: null as View | null }, scroller = { current: null as ScrollView | null };
    let held: Held | null = null, timer: ReturnType<typeof setInterval> | undefined, release = () => {}, opened: string | null = null;
    const measure = (then = () => {}) => box.current?.measure?.((_x, _y, _width, height, _pageX, pageY) => { Object.assign(view, { top: pageY, height }); then(); });

    /** Where in the scrolled list one stands, but for being pulled. A list within it has the name of its block. */
    const topOf = (list: string, id: string): number => (items.get(nameOf(list, id))?.y ?? 0) + (list === PROJECTS ? 0 : topOf(PROJECTS, list));

    function place() {
      if (!held || held.start === null) return;
      const { list, id, keys, from, start, at, scrolled, top } = held;
      // A browser does not tell when something only changes its place. They stand one below the other, so their heights say it all.
      let y = 0;
      const places = keys.flatMap(id => { const item = items.get(nameOf(list, id)); return item ? [{ item, height: item.height, y: (y += item.height) - item.height }] : []; });
      if (places.length < keys.length || !held.moved && Math.abs(at - start) < STILL) return;
      const own = places[from], wanted = at - start + view.y - scrolled + top - topOf(list, id), shift = Math.max(-own.y, Math.min(y - own.y - own.height, wanted)), to = landing(places, from, shift);
      Object.assign(held, { moved: true, to, over: wanted - shift, height: own.height });
      places.forEach(({ item }, i) => item.move(i === from ? shift : i > from && i <= to ? -own.height : i < from && i >= to ? own.height : 0));
    }
    function scrollAlong() {
      if (!held?.moved || !view.height) return;
      const { at, over, height } = held, bottom = view.top + view.height, above = view.top + EDGE - at, below = at - (bottom - EDGE);
      // At its first or last place it goes on only until all of what is held is seen.
      const way = above > 0 && at - over - EDGE < view.top ? -1 : below > 0 && at - over + height > bottom ? 1 : 0;
      if (way) scroller.current?.scrollTo({ y: Math.max(0, view.y + way * Math.min(14, 2 + Math.max(above, below) / 4)), animated: false });
    }
    function move(pageY: number) {
      if (!held) return;
      held.at = pageY;
      held.start ??= pageY;
      place();
    }
    function finish(done: boolean) {
      if (!held) return;
      const { list, keys, from, to, moved, still } = held;
      held = null;
      clearInterval(timer);
      release();
      keys.forEach(id => items.get(nameOf(list, id))?.move(0));
      setLifted(null);
      if (!done) return;
      if (!moved) return still?.();
      if (to === from) return;
      const order = keys.filter((_, i) => i !== from);
      order.splice(to, 0, keys[from]);
      latest.current(list, order, from, to);
    }
    return {
      finish, place,
      /** Held long enough. `still` is what that means when it is let go where it was. */
      lift(list: string, keys: string[], id: string, still?: () => void) {
        finish(false);
        const from = keys.indexOf(id);
        if (from < 0) return;
        held = { list, id, keys, from, to: from, still, start: null, at: 0, scrolled: view.y, top: topOf(list, id), moved: false, over: 0, height: 0 };
        setLifted({ list, id });
        measure();
        timer = setInterval(scrollAlong, 16);
        release = followPointer(move, finish);
      },
      /** An item is there. What this returns takes it away, and lets go of it where it was held. */
      add(list: string, id: string, item: Item) {
        const name = nameOf(list, id);
        items.set(name, item);
        return () => {
          if (items.get(name) === item) items.delete(name);
          if (held?.list !== list) return;
          if (held.id === id) return finish(false);
          // The others go on without it. It has no place in the new order either.
          held.keys = held.keys.filter(key => key !== id);
          held.from = held.to = held.keys.indexOf(held.id);
          place();
        };
      },
      /** One that is about to open or close. As soon as it has, all of it is brought into view. */
      reveal(list: string, id: string) { opened = nameOf(list, id); },
      /** An item got its place, or another height. */
      laid(list: string, id: string) {
        place();
        const item = items.get(nameOf(list, id));
        if (!item || opened !== nameOf(list, id)) return;
        opened = null;
        measure(() => { const y = seenFrom(item, view); if (view.height && y !== view.y) scroller.current?.scrollTo({ y, animated: true }); });
      },
      /** For the view around the list. A browser tells of its pointer by itself. */
      box: { ref: box, ...!isWeb && {
        onTouchMove: ({ nativeEvent }: GestureResponderEvent) => move(nativeEvent.pageY), onTouchEnd: () => finish(true), onTouchCancel: () => finish(false),
      } },
      scroll: { ref: scroller, scrollEventThrottle: 16, onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => { view.y = nativeEvent.contentOffset.y; place(); } },
    };
  });
  useEffect(() => () => drag.finish(false), [drag]);
  // What came or went above it, as one that waits for the user, does not take it from under the finger. A browser tells nobody of that.
  useEffect(() => { if (isWeb && lifted) drag.place(); });
  return { ...drag, lifted };
}
export type Drag = ReturnType<typeof useDrag>;

// On Android another zIndex takes the view out and puts it in again, under the finger. Its elevation says the same without that.
const raised = (level: number) => Platform.OS === "android" ? { elevation: level } : { zIndex: level };

/** One of the things that can be pulled. All of one `list` stand in the same view, one below the other, `apart` from the next. While it is held it is `paint`ed, or what it passes would be seen between its rows. */
export function Movable({ add, laid, lifted, list, id, paint, corner, apart = 0, children }: Pick<Drag, "add" | "laid" | "lifted"> & { list: string; id: string; paint: string; corner: number; apart?: number; children: ReactNode }) {
  const [shift, move] = useState(0), node = useRef<View>(null), laidAt = useRef(0), [item] = useState<Item>(() => ({ height: 0, move,
    get y() { return isWeb ? (node.current as unknown as { offsetTop: number } | null)?.offsetTop ?? 0 : laidAt.current; } }));
  useEffect(() => add(list, id, item), [add, list, id, item]);
  const own = lifted?.list === list && lifted.id === id;
  return <View ref={node} collapsable={false} onLayout={({ nativeEvent: { layout } }: LayoutChangeEvent) => { laidAt.current = layout.y; item.height = layout.height; laid(list, id); }}
    style={[{ paddingBottom: apart }, shift !== 0 && { transform: [{ translateY: shift }] }, own ? raised(4) : lifted?.list === id && raised(2)]}>
    <View collapsable={false} style={own && { backgroundColor: paint, borderRadius: corner, elevation: 6, shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } }}>{children}</View>
  </View>;
}
