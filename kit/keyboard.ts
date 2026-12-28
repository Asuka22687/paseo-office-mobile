import { useEffect, useRef, useState } from "react";
import { Dimensions, Keyboard, type KeyboardMetrics, type View } from "react-native";

/**
 * How much of a view the phone's keyboard still covers, as Paseo may have made room already. Put `box` and `measure` on the view as
 * `ref` and `onLayout`, and leave `covered` free at its end. `top` is where the keyboard begins, null without one.
 */
export function useKeyboard(active = true, closed?: () => void) {
  const box = useRef<View>(null), top = useRef<number | null>(null), latest = useRef(closed), [covered, setCovered] = useState(0), [open, setOpen] = useState(false);
  latest.current = closed;
  const measure = () => {
    const edge = top.current;
    if (edge === null) return setCovered(0);
    box.current?.measureInWindow((_x, y, _width, height) => { if (top.current === edge) setCovered(Math.max(0, Math.round(y + height - edge))); });
  };
  const moved = (edge: number | null) => { top.current = edge; setOpen(edge !== null); measure(); };
  useEffect(() => {
    if (!active) return;
    // Some phones give the bottom of the window here instead of the top of the keyboard.
    const up = ({ screenY, height }: KeyboardMetrics) => moved(screenY > Dimensions.get("screen").height - height * .6 ? screenY - height : screenY);
    // One that came up for something else is not told of again.
    const now = Keyboard.metrics?.();
    if (now) up(now);
    const shown = Keyboard.addListener("keyboardDidShow", ({ endCoordinates }) => up(endCoordinates));
    const gone = Keyboard.addListener("keyboardDidHide", () => { moved(null); latest.current?.(); });
    return () => { shown.remove(); gone.remove(); moved(null); };
  }, [active]);
  return { box, measure, top, covered, open };
}
