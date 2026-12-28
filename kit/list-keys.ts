import { useEffect, useRef, useState } from "react";
import { useEscape } from "./escape";
import { useStable } from "./use-stable";
import { bindListKeys, focusDom, holdsFocus, holdsKeys, showRow } from "./web";

/** How long the keys rest before the row they came to opens by itself. */
const REST_MS = 200;

/**
 * Moves through a list with the keys of a computer. `ref` goes on the View around the list and `cursorRow(index === at)` on its rows.
 * A phone has none of this.
 */
export function useListKeys({ count, at: chosen, across, covered, move, open, follow, onKey }: {
  count: number;
  /** The row that is open or chosen, -1 for none. */
  at: number;
  /** A row that is open hides the list. Once it is closed the keys go on from it. */
  covered?: boolean;
  /** How many stand beside each other. Asked at each key, as the list may have become wider since it was drawn. */
  across?(): number;
  /** Goes to a row. Without it the list marks where the keys are, until the row is opened. */
  move?(index: number, shift: boolean): void;
  open(index: number): void;
  /** Whether a row opens by itself once the keys rest at it. Not at each step, as each may ask the PC for something. */
  follow?(index: number): boolean;
  /** What another key does. False leaves it to the page. */
  onKey?(key: string, at: number): boolean;
}) {
  const [ahead, setAhead] = useState<number | null>(null), at = ahead === null ? chosen : Math.min(ahead, count - 1);
  // Keys that are held down come faster than the page is drawn.
  const here = useRef(at), moved = useRef(false), box = useRef<unknown>(null), unbind = useRef<() => void>(undefined);
  here.current = at;
  const choose = useStable((index: number) => { setAhead(null); open(index); }), follows = useStable((index: number) => !!follow?.(index));
  const press = useStable(({ key, ctrl, alt, shift, own, other }: Parameters<Parameters<typeof bindListKeys>[1]>[0]) => {
    if (alt) return false;
    const row = across?.() ?? 1, from = here.current;
    const steps: Record<string, number> = { ArrowDown: row, ArrowUp: -row, Home: -Infinity, End: Infinity, ...row > 1 && { ArrowRight: 1, ArrowLeft: -1 } };
    if (count && !ctrl && steps[key]) {
      const next = key === "End" ? count - 1 : key === "Home" || from < 0 ? 0 : from + steps[key];
      focusDom(box.current);
      // Below the last row and above the first one there is nothing to go to, but the wheel may have taken the list away from them.
      if (next < 0 || next >= count || next === from) { showRow(box.current, from / count); return true; }
      moved.current = true;
      here.current = next;
      // Back at the row that is open, none is ahead of it.
      if (move) move(next, shift); else setAhead(next === chosen ? null : next);
      return true;
    }
    // A row that has the focus itself is pressed by the page.
    if (key === "Enter" && !ctrl && own && from >= 0) { choose(from); return true; }
    // It presses a button that has the focus, such as the head of a column.
    if (key === " " && other) return false;
    // With Caps Lock on it is a capital letter.
    return onKey?.(ctrl ? "Ctrl+" + (key.length === 1 ? key.toLowerCase() : key) : key, from) ?? false;
  });
  useEscape(!!onKey, () => holdsKeys(box.current) && !!onKey?.("Escape", here.current));
  const [ref] = useState(() => (view: unknown) => {
    unbind.current?.();
    box.current = view;
    unbind.current = view ? bindListKeys(view, press) : undefined;
  });
  const last = useRef(-1);
  useEffect(() => {
    const back = !covered && chosen < 0 && last.current >= 0;
    setAhead(back ? last.current : null);
    if (back) focusDom(box.current);
    last.current = covered ? chosen : -1;
  }, [chosen, covered]);
  useEffect(() => {
    if (ahead === null || at < 0 || !follows(at)) return;
    // The list may have become shorter meanwhile, or its rows are picked now.
    const timer = setTimeout(() => { if (here.current >= 0 && follows(here.current)) choose(here.current); }, REST_MS);
    return () => clearTimeout(timer);
  }, [ahead]);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    return showRow(box.current, at / count);
  }, [at]);
  return { ref, at, focus: () => focusDom(box.current), focused: () => holdsFocus(box.current) };
}
