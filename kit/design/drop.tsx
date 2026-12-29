import type { PluginTheme } from "../../host/contract";
import { ScrollView } from "../../host/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Animated, type LayoutChangeEvent, StatusBar, View } from "react-native";
import { useAndroidBack } from "../back";
import { useEscape } from "../escape";
import { isDesk } from "../os";
import { FILL, Layer } from "./layer";
import { type Box, contextMenuProps } from "./menu-state";
import { glide } from "./motion";
import { Pressable } from "./press";
import { blockOf, corner, cover, drawer, motion, raised, veil } from "./tokens";
import { closeOnLeave, webStyle } from "../web";
import { t } from "../../core/shared/words";

/** A browser takes no `elevation`. */
const SHADOW = webStyle({ boxShadow: "0px 6px 18px rgba(0, 0, 0, 0.2)" });
/** How near it comes to the edges of the panel, and how wide it is, beside a pointer. */
const EDGE = 8, WIDE = 240;
type Room = { width: number; height: number };

/** It grows out of the corner of what was pressed, and goes back into it. */
function useOpen(close: () => void) {
  const [height, setHeight] = useState(0), [open] = useState(() => new Animated.Value(0)), ready = height > 0;
  useEffect(() => { if (ready) glide(open, 1, motion.open); }, [ready]);
  return { height, shut: () => glide(open, 0, motion.close, close), onLayout: (event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height),
    grows: { position: "absolute", overflow: "hidden", borderWidth: 1, opacity: open, transform: [{ scale: open.interpolate({ inputRange: [0, 1], outputRange: [motion.from, 1] }) }], ...SHADOW } as const };
}

interface DropProps { theme: PluginTheme; /** What it is the menu of, for who hears it. */ name: string; /** The button that was pressed for it, or the point under the pointer. */ at: Box; close(): void; children: ReactNode }
/** What a menu is in. On a phone it lies over its button, beside a pointer it hangs below. One longer than there is room for scrolls. */
export const Drop = ({ compact, keyed = false, ...props }: DropProps & { compact: boolean; /** A key opened it. */ keyed?: boolean }) => compact ? <Over {...props} />
  // Where there is no page to hear a press outside of the panel, it lies over the whole window.
  : isDesk ? <Layer name={t("Close menu")} close={props.close}><Below {...props} keyed={keyed} /></Layer> : <Below {...props} keyed={keyed} />;

/** As One UI has it: over all of the pill that the button is in, at the same side, with nothing dimmed behind it. What stands in it must not ask for more than its words take: no `flex: 1`. */
function Over({ theme, name, at, close, children }: DropProps) {
  const c = theme.colors, [room, setRoom] = useState<Room>({ width: 0, height: 0 }), { height, shut, onLayout, grows } = useOpen(close), safe = StatusBar?.currentHeight ?? 0;
  const right = at.left + at.width / 2 > room.width / 2, top = Math.max(safe, Math.min(at.top - cover.y, room.height - drawer.below - height));
  return <Layer name={t("Close menu")} close={shut}>
    <View pointerEvents="box-none" style={FILL} onLayout={({ nativeEvent: { layout: { width, height } } }) => setRoom({ width, height })}>
      {room.width > 0 && <Animated.View onLayout={onLayout} accessibilityViewIsModal accessibilityLabel={name} style={{ ...grows, ...right ? { right: Math.max(0, room.width - at.left - at.width - cover.x) } : { left: Math.max(0, at.left - cover.x) }, top, minWidth: cover.least, maxWidth: Math.min(cover.most, room.width - EDGE * 2),
        maxHeight: room.height - safe - drawer.below, transformOrigin: [right ? "100%" : 0, 0, 0], borderRadius: corner.popup, backgroundColor: raised(c), borderColor: veil(c.foreground, 0.06), elevation: 12 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingVertical: 8 }}>{children}</ScrollView>
      </Animated.View>}
    </View>
  </Layer>;
}

/** Within the panel around it, where it has to be the last thing. Pressing anywhere else closes it. */
function Below({ theme, name, at, keyed, close, children }: DropProps & { keyed: boolean }) {
  const c = theme.colors, overlay = useRef<View>(null), [frame, setFrame] = useState<Box | null>(null), { height, shut, onLayout, grows } = useOpen(close);
  useEffect(() => closeOnLeave(overlay.current, shut, keyed), []);
  useEscape(true, shut);
  useAndroidBack(true, shut);
  const room = frame ?? { left: 0, top: 0, width: 0, height: 0 }, top = at.top - room.top, bottom = top + at.height, under = bottom + height + 4 <= room.height - EDGE || top <= room.height - bottom;
  // A tablet's panel asks for the way back again whenever it is touched, and would have it before this.
  return <View ref={overlay} style={FILL} onTouchStart={event => event.stopPropagation()} onLayout={() => setFrame((overlay.current as unknown as { getBoundingClientRect(): Box }).getBoundingClientRect())}>
    <Pressable still accessibilityLabel={t("Close menu")} style={FILL} onPress={shut} {...contextMenuProps(event => { event.preventDefault(); shut(); })} />
    {!!frame && <Animated.View onLayout={onLayout} accessibilityLabel={name} style={{ ...grows, left: Math.max(EDGE, Math.min(at.left - room.left, room.width - EDGE - WIDE)), top: Math.max(EDGE, Math.min(under ? bottom + 4 : top - 4 - height, room.height - EDGE - height)), width: WIDE, padding: 4,
      maxHeight: room.height - EDGE * 2, transformOrigin: [0, under ? 0 : "100%", 0], borderRadius: blockOf(false).outer, backgroundColor: c.surface1, borderColor: c.border }}>
      <ScrollView keyboardShouldPersistTaps="handled">{children}</ScrollView>
    </Animated.View>}
  </View>;
}
