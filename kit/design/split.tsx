import type { PluginTheme } from "../../host/contract";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type GestureResponderEvent, View } from "react-native";
import { isDesk } from "../os";
import { ink } from "./tokens";
import { followPointer, keepAppStorage, readAppStorage, webStyle } from "../web";
import { t } from "../../core/shared/words";

/** What the left column of a computer and the page beside it need at least, and how near a pointer has to come to what is between them. */
const LEAST = 220, BESIDE = 320, NEAR = 8, TWICE_MS = 350;

/** A list of a computer and what is open beside it. What is between them can be pulled, and pressed twice it is where it was at `first`. The PC the user sits at remembers it under `id`. */
export function Split({ theme, id, first, left, right }: { theme: PluginTheme; id: string; first: number; left: ReactNode; right: ReactNode }) {
  const key = "paseo-office:width:" + id, [wanted, setWanted] = useState(() => Number(readAppStorage(key)) || 0), [room, setRoom] = useState(0), [lit, setLit] = useState(false), [held, setHeld] = useState(false);
  const width = Math.round(Math.max(LEAST, Math.min(wanted || first, room ? room - BESIDE : Infinity))), now = useRef({ width, pressed: 0, stop: () => {}, move: (_x: number) => {}, end: () => {} });
  now.current.width = width;
  useEffect(() => () => now.current.stop(), []);
  const set = (width: number) => { setWanted(width); keepAppStorage(key, width ? String(width) : null); };
  const press = (event: { nativeEvent: { pageX: number }; preventDefault(): void }) => {
    event.preventDefault();
    const at = now.current, from = event.nativeEvent.pageX - width, twice = Date.now() - at.pressed < TWICE_MS;
    at.pressed = Date.now();
    if (twice) return set(0);
    setHeld(true);
    at.move = x => setWanted(Math.max(LEAST, x - from));
    at.end = () => { at.stop(); setHeld(false); if (now.current.width !== width) set(now.current.width); };
    at.stop = followPointer((_y, x) => at.move(x), at.end);
  };
  // Without a browser it is the view around both that hears of a pointer which has left what it pressed.
  const hears = isDesk && held && { onPointerMove: ({ nativeEvent }: { nativeEvent: { pageX: number } }) => now.current.move(nativeEvent.pageX), onPointerUp: () => now.current.end() } as object;
  return <View {...hears} style={{ flex: 1, flexDirection: "row" }} onLayout={({ nativeEvent: { layout } }) => { if (layout.width) setRoom(layout.width); }}>
    <View style={{ width }}>{left}</View>
    <View style={{ flex: 1, minWidth: 0 }}>{right}</View>
    {/* A web page beside it would take the pointer. */}
    {held && <View style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, ...webStyle({ cursor: "col-resize" }) }} />}
    <View {...{ onPointerDown: press, onPointerEnter: () => setLit(true), onPointerLeave: () => setLit(false) } as { onTouchStart?(event: GestureResponderEvent): void }} accessibilityLabel={t("Resize width")}
      style={{ position: "absolute", top: 0, bottom: 0, left: width - NEAR / 2, width: NEAR, alignItems: "center", ...webStyle({ cursor: "col-resize", touchAction: "none" }) }}>
      {(lit || held) && <View style={{ flex: 1, width: 2, backgroundColor: ink(theme.colors) }} />}
    </View>
  </View>;
}
