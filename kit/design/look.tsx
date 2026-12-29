import type { PluginTheme } from "../../host/contract";
import { Icon } from "../../host/ui";
import { type ReactNode, useRef, useState } from "react";
import { Animated, type GestureResponderEvent, PanResponder, Text, View, type ViewStyle } from "react-native";
import { PILL } from "./menu-state";
import { glide } from "./motion";
import { feel, Pressable, type PressProps } from "./press";
import { hasMouse, isWeb } from "../os";
import { keepsFocus } from "../web";
import { type Base, blockColors, blockOf, type Colors, corner, ground, HEAD, hoveredOf, ink, lifted, line, motion, raised, REACH, ROW, rowCorners, type Tone, toneOf, TOUCH, type, veil } from "./tokens";
import { t } from "../../core/shared/words";

// The few parts every screen is made of. What they are made of themselves is in tokens.ts, which comes along with them.
// The rows, bars and buttons that every screen is made of.
export * from "./tokens";

/** Around a button of its size: `REACH`. A phone held sideways has the smaller ones of a PC, and still only a finger. */
const FINGER = hasMouse ? undefined : { top: 9, bottom: 9, left: 2, right: 2 };
export const reachOf = (compact: boolean) => compact ? REACH : FINGER;

type RowPress = Omit<PressProps, "children" | "style">;
/** The line between two rows of a phone's list, from where their words begin: `from` the side of the row. Beside a pointer the rows are close enough to do without. */
export const RowLine = ({ colors, from = 66 }: { colors: Base; from?: number }) => <View pointerEvents="none" style={{ position: "absolute", left: from, right: 14, bottom: 0, height: 1, backgroundColor: veil(colors.foreground, 0.1) }} />;
/** Between two groups of what is chosen from. Android draws no dotted line at one side of a view alone. The dots are as wide as what they lie in and never make it wider: a menu is as wide as its words. */
export const Dots = ({ colors }: { colors: Base }) => <View style={{ height: 1.5, overflow: "hidden", marginHorizontal: 14, marginVertical: 8 }}>
  <View style={{ position: "absolute", left: 0, top: 0, flexDirection: "row", gap: 4 }}>
    {Array.from({ length: 90 }, (_, at) => <View key={at} style={{ width: 1.5, height: 1.5, borderRadius: 1, backgroundColor: veil(colors.foreground, 0.3) }} />)}
  </View>
</View>;
/** One row of a list, painted only while something is done with it. `card` makes it a part of one, which begins with the `first` and ends with the `last`; elsewhere a `line` divides it from the next, so far in. */
export function BlockRow({ colors, compact = true, card, first, last, on, line: from, style, children, ...press }: RowPress & {
  colors: Base; compact?: boolean; card?: boolean; first?: boolean; last?: boolean; /** Open or picked. */ on?: boolean; line?: number | false; style?: ViewStyle | false; children: ReactNode;
}) {
  const paint = blockColors(colors);
  return <Pressable accessibilityRole="button" {...press} style={state => ({ ...line, ...card ? rowCorners(compact, !!first, !!last) : { borderRadius: compact ? blockOf(true).outer : corner.button }, gap: compact ? 12 : 8, minHeight: compact ? 48 : 31, paddingHorizontal: compact ? 14 : 10, paddingVertical: compact ? 7 : 4,
    backgroundColor: on ? paint.on : state.pressed || hoveredOf(state) ? paint.over : card ? paint.rest : "transparent", ...style })}>
    {children}
    {compact && !!from && <RowLine colors={colors} from={from} />}
  </Pressable>;
}
/** A few rows at once, as far from the sides as those of a list. */
export const Group = ({ compact = true, edge = blockOf(compact).edge, children }: { compact?: boolean; /** Beside it. */ edge?: number; children: ReactNode }) => <View style={{ marginHorizontal: edge }}>{children}</View>;

/** A state in a word, such as Approved or Modified. */
export function Badge({ theme, label, tone, icon }: { theme: PluginTheme; label: string; tone?: Tone; icon?: string }) {
  const color = toneOf(theme.colors, tone);
  return <View style={{ ...line, gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: corner.pill, backgroundColor: veil(color, 0.14) }}>
    {icon && <Icon name={icon} size={12} color={color} />}
    <Text numberOfLines={1} style={{ color, fontSize: type(theme).small }}>{label}</Text>
  </View>;
}

/** How many things wait for the user. */
export function Count({ theme, count }: { theme: PluginTheme; count: number }) {
  const size = type(theme).small;
  return <View style={{ minWidth: size + 6, paddingHorizontal: 5, borderRadius: corner.pill, alignItems: "center", backgroundColor: ground(theme.colors.statusDanger) }}>
    <Text style={{ fontSize: size - 1, lineHeight: size + 6, fontWeight: "700", color: "#ffffff" }}>{count > 99 ? "99+" : count}</Text>
  </View>;
}

/** A place, a filter or a file in a row that scrolls sideways. `more` says that pressing it gives others to choose from. */
export function Pill({ theme, icon, label, on, onPress, onLongPress, name, hint, disabled, more, compact = true }: {
  theme: PluginTheme; icon?: ReactNode; label: string; on?: boolean; name?: string; hint?: string; disabled?: boolean; more?: boolean; onPress(event: GestureResponderEvent): void; onLongPress?(): void;
  /** False beside a pointer. */ compact?: boolean;
}) {
  const c = theme.colors, paint = blockColors(c), color = on ? ink(c) : c.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={name ?? label} accessibilityHint={hint} aria-selected={on} disabled={disabled}
    onPress={onPress} onLongPress={onLongPress} hitSlop={compact ? { top: 6, bottom: 6 } : undefined}
    style={state => ({ ...line, gap: compact ? 6 : 5, height: compact ? 36 : 26, maxWidth: 220, paddingHorizontal: compact ? 14 : 10, borderRadius: corner.pill, opacity: disabled ? 0.45 : 1,
      backgroundColor: on ? paint.on : state.pressed || hoveredOf(state) ? paint.over : paint.rest })}>
    {typeof icon === "string" ? <Icon name={icon} size={compact ? 16 : 13} color={on ? color : c.foregroundMuted} /> : icon}
    <Text numberOfLines={1} style={{ color, fontSize: compact ? type(theme).text : type(theme).small, fontWeight: on ? "600" : "400", flexShrink: 1 }}>{label}</Text>
    {more && <Icon name="ChevronDown" size={14} color={on ? color : c.foregroundMuted} />}
  </Pressable>;
}

/** A word that is pressed, with nothing round it: what stands above a list. Only what is picked and the bar at the lower edge are filled. `more` says that it gives others to choose from. */
export function TextButton({ theme, compact = true, icon, label, name = label, count, more, on, tone = on ? "accent" : undefined, strong, disabled, onPress }: {
  theme: PluginTheme; compact?: boolean; icon?: string; label: string; name?: string; count?: number; more?: boolean; /** Of the words beside each other it is the one that holds now. */ on?: boolean; tone?: Tone; /** It says where one is, or what is there to do. */ strong?: boolean; disabled?: boolean; onPress(event: GestureResponderEvent): void;
}) {
  const c = theme.colors, size = type(theme, compact), color = disabled ? veil(c.foreground, 0.38) : tone || !strong ? toneOf(c, tone) : c.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={name} aria-selected={on} disabled={disabled} onPress={onPress} hitSlop={reachOf(compact)}
    style={state => ({ ...line, justifyContent: "center", gap: compact ? 6 : 5, minHeight: compact ? TOUCH : 28, minWidth: compact ? TOUCH + 4 : 28, paddingHorizontal: compact ? 10 : 8, borderRadius: compact ? corner.pill : corner.button,
      backgroundColor: state.pressed || hoveredOf(state) ? veil(c.foreground, 0.08) : "transparent" })}>
    {icon && <Icon name={icon} size={compact ? 16 : 14} color={color} />}
    <Text numberOfLines={1} style={{ color, fontSize: size.text, fontWeight: tone || strong ? "600" : "500", flexShrink: 1 }}>{label}</Text>
    {!!count && <Text style={{ color, fontSize: size.small, fontWeight: "700" }}>{count}</Text>}
    {more && <Icon name="ChevronDown" size={14} color={color} />}
  </Pressable>;
}
/** The line over a list, as in Samsung's My Files and Google Drive: at the left what is in it, at the end how it is shown. */
export const ListBar = ({ theme, compact = true, text, start, children }: { theme: PluginTheme; compact?: boolean; text?: string; /** Instead of the words. */ start?: ReactNode; children?: ReactNode }) =>
  <View style={{ ...line, minHeight: compact ? TOUCH : 28, paddingLeft: compact ? 8 : 6, paddingRight: compact ? 4 : 6 }}>
    <View style={{ ...line, flex: 1, minWidth: 0 }}>{start ?? <Text numberOfLines={1} style={{ paddingHorizontal: 10, color: theme.colors.foregroundMuted, fontSize: type(theme, compact).small }}>{text}</Text>}</View>
    {children}
  </View>;
/** By what a list is sorted, which gives the others to choose from, and which way: pressed it is turned round. As in Samsung's My Files. */
export const SortButtons = ({ theme, compact = true, label, down, onPress, onTurn }: { theme: PluginTheme; compact?: boolean; label: string; down: boolean; onPress(event: GestureResponderEvent): void; onTurn(): void }) => <View id={PILL} style={line}>
  <TextButton theme={theme} compact={compact} strong icon="ArrowDownWideNarrow" label={label} name={t("Sorted by {0}, change", label)} onPress={onPress} />
  <View style={{ width: 1, height: compact ? 16 : 12, backgroundColor: veil(theme.colors.foreground, 0.2) }} />
  <TextButton theme={theme} compact={compact} strong label={down ? "↓" : "↑"} name={down ? t("Descending, reverse") : t("Ascending, reverse")} onPress={onTurn} />
</View>;
/** Something to do or to settle, at the head of a list and only for as long as there is: not a button that always stands there. */
export function TaskRow({ theme, compact = true, icon, tone = "accent", title, detail, actions }: {
  theme: PluginTheme; compact?: boolean; icon: string; tone?: Tone; title: string; detail?: string; actions?: (false | { label: string; tone?: "danger"; disabled?: boolean; onPress(): void })[];
}) {
  const c = theme.colors, size = type(theme, compact), { edge, outer, apart } = blockOf(compact);
  return <View style={{ ...line, gap: compact ? 12 : 8, minHeight: compact ? ROW : 36, marginHorizontal: edge, marginBottom: apart, paddingLeft: compact ? 16 : 10, paddingRight: 4, borderRadius: outer, backgroundColor: blockColors(c).rest }}>
    <Icon name={icon} size={compact ? 20 : 16} color={toneOf(c, tone)} />
    <View style={{ flex: 1, minWidth: 0, gap: 2, paddingVertical: compact ? 8 : 6 }}>
      <Text style={{ color: c.foreground, fontSize: size.text, fontWeight: "600" }}>{title}</Text>
      {!!detail && <Text style={{ color: c.foregroundMuted, fontSize: size.small }}>{detail}</Text>}
    </View>
    {actions?.map(action => action && <TextButton key={action.label} {...{ theme, compact }} {...action} tone={action.tone ?? "accent"} />)}
  </View>;
}

/** Two to four views of one thing beside a pointer: words side by side, of which the one that is seen is filled. A phone has them in its bar at the lower edge. */
export function Segments<Id extends string>({ theme, options, value, onChange }: {
  theme: PluginTheme; options: { id: Id; label: string; count?: number }[]; value: Id; onChange(id: Id): void;
}) {
  const c = theme.colors, paint = blockColors(c), size = type(theme, false);
  return <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 1 }}>
    {options.map(({ id, label, count }) => {
      const on = id === value, color = on ? ink(c) : c.foreground;
      return <Pressable key={id} accessibilityRole="tab" accessibilityLabel={count ? `${label} ${count}` : label} aria-selected={on} onPress={() => onChange(id)}
        style={state => ({ ...line, gap: 6, height: 28, paddingHorizontal: 12, borderRadius: corner.button, backgroundColor: on ? paint.on : state.pressed || hoveredOf(state) ? paint.over : "transparent" })}>
        <Text numberOfLines={1} style={{ color, fontSize: size.text, fontWeight: on ? "600" : "500" }}>{label}</Text>
        {!!count && <Text style={{ color: on ? color : c.foregroundMuted, fontSize: size.small, fontWeight: "600" }}>{count}</Text>}
      </Pressable>;
    })}
  </View>;
}

/** Buttons that lie over a page together. */
export const Pills = ({ theme, children }: { theme: PluginTheme; children: ReactNode }) => <View id={PILL} style={{ ...line, ...lifted, borderRadius: corner.pill, backgroundColor: raised(theme.colors) }}>{children}</View>;

/** The top of a phone page: a way back, what this is, and at most three buttons. `middle` cuts a long file name where its end stays. A `detail` that is no plain text says itself that it can be pressed. */
export function Header({ theme, before, title, middle, detail, detailIcon, onTitle, titleName, children }: {
  theme: PluginTheme; before?: ReactNode; title: string; middle?: boolean; detail?: ReactNode; detailIcon?: string; /** Shows other places to go to. */ onTitle?(event: GestureResponderEvent): void; titleName?: string; children?: ReactNode;
}) {
  const c = theme.colors, size = type(theme);
  const { edge } = blockOf(true);
  return <View style={{ ...line, gap: 8, minHeight: HEAD, paddingLeft: before ? edge : 14, paddingRight: edge }}>
    {before && <Pills theme={theme}>{before}</Pills>}
    <Pressable disabled={!onTitle} accessibilityRole={onTitle ? "button" : "header"} accessibilityLabel={titleName} onPress={onTitle} hitSlop={REACH}
      style={{ flex: 1, minWidth: 0, minHeight: TOUCH, justifyContent: "center", paddingHorizontal: 8, marginHorizontal: -4, borderRadius: corner.card }}>
      <View style={{ ...line, gap: 4 }}>
        <Text numberOfLines={1} ellipsizeMode={middle ? "middle" : "tail"} style={{ color: c.foreground, fontSize: size.title, fontWeight: "600", flexShrink: 1 }}>{title}</Text>
        {onTitle && (!detail || typeof detail === "string") && <Icon name="ChevronDown" size={16} color={c.foregroundMuted} />}
      </View>
      {typeof detail === "string" ? <View style={{ ...line, gap: 4 }}>
        {detailIcon && <Icon name={detailIcon} size={12} color={c.foregroundMuted} />}
        <Text numberOfLines={1} ellipsizeMode="head" style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: size.small }}>{detail}</Text>
      </View> : detail}
    </Pressable>
    {[children].flat(9).some(Boolean) && <Pills theme={theme}>{children}</Pills>}
  </View>;
}

/** What a list row shows, whatever is pressed around it: a picture, a name with a line below it, and what stands at its end. `middle` cuts a long file name where its end stays. */
export function RowBody({ theme, compact = true, icon, title, tone, middle, detail, strong, end, lines = 1 }: {
  theme: PluginTheme; compact?: boolean; icon?: ReactNode; title: string; tone?: Tone; middle?: boolean; detail?: ReactNode; strong?: boolean; end?: ReactNode; lines?: number;
}) {
  const c = theme.colors, size = type(theme, compact);
  return <>
    {icon != null && <View style={{ minWidth: compact ? 24 : 18, alignItems: "center" }}>{icon}</View>}
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text numberOfLines={lines} /* Android cuts more than one line only at its end. */ ellipsizeMode={middle && lines < 2 ? "middle" : "tail"} style={{ color: tone ? toneOf(c, tone) : c.foreground, fontSize: size.name, fontWeight: strong ? "600" : "400" }}>{title}</Text>
      {typeof detail === "string" ? !!detail && <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: size.small }}>{detail}</Text> : detail}
    </View>
    {end}
  </>;
}
export function ListRow({ theme, compact = true, icon, title, tone, middle, detail, strong, end, lines, selected, current, card, first, last, line, style, ...press }: RowPress & Parameters<typeof RowBody>[0] & Pick<Parameters<typeof BlockRow>[0], "card" | "first" | "last" | "line" | "style"> & {
  /** Open or picked. */ selected?: boolean; /** Of what is chosen from it is the one that holds now: its words have the color for that, and a ✓. */ current?: boolean;
}) {
  return <BlockRow accessibilityLabel={title} aria-selected={press["aria-checked"] === undefined ? selected ?? current : undefined} {...press} {...{ colors: theme.colors, compact, card, first, last, line, on: selected, style }}>
    <RowBody {...{ theme, compact, icon, title, tone: current ? "accent" : tone, middle, detail, strong: strong || current, end: <>{typeof end === "string" ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: type(theme, compact).small }}>{end}</Text> : end}{current && <Icon name="Check" size={compact ? 20 : 16} color={ink(theme.colors)} />}</>, lines }} />
  </BlockRow>;
}
/** The box of what is ticked, or not, or in part. */
export const Tick = ({ colors, compact = true, on, some }: { colors: Colors; compact?: boolean; on: boolean; some?: boolean }) =>
  <Icon name={some ? "SquareMinus" : on ? "SquareCheck" : "Square"} size={compact ? 22 : 17} color={on || some ? ink(colors) : colors.foregroundMuted} />;
/** The picture at the head of a phone's row, on the color of its kind. Beside a pointer it stands there alone. */
export const Tile = ({ colors, tint, children }: { colors: Base; tint?: string; children: ReactNode }) =>
  <View style={{ width: 40, height: 40, borderRadius: corner.card, alignItems: "center", justifyContent: "center", backgroundColor: tint ? veil(tint, 0.13) : blockColors(colors).fill }}>{children}</View>;
/** Parts a list by day, kind or place. */
export const ListHead = ({ theme, compact = true, children }: { theme: PluginTheme; compact?: boolean; children: string }) =>
  <Text accessibilityRole="header" style={{ paddingHorizontal: compact ? 24 : 16, paddingTop: compact ? 14 : 10, paddingBottom: compact ? 8 : 5, fontSize: type(theme).small, fontWeight: "600", color: theme.colors.foregroundMuted }}>{children}</Text>;

/** How far something is, or how full. */
export function Meter({ colors, share, tone = "accent", thick = 4 }: { colors: Colors; /** 0 to 1. */ share: number; tone?: Tone; thick?: number }) {
  const done = Math.max(0, Math.min(1, share)), end = { height: thick, borderRadius: thick / 2 };
  return <View style={{ flexDirection: "row", gap: done > 0 && done < 1 ? thick : 0 }}>
    {done > 0 && <View style={{ ...end, flex: done, minWidth: thick, backgroundColor: tone === "accent" ? ink(colors) : toneOf(colors, tone) }} />}
    {done < 1 && <View style={{ ...end, flex: 1 - done, backgroundColor: veil(colors.foreground, 0.12) }} />}
  </View>;
}

export type BarAction = { icon: string; label: string; onPress(event: GestureResponderEvent): void; tone?: "accent" | "danger"; disabled?: boolean;
  /** It is what is on the screen now. */ on?: boolean; /** What it does, where the label has no room to say so. */ name?: string;
  /** Drawn in the place of the icon, for what there is none of. */ mark?(color: string, size: number): ReactNode };
/** The words below the pictures of a phone's bar grow with the others up to here. Five of them share its width. */
const TALL = 15;
/** A button of a bar: `tall` has its word below the picture, `wide` beside it, and both share the room with others like them. A `plain` one is as wide as it needs. */
export function BarButton({ theme, compact = true, shape, icon, mark, label, name, onPress, tone, disabled, on }: BarAction & { theme: PluginTheme; compact?: boolean; shape: "tall" | "wide" | "plain" }) {
  const c = theme.colors, size = type(theme, compact), paint = blockColors(c), main = tone === "accent", tall = shape === "tall", picture = compact ? tall ? 22 : 18 : 15;
  const color = disabled ? veil(c.foreground, 0.38) : main ? c.accentForeground : tone === "danger" ? c.statusDanger : on ? ink(c) : c.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={name ?? label} aria-selected={on} disabled={disabled} onPress={onPress} hitSlop={reachOf(compact)}
    style={state => ({ flex: shape === "plain" ? undefined : 1, flexDirection: tall ? "column" : "row", alignItems: "center", justifyContent: "center", gap: tall ? 3 : compact ? 8 : 6, minHeight: tall ? 56 : compact ? TOUCH : 30, paddingHorizontal: tall ? 2 : compact ? 14 : 10,
      borderRadius: compact ? corner.pill : corner.button, backgroundColor: main ? disabled ? veil(c.foreground, 0.1) : c.accent : on ? paint.on : state.pressed || hoveredOf(state) ? paint.over : "transparent" })}>
    {mark ? mark(color, picture) : <Icon name={icon} size={picture} color={color} />}
    <Text numberOfLines={1} maxFontSizeMultiplier={tall ? Math.max(1, TALL / size.small) : undefined} style={{ color, fontSize: tall ? Math.min(size.small, TALL) : size.text, fontWeight: main || on ? "600" : "500", flexShrink: 1 }}>{label}</Text>
  </Pressable>;
}
/**
 * The buttons of a page or of what is picked, where the thumb is: a rounded bar that stands off the edges, and beside a pointer one line of it.
 * `text` says what they are about and `onText` opens it; `side` stands beside it. What is in it stands above the buttons, which are flat then,
 * unless they are `places` to choose from: those look as they do without anything above them, and beside a pointer they stand at the top.
 */
export function ActionBar({ theme, compact = true, text, onText, side = [], actions, places, children }: {
  theme: PluginTheme; compact?: boolean; text?: string; onText?(): void; side?: BarAction[]; actions: BarAction[]; places?: boolean; children?: ReactNode;
}) {
  const c = theme.colors, size = type(theme, compact), paint = blockColors(c), { edge, outer } = blockOf(compact), high = compact ? TOUCH : 30;
  const button = (action: BarAction, shape: "tall" | "wide" | "plain") => <BarButton key={action.label} {...{ theme, compact, shape }} {...action} />;
  const about = !!text && <Pressable accessibilityRole={onText ? "button" : "text"} accessibilityLabel={onText ? t("View {0}", text) : text} disabled={!onText} onPress={onText} hitSlop={reachOf(compact)}
    style={{ ...line, flexGrow: 1, flexShrink: 1, minHeight: high, gap: 4, paddingHorizontal: compact ? 14 : 8 }}>
    <Text numberOfLines={1} style={{ color: c.foreground, fontWeight: "600", fontSize: size.text, flexShrink: 1 }}>{text}</Text>
    {onText && <Icon name="ChevronUp" size={compact ? 16 : 14} color={c.foregroundMuted} />}
  </Pressable>, room = <View style={{ flex: 1 }} />;
  if (!compact) return <View style={{ margin: edge, padding: 4, gap: 4, borderRadius: outer, backgroundColor: paint.rest }}>
    {places && <View style={{ ...line, flexWrap: "wrap", gap: 2 }}>{actions.map(action => button(action, "plain"))}</View>}
    {children}
    {/* Where it is too narrow for both, as in the sidebar, what can be done goes to a line of its own. */}
    {(!places || !!about || side.length > 0) && <View style={{ ...line, flexWrap: "wrap", justifyContent: "flex-end", gap: 2 }}>
      <View style={{ ...line, flexGrow: 1, gap: 2 }}>{about || room}{side.map(action => button(action, "plain"))}</View>
      {!places && actions.length > 0 && <View style={{ ...line, gap: 2 }}>{actions.map(action => button(action, "plain"))}</View>}
    </View>}
  </View>;
  const several = !!about || side.length > 0 || !!children;
  return <View style={{ marginHorizontal: edge, marginTop: 6, marginBottom: 8, padding: 4, gap: 2, ...lifted, borderRadius: several ? 28 : corner.pill, backgroundColor: raised(c) }}>
    {(about || side.length > 0) && <View style={line}>{about || room}{side.map(action => button(action, "plain"))}</View>}
    {children}
    {actions.length > 0 && <View {...keepsFocus} style={{ flexDirection: "row", gap: 2 }}>{actions.map(action => button(action, children && !places ? "wide" : "tall"))}</View>}
  </View>;
}

/** The one thing a list is most often left for, over its lower corner. */
export function Fab({ theme, icon, label, onPress }: { theme: PluginTheme; icon: string; label: string; onPress(): void }) {
  const c = theme.colors;
  return <View pointerEvents="box-none" style={{ alignItems: "flex-end", paddingRight: 16, paddingBottom: 16 }}><Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={({ pressed }) => ({ ...line, gap: 8, height: 56, justifyContent: "center", paddingHorizontal: 20, borderRadius: corner.pill, backgroundColor: c.accent,
      opacity: pressed ? 0.85 : 1, ...lifted })}>
    <Icon name={icon} size={22} color={c.accentForeground} />
    <Text style={{ color: c.accentForeground, fontSize: type(theme).name, fontWeight: "600" }}>{label}</Text>
  </Pressable></View>;
}

export interface Swipe { icon: string; label: string; color: string; run(): void; /** The row leaves the list with it. */ leaves?: boolean }
/** A row that does something when it is pushed aside: `right` under a push to the right, `left` under one to the left. `style` is its place in the block. */
export function SwipeRow({ theme, right, left, disabled, style, children }: { theme: PluginTheme; right?: Swipe; left?: Swipe; disabled?: boolean; style?: ViewStyle; children: ReactNode }) {
  const latest = useRef({ right, left, disabled });
  latest.current = { right, left, disabled };
  // `under` stays what it was while the row goes back over it. By then the list may have been read again, and the row been given other things to do.
  const [under, setUnder] = useState<Swipe | null>(null), [far, setFar] = useState(false), [toRight, setToRight] = useState(false);
  const [{ x, box, pan }] = useState(() => {
    const x = new Animated.Value(0), box = { width: 360 };
    const pick = (dx: number) => dx > 0 ? latest.current.right : latest.current.left;
    const enough = (dx: number) => Math.abs(dx) > Math.min(110, box.width * 0.3);
    const back = () => glide(x, 0, motion.shift, () => setUnder(null));
    let was = false;
    const pan = PanResponder.create({
      // Only a clear push to the side, or the list could not be scrolled.
      onMoveShouldSetPanResponder: (_event, { dx, dy }) => !latest.current.disabled && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 2 && !!pick(dx),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_event, { dx }) => {
        const next = pick(dx);
        setUnder(next ?? null);
        setToRight(dx > 0);
        const now = !!next && enough(dx);
        if (now && !was) feel("tick");
        setFar(was = now);
        x.setValue(next ? dx : 0);
      },
      onPanResponderTerminate: back,
      onPanResponderRelease: (_event, { dx }) => {
        const chosen = pick(dx);
        was = false;
        if (!chosen || !enough(dx)) return back();
        if (!chosen.leaves) { back(); return chosen.run(); }
        // Should the row stay after all, as when a question is answered with no, it comes back.
        glide(x, Math.sign(dx) * box.width, motion.shift, () => { chosen.run(); setTimeout(back, 400); });
      },
    });
    return { x, box, pan };
  });
  return <View onLayout={event => { box.width = event.nativeEvent.layout.width; }} style={{ ...style, overflow: "hidden", backgroundColor: under ? ground(under.color) : undefined }}>
    {under && <View style={{ ...line, position: "absolute", top: 0, bottom: 0, left: 20, right: 20, gap: 8, justifyContent: toRight ? "flex-start" : "flex-end", opacity: far ? 1 : 0.6 }}>
      <View style={{ transform: [{ scale: far ? motion.far : 1 }] }}><Icon name={under.icon} size={20} color="#ffffff" /></View>
      <Text style={{ color: "#ffffff", fontSize: type(theme).text, fontWeight: "600" }}>{under.label}</Text>
    </View>}
    <Animated.View {...pan.panHandlers} style={[{ flexGrow: 1, backgroundColor: blockColors(theme.colors).rest, transform: [{ translateX: x }] }, isWeb && { touchAction: "pan-y" } as object]}>{children}</Animated.View>
  </View>;
}
