import type { PluginTheme } from "../../host/contract";
import { ScrollView } from "../../host/ui";
import { type ReactNode, useEffect, useState } from "react";
import { Animated, PanResponder, StatusBar, Text, useWindowDimensions } from "react-native";
import { FILL, Layer } from "./layer";
import { glide } from "./motion";
import { blockOf, corner, drawer, motion, shade, type } from "./tokens";
import { t } from "../../core/shared/words";

/**
 * The places of a page that has many of them, or places within places, as the folders of a mailbox: they come in from the left over the page, as in
 * One UI and Outlook, from the ☰ at its top. `children` is given what closes it, for when one was chosen. `foot` stands below
 * what scrolls. A few places are a menu or the bar at the lower edge instead.
 */
export function Drawer({ theme, title, foot, close, children }: { theme: PluginTheme; title: string; foot?(shut: () => void): ReactNode; close(): void; children(shut: () => void): ReactNode }) {
  const c = theme.colors, { edge } = blockOf(true), wide = Math.min(useWindowDimensions().width - drawer.beside, drawer.most), [open] = useState(() => new Animated.Value(0));
  const shut = () => glide(open, 0, motion.leave, close);
  useEffect(() => { glide(open, 1, motion.enter); }, []);
  // It can be pushed back to where it came from.
  const [hands] = useState(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dx, dy }) => dx < -12 && -dx > Math.abs(dy) * 2,
    onPanResponderMove: (_, { dx }) => open.setValue(Math.max(0, Math.min(1, 1 + dx / wide))),
    onPanResponderRelease: (_, { dx, vx }) => dx < -wide / 3 || vx < -0.5 ? shut() : glide(open, 1, motion.shift),
    onPanResponderTerminate: () => glide(open, 1, motion.shift),
  }));
  return <Layer name={t("Close window")} close={shut} ground={<Animated.View style={{ ...FILL, backgroundColor: shade(c), opacity: open }} />}>
    <Animated.View {...hands.panHandlers} accessibilityViewIsModal style={{ width: wide, height: "100%", paddingTop: StatusBar?.currentHeight ?? 0, paddingBottom: drawer.below, backgroundColor: c.surface0, borderTopRightRadius: corner.popup, borderBottomRightRadius: corner.popup,
      transform: [{ translateX: open.interpolate({ inputRange: [0, 1], outputRange: [-wide, 0] }) }] }}>
      <Text accessibilityRole="header" numberOfLines={1} style={{ paddingHorizontal: edge + 14, paddingVertical: 14, color: c.foreground, fontSize: type(theme).large, fontWeight: "700" }}>{title}</Text>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 8 }}>{children(shut)}</ScrollView>
      {foot?.(shut)}
    </Animated.View>
  </Layer>;
}
