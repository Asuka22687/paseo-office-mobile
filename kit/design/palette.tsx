import type { PluginTheme } from "../../host/contract";
import { Icon, ScrollView } from "../../host/ui";
import type { ReactNode } from "react";
import { type GestureResponderEvent, Text, View } from "react-native";
import { type Base, corner, ink, isDark, line, REACH, reachOf, TOUCH, type, veil } from "./look";
import { Pressable } from "./press";
import { IconButton } from "./ui";
import { tip } from "../web";
import { t } from "../../core/shared/words";

// The tools that stand in a bar at the lower edge above its buttons, with which what is picked is changed while it stays in sight, as in the
// editors of One UI: rows of them, a number that goes up and down, and colors.

/** The tools of one place in rows of `ToolRow`: under each other on a phone, and beside each other where there is room for it. */
export const ToolRows = ({ children }: { children: ReactNode }) => <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12 }}>{children}</View>;
export const ToolRow = ({ compact = true, children }: { compact?: boolean; children: ReactNode }) =>
  <View style={{ ...line, flexGrow: 1, flexShrink: 1, flexBasis: compact ? 300 : 240, minWidth: 0, minHeight: compact ? TOUCH + REACH.top + REACH.bottom : 32 }}>{children}</View>;

/** A number between a button for less and one for more. Pressed, it gives others to choose from. */
export function Stepper({ theme, compact = true, label, value, onLess, onMore, onPress }: {
  theme: PluginTheme; compact?: boolean; label: string; value: number; /** Undefined at the least and at the most. */ onLess?(): void; onMore?(): void; onPress(event: GestureResponderEvent): void;
}) {
  const c = theme.colors, sized = { theme, compact };
  return <View style={line}>
    <IconButton {...sized} icon="Minus" label={t("Decrease {0}", label)} disabled={!onLess} onPress={() => onLess?.()} />
    <Pressable accessibilityRole="button" accessibilityLabel={`${label} ${value}`} onPress={onPress} hitSlop={reachOf(compact)}
      style={{ ...line, justifyContent: "center", minWidth: compact ? TOUCH + 4 : 30, minHeight: compact ? TOUCH : 28, borderRadius: compact ? corner.pill : corner.button }}>
      <Text style={{ color: c.foreground, fontSize: type(theme, compact).name, fontWeight: "600" }}>{value}</Text>
    </Pressable>
    <IconButton {...sized} icon="Plus" label={t("Increase {0}", label)} disabled={!onMore} onPress={() => onMore?.()} />
  </View>;
}

/** A color to choose, `#rrggbb`, or null for having none. */
export interface Swatch { color: string | null; label: string }
/** Colors in a row that is pushed sideways, behind a picture of what they are for. One that is not among them stands at their head for as long as it is the `value`. */
export function Swatches({ theme, compact = true, icon, label, value, colors, onPick }: { theme: PluginTheme; compact?: boolean; icon: string; label: string; value: string | null; colors: Swatch[]; onPick(color: string | null): void }) {
  const c = theme.colors, own = value?.toUpperCase() ?? null, round = compact ? 28 : 18, wide = compact ? TOUCH + 4 : 24;
  const all = colors.some(({ color }) => color === own) ? colors : [colors[0], { color: own, label: t("Current color") }, ...colors.slice(1)];
  return <>
    <View accessibilityElementsHidden aria-hidden style={{ width: compact ? TOUCH : 28, alignItems: "center" }}><Icon name={icon} size={compact ? 20 : 15} color={c.foregroundMuted} /></View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={line}>
      {all.map(({ color, label: name }) => <SwatchButton key={color ?? "none"} colors={c} {...{ compact, color, round, wide }} on={color === own} name={`${label} ${name}`} onPress={() => onPick(color)} />)}
    </ScrollView>
  </>;
}
function SwatchButton({ colors, compact, color, round, wide, on, name, onPress }: { colors: Base; compact: boolean; color: string | null; round: number; wide: number; on: boolean; name: string; onPress(): void }) {
  return <Pressable {...tip(name)} accessibilityRole="radio" accessibilityLabel={name} aria-checked={on} onPress={onPress} hitSlop={reachOf(compact)}
    style={{ ...line, justifyContent: "center", width: wide, minWidth: wide, minHeight: compact ? TOUCH : 28, borderRadius: compact ? corner.pill : corner.button }}>
    {/* The ring stands off the color, or it would be lost on one like it. */}
    <View style={{ ...line, justifyContent: "center", width: round + 6, height: round + 6, borderRadius: corner.pill, borderWidth: 2, borderColor: on ? ink(colors) : "transparent" }}>
      <View style={{ ...line, justifyContent: "center", width: round, height: round, borderRadius: corner.pill, borderWidth: 1, borderColor: veil(colors.foreground, 0.25), backgroundColor: color ?? "transparent" }}>
        {color === null ? <Icon name="Slash" size={round - 8} color={veil(colors.foreground, 0.6)} /> : on ? <Icon name="Check" size={round - 12} color={isDark(color) ? "#ffffff" : "#000000"} /> : null}
      </View>
    </View>
  </Pressable>;
}

/** Four cells with those of their lines drawn out that are named, for the buttons that give cells lines. */
export function Edges({ colors, color, size, lines, thick }: { colors: Base; color: string; size: number; lines: ("top" | "bottom" | "left" | "right" | "across" | "down")[]; thick?: boolean }) {
  const pale = veil(colors.foreground, 0.25), side = size - 4, half = side / 2, width = thick ? 3 : 2;
  const stroke = (name: typeof lines[number]) => lines.includes(name) ? { thickness: width, backgroundColor: color } : { thickness: 1, backgroundColor: pale };
  const across = (name: "top" | "across" | "bottom", at: number) => { const { thickness, backgroundColor } = stroke(name); return <View key={name} style={{ position: "absolute", left: 0, top: at - thickness / 2, width: side, height: thickness, backgroundColor }} />; };
  const down = (name: "left" | "down" | "right", at: number) => { const { thickness, backgroundColor } = stroke(name); return <View key={name} style={{ position: "absolute", top: 0, left: at - thickness / 2, width: thickness, height: side, backgroundColor }} />; };
  // Those that are drawn out lie over the others where they cross.
  const all = [across("top", 0), across("across", half), across("bottom", side), down("left", 0), down("down", half), down("right", side)], drawn = (one: { key: string | null }) => lines.includes(one.key as typeof lines[number]);
  return <View style={{ width: side, height: side, margin: 2 }}>{all.filter(one => !drawn(one))}{all.filter(drawn)}</View>;
}
