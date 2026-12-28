import type { PluginTheme } from "../../../host/contract";
import { Icon, ScrollView } from "../../../host/ui";
import { Fragment, type ReactNode, useRef, useState } from "react";
import { ActivityIndicator, PixelRatio, type ScrollView as NativeScrollView, Text, type TextStyle, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { PillRow } from "../../../kit/files/parts";
import { Floating, type Tells, useFloat } from "../../../kit/design/float";
import { corner, Group, ink, lifted, line, ListRow, raised, reading, Tile, TOUCH, type as sizes } from "../../../kit/design/look";
import { usePcs } from "../../../kit/pcs";
import { friendlyError } from "../../../kit/rpc-retry";
import { TransferBar, useTransfers } from "../../../kit/transfers";
import { Empty, ErrorView, IconButton, LoadingView } from "../../../kit/design/ui";
import { leaf } from "../shared";
import type { Crumb } from "./order";
import { says, t } from "../../../core/shared/words";

const refused = (message: string) => says(message, "Check your Windchill credentials");
/** What went wrong, and where the account is set when that is the reason. */
export function problemText(error: unknown) {
  const message = friendlyError(error);
  return refused(message) ? t("{0}\nEnter your account under \"Per-PC features\" in Paseo settings.", message) : message;
}

let pages = 0;
/** What of Windchill scrolls, between bars that go out of its way on a phone. How far files are being saved stands over its foot. One without the name of a `list` begins at its top each time. */
export function WcPage({ host, list, ...page }: Omit<Parameters<typeof Floating>[0], "list" | "lines"> & { host: string; list?: string }) {
  const [own] = useState(() => "windchill " + ++pages), transfers = useTransfers(host);
  return <Floating {...page} list={list ?? own} lines={page.compact && <TransferBar theme={page.theme} transfers={transfers} />} />;
}
/** The list in such a page, which only what stands in there is told of its bars. */
export const Floated = <Own extends object>({ own, tells, children }: { own?: Own; tells?: Tells; children(float: ReturnType<typeof useFloat<Own>>): ReactNode }) => children(useFloat(own, tells));

/** The way to the folder. On a phone it is a bar as that of the folders, with a house for where it all begins. */
export function Trail({ theme, compact, trail, go }: { theme: PluginTheme; compact: boolean; trail: Crumb[]; go(trail: Crumb[]): void }) {
  const c = theme.colors, size = sizes(theme, compact), row = useRef<NativeScrollView>(null), end = () => row.current?.scrollToEnd({ animated: false });
  const crumbs = trail.map(({ path }, i) => {
    const here = i === trail.length - 1, first = compact && !i, color = !here ? c.foregroundMuted : compact ? ink(c) : c.foreground;
    return <Fragment key={path}>
      {i > 0 && <Icon name="ChevronRight" size={compact ? 16 : 14} color={c.foregroundMuted} />}
      <Pressable accessibilityRole="button" accessibilityLabel={here ? t("Current folder {0}", leaf(path)) : t("Go to {0}", leaf(path))} aria-selected={here} onPress={() => go(trail.slice(0, i + 1))}
        style={{ ...line, justifyContent: "center", height: compact ? TOUCH : 30, minWidth: compact ? 32 : 0, paddingHorizontal: 6, borderRadius: corner.button }}>
        {first ? <Icon name="House" size={18} color={color} /> : <Text numberOfLines={1} style={{ maxWidth: 220, color, fontSize: compact ? size.name : size.text, fontWeight: here ? "600" : "400" }}>{leaf(path)}</Text>}
      </Pressable>
    </Fragment>;
  });
  return compact ? <View style={{ flex: 1, minWidth: 0, height: TOUCH, ...lifted, borderRadius: corner.pill, overflow: "hidden", backgroundColor: raised(c) }}><PillRow row={row} gap={0} onSize={end}>{crumbs}</PillRow></View> :
    <ScrollView ref={row} horizontal showsHorizontalScrollIndicator={false} onContentSizeChange={end} contentContainerStyle={{ alignItems: "center" }}>{crumbs}</ScrollView>;
}

/** `slim` over rows that are there already. */
export function Problem({ theme, compact, host, error, busy, slim, onRetry }: {
  theme: PluginTheme; compact: boolean; host: string; error: unknown; busy?: boolean; slim?: boolean; onRetry?(): void;
}) {
  const message = problemText(error), pc = usePcs(host).find(({ id }) => id === host)?.pc, button = { theme, compact };
  const settings = pc && refused(message) && <IconButton {...button} showLabel={!slim} icon="Settings" label={t("Open settings")} tone="accent" onPress={() => pc.openSettings("features")} />, wheel = busy && <ActivityIndicator color={ink(theme.colors)} />;
  return <View accessibilityLiveRegion="polite" style={slim ? { paddingBottom: 6 } : { flexGrow: 1 }}>
    {slim ? <Group compact={compact}><ListRow {...button} disabled tone="danger" lines={0} title={message} icon={<Icon name="CircleAlert" size={compact ? 20 : 16} color={theme.colors.statusDanger} />}
      end={<>{settings}{wheel || onRetry && <IconButton {...button} icon="RefreshCw" label={t("Retry")} onPress={onRetry} />}</>} /></Group> :
      <ErrorView theme={theme} message={message} onRetry={busy ? undefined : onRetry}>{settings}{wheel}</ErrorView>}
  </View>;
}

/** A list without rows: still on its way, or with nothing in it. */
export const Nothing = ({ theme, busy, icon, text, actions }: { theme: PluginTheme; busy?: boolean; icon: string; text: string; actions?: Parameters<typeof Empty>[0]["actions"] }) =>
  busy ? <LoadingView theme={theme} label={text} /> : <Empty theme={theme} icon={icon} title={text} actions={actions} />;

/** The height of a row as large as the user reads, known before it is drawn: a list goes back to where it was, and a push gets to its end. */
export const highOf = (theme: PluginTheme, high: number) => Math.ceil(high * Math.max(1, reading(theme) * PixelRatio.getFontScale()));

export const PickMark = ({ theme: { colors }, on, size = 22 }: { theme: PluginTheme; on: boolean; size?: number }) =>
  <Icon name={on ? "CircleCheckBig" : "Circle"} size={size} color={on ? ink(colors) : colors.foregroundMuted} />;

/** Under the number of an item. A long name gives way to the version and what else follows it. */
export const About = ({ name, more, style }: { name: string | false; more: ReactNode[]; style: TextStyle }) => <View style={line}>
  {!!name && <Text numberOfLines={1} style={{ ...style, flexShrink: 1 }}>{name}</Text>}
  <Text numberOfLines={1} style={{ ...style, flexShrink: 0, maxWidth: name ? "75%" : "100%" }}>
    {more.filter(Boolean).map((part, i) => <Fragment key={i}>{(i || name) && "\u00a0· "}{part}</Fragment>)}</Text>
</View>;

/** Before the words of a row: its picture, or whether it is picked while some are. The words stay where they are, and so does what a finger holds: on what goes with the picture Android would lose it. */
export const Lead = ({ theme, compact, picked, tint, children }: { theme: PluginTheme; compact: boolean; /** Null while none are picked. */ picked: boolean | null; tint?: string; children: ReactNode }) =>
  <View pointerEvents="none" style={{ width: compact ? 40 : 18, alignItems: "center" }}>
    {picked !== null ? <PickMark theme={theme} on={picked} size={compact ? 22 : 16} /> : compact ? <Tile colors={theme.colors} tint={tint}>{children}</Tile> : children}
  </View>;
