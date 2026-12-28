import { useEffect, useRef } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";

const offsets = new Map<string, number>();
type List = { scrollToOffset(to: { offset: number; animated: boolean }): void; scrollToIndex(to: { index: number; animated: boolean; viewPosition: number }): void };

/** For a list whose rows are all `height` high, below `top` of padding. */
export const evenRows = (height: number, top = 0) => (_: unknown, index: number) => ({ length: height, offset: top + height * index, index });

/** Opens at the top again, as for a list that has to be loaded page by page anew. */
export const forgetScroll = (key: string) => { offsets.delete(key); };

/**
 * A list with `evenRows` that opens where the user left it, or at the row `reveal`, and says `onReveal` once it is there: it is
 * not to go there again when it is made anew. Each `key` needs a list of its own: one that is kept does not say anything when
 * the next folder is as long as the last. `share` is how much of its height one item takes: that changes with the width where
 * several stand beside each other, and the list stays at the same item.
 */
export function useKeptScroll(key: string, reveal = -1, onReveal?: () => void, share = 1) {
  const list = useRef<List | null>(null), height = useRef(0), wanted = useRef(0), reached = useRef(0), shown = useRef("");
  if (shown.current !== key + share) {
    shown.current = key + share;
    wanted.current = (offsets.get(key) ?? 0) * share;
    reached.current = 0;
  }
  // Once: the row moves when a file is added above it, and the user may have gone elsewhere since.
  const found = reveal >= 0;
  useEffect(() => {
    if (!found) return;
    wanted.current = 0;
    // The row may be gone by now, which a list answers with an error that would end the app.
    const timer = setTimeout(() => {
      try { list.current?.scrollToIndex({ index: reveal, animated: false, viewPosition: 0.3 }); } catch { /* It stays where it is. */ }
      onReveal?.();
    }, 60);
    return () => clearTimeout(timer);
  }, [key, found]);
  return {
    ref: (value: unknown) => { list.current = value as List | null; },
    scrollEventThrottle: 100,
    onLayout: (event: LayoutChangeEvent) => { height.current = event.nativeEvent.layout.height; },
    onScroll: ({ nativeEvent: { contentOffset: { y } } }: NativeSyntheticEvent<NativeScrollEvent>) => {
      // On its way it only goes down. It never gets there when the list has become shorter, and with a mouse no drag tells that the user goes on.
      if (wanted.current && y > reached.current - 1) { reached.current = y; return true; }
      wanted.current = 0;
      offsets.delete(key);
      offsets.set(key, y / share);
      if (offsets.size > 100) offsets.delete(offsets.keys().next().value!);
    },
    onScrollBeginDrag: () => { wanted.current = 0; },
    onContentSizeChange: (_: number, content: number) => {
      if (!wanted.current) return;
      list.current?.scrollToOffset({ offset: wanted.current, animated: false });
      if (height.current && content - height.current >= wanted.current) wanted.current = 0;
    },
  };
}
