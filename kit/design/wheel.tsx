import type { PluginTheme } from "../../host/contract";
import { ScrollView } from "../../host/ui";
import { useEffect, useRef } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, Text, View } from "react-native";
import { blockColors, corner, line, TOUCH, type, veil } from "./look";
import { Pressable } from "./press";

/** So many rows of a wheel are seen, the chosen one in the middle. */
const SEEN = 5;
/** Nothing has moved for so long: it stands still. No event says so on every device. */
const STILL_MS = 120;
export interface Column { name: string; rows: string[]; at: number; turn(at: number): void; /** How much of the width it takes, 1 unless said. */ share?: number }

/** Columns that are turned to a day or a time, as in the clock of One UI. What stands in the middle is chosen; a row can be pressed, too. */
export function Wheels({ theme, compact, columns }: { theme: PluginTheme; compact: boolean; columns: Column[] }) {
  const row = compact ? TOUCH : 28;
  return <View style={{ height: row * SEEN, justifyContent: "center" }}>
    <View style={{ position: "absolute", left: 0, right: 0, height: row, borderRadius: corner.card, backgroundColor: blockColors(theme.colors).rest }} />
    <View style={line}>{columns.map(column => <Wheel key={column.name} {...{ theme, compact, row, column }} />)}</View>
  </View>;
}

function Wheel({ theme, compact, row, column: { name, rows, at, turn, share = 1 } }: { theme: PluginTheme; compact: boolean; row: number; column: Column }) {
  const list = useRef<{ scrollTo(to: { y: number; animated: boolean }): void }>(null), still = useRef<ReturnType<typeof setTimeout>>(undefined), y = useRef(at * row);
  const go = (to: number, animated: boolean) => list.current?.scrollTo({ y: to * row, animated }), c = theme.colors;
  // Where it was put from outside, and not by the finger that turned it there.
  useEffect(() => { if (Math.round(y.current / row) !== at) go(at, true); }, [at, row]);
  useEffect(() => () => clearTimeout(still.current), []);
  const moved = ({ nativeEvent: { contentOffset } }: NativeSyntheticEvent<NativeScrollEvent>) => {
    y.current = contentOffset.y;
    clearTimeout(still.current);
    still.current = setTimeout(() => {
      const to = Math.max(0, Math.min(rows.length - 1, Math.round(y.current / row)));
      if (Math.abs(y.current - to * row) > 1) go(to, true); else if (to !== at) turn(to);
    }, STILL_MS);
  };
  return <ScrollView ref={list as never} accessibilityRole="radiogroup" accessibilityLabel={name} nestedScrollEnabled showsVerticalScrollIndicator={false} scrollEventThrottle={16} snapToInterval={row} decelerationRate="fast"
    onLayout={() => go(at, false)} onScroll={moved} style={{ flex: share, height: row * SEEN }} contentContainerStyle={{ paddingVertical: row * (SEEN - 1) / 2 }}>
    {rows.map((text, index) => <Pressable key={text} accessibilityRole="radio" accessibilityLabel={`${name} ${text}`} aria-checked={index === at} onPress={() => go(index, true)} style={{ height: row, alignItems: "center", justifyContent: "center" }}>
      <Text numberOfLines={1} style={{ fontSize: type(theme, compact).title, fontWeight: index === at ? "600" : "400", color: index === at ? c.foreground : veil(c.foreground, 0.45) }}>{text}</Text>
    </Pressable>)}
  </ScrollView>;
}
