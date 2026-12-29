import type { PluginTheme } from "../../../host/contract";
import { Icon, TextInput } from "../../../host/ui";
import { createContext, useContext, useState, type ReactNode } from "react";
import { ActivityIndicator, Text, View, type GestureResponderEvent, type TextProps, type TextStyle } from "react-native";
import { Pressable } from "../../../kit/design/press";
import type { GitAction, GitChange, GitResult, GitStatus } from "../shared";
import type { MenuItem, Pressed } from "../../../kit/design/menu-state";
import { contextMenuProps } from "../../../kit/design/menu-state";
import { useKeptScroll } from "../../../kit/files/scroll";
import { isWeb } from "../../../kit/os";
import { cursorRow, tip, webStyle } from "../../../kit/web";
import type { NativeColors } from "../../../kit/design/native";
import { split, type Letter as Kind } from "./model";
import { Answers, Dialog as Window } from "../../../kit/design/dialog";
import { friendlyError } from "../../../kit/rpc-retry";
import { Badge, blockColors, blockOf, corner, hoveredOf, ink, line, ListRow, reachOf, RowBody, RowLine, type Tone, toneOf, TOUCH, type, veil } from "../../../kit/design/look";
import { Sheet } from "../../../kit/design/sheet";
import { ErrorView, fieldStyle, LoadingView } from "../../../kit/design/ui";
import { isDark } from "../../../kit/design/tokens";
import { t } from "../../../core/shared/words";

export type Colors = NativeColors;
export interface Ask {
  title: string; text: string; label: string; danger?: boolean;
  /** A field to fill in, with what it starts as. */
  field?: { label: string; value: string };
  /** A folder to choose instead, and what will be made in it. */
  folder?: { start: string; name: string };
  run(value: string): void;
}
/** What every part of the Git tab needs. */
export interface GitView {
  host: string; theme: PluginTheme; colors: Colors; compact: boolean; wide: boolean;
  status: GitStatus | null;
  busy: boolean;
  /** Runs an action and reports it in the bar below. Null when it failed. */
  act(action: GitAction, root?: string): Promise<GitResult | null>;
  /** Does what ends the change of a file, or settles it. On a phone its page goes on to the next one then. */
  settle(change: GitChange, action: GitAction): void;
  ask(ask: Ask): void;
  /** Takes the last commit apart and goes to where it is written anew. */
  rewrite(hash: string): void;
  menu(title: string, event: Pressed, groups: MenuItem[][]): void;
  copy(text: string): void;
  openFile(path: string): void;
  /** Shows a folder of the repository in the folder tab, "" for the repository itself. */
  openFolder(path: string): void;
  /** `only` while that part of the tab is still looked at. */
  openRepo(path: string, only?: "github"): void;
  /** Asks the remote and the PC again. */
  reload(): Promise<unknown>;
}
const Context = createContext<GitView | null>(null);
export const GitProvider = Context.Provider;
export const useGit = () => useContext(Context)!;

export const MONO = "monospace";
/** A see-through shade of a theme color. */
export const tint = (color: string, alpha: string) => /^#[0-9a-f]{6}$/i.test(color) ? color + alpha : "transparent";
/** Of the branches beside the first one, which has the accent as all that is open or chosen has. */
const LANES = {
  dark: ["#ff6b9d", "#ffa94d", "#c68cff", "#4aa3ff", "#e0c341", "#3cc8d8", "#ff7a66"],
  light: ["#c9215f", "#b65c00", "#8a3fd1", "#0b72d9", "#8a7000", "#087f8c", "#c93a22"],
};
export const laneColor = (colors: Colors, index: number) => index % 8 ? LANES[isDark(colors.surface0) ? "dark" : "light"][index % 8 - 1] : ink(colors);
const KINDS: Record<Kind, [string, Tone?]> = { N: [t("New"), "success"], M: [t("Modified##2"), "warning"], D: [t("Deleted"), "danger"], R: [t("Renamed##2")], "!": [t("Conflict"), "danger"] };

/** What a list takes to be read again by pulling it down. Only phones have no button for it. */
export function usePull(run: () => Promise<unknown>) {
  const { compact } = useGit(), [refreshing, setRefreshing] = useState(false);
  return compact ? { refreshing, onRefresh: () => { setRefreshing(true); void run().catch(() => {}).finally(() => setRefreshing(false)); } } : {};
}

/** For a list that opens where it was left: `name` tells it from the others of the repository. */
export function useKept(name: string) {
  const { host, status } = useGit();
  return useKeptScroll(["git", host, status?.root, name].join("\n"));
}

/** Text in the colors and sizes of the tab. `lines` cuts it off, `tall` is for more than one line. */
export function Say({ muted, bold, size = "text", lines, tall, style, ...rest }: Omit<TextProps, "style"> & {
  muted?: boolean; bold?: boolean; size?: keyof ReturnType<typeof type>; lines?: number; tall?: boolean; style?: TextStyle;
}) {
  const { colors, theme, compact } = useGit(), fontSize = type(theme, compact)[size];
  return <Text {...rest} numberOfLines={lines} style={{ color: muted ? colors.foregroundMuted : colors.foreground, fontSize, lineHeight: tall ? Math.round(fontSize * 1.45) : undefined, fontWeight: bold ? "600" : undefined, ...style }} />;
}
/** Stands where an answer will be, or says why it did not come. */
export function Waiting({ query: { error, refetch }, label }: { query: { error: unknown; refetch(): unknown }; label?: string }) {
  const { theme } = useGit();
  return error ? <ErrorView theme={theme} icon="CircleAlert" message={friendlyError(error)} onRetry={() => void refetch()} /> : <LoadingView theme={theme} label={label} />;
}
/** A file's name, and its folder or the name it had: below on a phone, beside elsewhere. */
export function FileName({ path, from, bold, gone }: { path: string; from?: string; bold?: boolean; gone?: boolean }) {
  const { compact, theme } = useGit(), { name, folder } = split(path), about = from ? `${from} →` : folder;
  const detail = !!about && <Say muted lines={1} ellipsizeMode="head" size="small" style={{ flexShrink: 1 }}>{about}</Say>;
  return compact ? <RowBody theme={theme} title={name} strong={bold} detail={detail} /> : <View style={{ ...line, flex: 1, gap: 8, marginRight: 6 }}>
    <Say lines={1} bold={bold} style={{ flexShrink: 1, textDecorationLine: gone ? "line-through" : "none" }}>{name}</Say>
    {detail}
  </View>;
}

/** What happened to a file: a word, or one letter where a window with a pointer has many side by side. */
export function Change({ letter, short }: { letter: Kind; short?: boolean }) {
  const { theme, colors } = useGit(), [label, tone] = KINDS[letter];
  return short ? <Say bold size="small" accessibilityLabel={label} style={{ width: 14, textAlign: "center", color: toneOf(colors, tone) }}>{letter}</Say> : <Badge theme={theme} label={label} tone={tone} />;
}
export function Count({ additions, deletions }: { additions: number; deletions: number }) {
  const { colors } = useGit();
  return <Say bold size="small" style={{ color: colors.statusSuccess }}>
    {additions > 0 ? `+${additions}` : ""}{additions > 0 && deletions > 0 ? " " : ""}
    {deletions > 0 ? <Text style={{ color: colors.statusDanger }}>−{deletions}</Text> : null}
  </Say>;
}
/** Says that there is nothing here, and with `children` what to do about it. */
export function Note({ icon, text, children }: { icon?: string; text: string; children?: ReactNode }) {
  const { colors, compact } = useGit();
  return <View style={{ alignItems: "center", gap: 12, padding: 20, paddingTop: compact ? 48 : 20 }}>
    {icon && compact && <Icon name={icon} size={28} color={colors.foregroundMuted} />}
    <Say muted tall style={{ textAlign: "center" }}>{text}</Say>
    {children}
  </View>;
}

/**
 * A row of a list: `before` and the menu are buttons of their own next to the row's. Holding or right-clicking opens the menu too, at no button, and on
 * a phone only that where the page behind the row has the same (`paged`). Nothing parts `joined` rows, as lines run through them.
 */
export function Row({ label, height, last, joined, selected, expanded, onPress, onMenu, paged, before, children }: {
  label: string; height: number; last?: boolean; joined?: boolean; selected?: boolean; expanded?: boolean; onPress(): void;
  onMenu?(event: Pressed): void; paged?: boolean; before?: ReactNode; children: ReactNode;
}) {
  const { colors, compact } = useGit(), button = onMenu && !(compact && paged), paint = blockColors(colors), block = blockOf(compact), gap = joined ? 0 : block.gap;
  const held = onMenu && (({ nativeEvent }: Pressed) => onMenu({ nativeEvent }));
  return <View {...cursorRow(!!selected)} {...contextMenuProps(event => { event.preventDefault(); held?.(event); })}
    style={{ flexDirection: "row", alignItems: "stretch", minHeight: height - gap, marginBottom: gap, marginHorizontal: block.edge, borderRadius: joined ? 0 : compact ? block.outer : corner.button, overflow: "hidden", backgroundColor: selected ? paint.on : "transparent" }}>
    {before}
    <Pressable accessibilityRole="button" accessibilityLabel={label} aria-selected={selected} aria-expanded={expanded} onPress={onPress} onLongPress={held}
      style={state => ({ ...line, flex: 1, gap: compact ? 8 : 0, paddingRight: compact && !button ? 16 : 0, backgroundColor: hoveredOf(state) || state.pressed ? selected ? paint.on : paint.over : "transparent" })}>
      {children}
    </Pressable>
    {button && <Pressable {...tip(t("Menu"))} accessibilityRole="button" accessibilityLabel={t("{0} menu", label)} onPress={onMenu} style={{ width: compact ? TOUCH + 4 : 30, alignItems: "center", justifyContent: "center" }}>
      <Icon name="EllipsisVertical" size={compact ? 18 : 15} color={colors.foregroundMuted} />
    </Pressable>}
    {compact && !joined && !last && <RowLine colors={colors} from={before ? 84 : 14} />}
  </View>;
}

/** A place to choose: a repository, a branch or a folder. `selected` is open, and `current` where one is now. */
export function Item({ icon, title, name = title, detail, selected, current, last, onPress, children }: {
  icon: string; title: string; /** The whole of it, where the title is short for something. */ name?: string; detail?: string; selected?: boolean; current?: boolean; last?: boolean; onPress(): void; children?: ReactNode;
}) {
  const { colors, compact, theme } = useGit(), { edge, gap } = blockOf(compact);
  return <ListRow {...cursorRow(!!selected)} {...{ theme, compact, title, selected, current, onPress }} line={!last && 50} accessibilityLabel={name} strong={selected || !compact} end={children} style={{ marginHorizontal: edge, marginBottom: gap }}
    icon={<Icon name={icon} size={compact ? 20 : 16} color={selected || current ? ink(colors) : colors.foregroundMuted} />} detail={!!detail && <Say muted lines={1} ellipsizeMode="middle" size="small">{detail}</Say>} />;
}

/** A small button with a word, a count or both, for the header and the bars. */
export function Chip({ icon, label, name, count, tone, plain, disabled, busy, onPress }: {
  icon?: string; label?: string; name?: string; count?: number; tone?: "accent" | "danger"; plain?: boolean; disabled?: boolean; busy?: boolean;
  onPress(event: GestureResponderEvent): void;
}) {
  const { colors, compact, theme } = useGit(), size = type(theme, compact);
  const main = tone === "accent", color = main && !disabled ? colors.accentForeground : tone === "danger" ? colors.statusDanger : colors.foreground;
  return <Pressable {...label ? {} : tip(name!)} accessibilityRole="button" accessibilityLabel={name ?? label} disabled={disabled || busy} onPress={onPress} hitSlop={reachOf(compact)}
    style={state => ({ ...line, justifyContent: "center", gap: 5, minHeight: compact ? TOUCH : 28, minWidth: compact ? TOUCH + 4 : 28,
      paddingHorizontal: label ? compact ? 14 : 10 : 8, borderRadius: compact ? corner.pill : corner.button, opacity: disabled ? 0.45 : compact && state.pressed ? 0.7 : 1,
      backgroundColor: main && !disabled ? colors.accent : hoveredOf(state) || state.pressed ? veil(colors.foreground, 0.13) : plain ? "transparent" : blockColors(colors).fill })}>
    {busy ? <ActivityIndicator size="small" color={color} /> : icon ? <Icon name={icon} size={!compact ? 14 : label ? 16 : 20} color={color} /> : null}
    {label ? <Text numberOfLines={1} style={{ color, fontSize: size.text, fontWeight: "600", flexShrink: 1 }}>{label}</Text> : null}
    {count ? <Text style={{ color, fontSize: size.small, fontWeight: "700" }}>{count}</Text> : null}
  </Pressable>;
}

/** `hint` is what stands in the empty field where the whole label has no room. `plain` it has no ground of its own. */
export function Field({ value, onChangeText, label, hint = label, multiline, plain, onSubmit, onFocus, onBlur, autoFocus }: {
  value: string; onChangeText(text: string): void; label: string; hint?: string; multiline?: boolean; plain?: boolean; onSubmit?(): void; onFocus?(): void; onBlur?(): void; autoFocus?: boolean;
}) {
  const { colors, compact, theme } = useGit(), size = type(theme, compact);
  return <TextInput value={value} onChangeText={onChangeText} placeholder={hint} accessibilityLabel={label} placeholderTextColor={colors.foregroundMuted}
    autoCorrect={false} autoCapitalize="none" multiline={multiline} onSubmitEditing={multiline ? undefined : onSubmit} onFocus={onFocus} onBlur={onBlur} autoFocus={autoFocus}
    // A browser does not let a field grow with what is in it.
    {...isWeb && multiline && compact && { rows: plain ? 1 : 3 }}
    style={{ color: colors.foreground, fontSize: compact ? size.title : size.text, paddingHorizontal: compact ? 12 : 10, paddingVertical: compact ? 8 : 6, minHeight: compact ? TOUCH : undefined,
      ...!plain && fieldStyle(theme, compact), ...compact && webStyle({ outlineStyle: "none" }),
      ...(multiline ? { minHeight: compact ? TOUCH : 60, maxHeight: 140, textAlignVertical: compact ? "center" : "top" } : {}) }} />;
}

/**
 * A dialog of the Git tab. Phones draw its content in another part of the app, where contexts from
 * here do not reach, so it is handed on inside. `tall` leaves the scrolling to a list of its own.
 */
export function Dialog({ title, close, tall, typing, children }: { title: string; close(): void; tall?: boolean; typing?: boolean; children: ReactNode }) {
  const git = useGit(), { theme, compact } = git, shown = { theme, compact, title, close };
  const held = <GitProvider value={git}>{children}</GitProvider>;
  return tall ? <Sheet {...shown} gap={0} height={compact ? Infinity : 460}>{held}</Sheet> : <Window {...shown} typing={typing}>{held}</Window>;
}

/** Asks before anything that changes history or files. */
export function AskDialog({ ask, close }: { ask: Ask; close(): void }) {
  const { theme, compact } = useGit();
  const [value, setValue] = useState(ask.field?.value ?? "");
  const ready = !ask.field || !!value.trim();
  const run = () => { if (ready) { close(); ask.run(value.trim()); } };
  return <Dialog title={ask.title} close={close} typing={!!ask.field}>
    {!!ask.text && <Say tall>{ask.text}</Say>}
    {ask.field && <Field label={ask.field.label} value={value} onChangeText={setValue} onSubmit={run} autoFocus />}
    <Answers theme={theme} compact={compact} answers={[{ label: t("Cancel"), onPress: close }, { label: ask.label, tone: ask.danger ? "danger" : "accent", disabled: !ready, onPress: run }]} />
  </Dialog>;
}
