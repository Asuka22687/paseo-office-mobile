import type { PluginTheme } from "../../host/contract";
import { Icon } from "../../host/ui";
import { type ComponentType, type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { ActivityIndicator, type DimensionValue, type GestureResponderEvent, Text, type TextStyle, View } from "react-native";
import { blockColors, corner, hoveredOf, ink, line, REACH, reachOf, ROW, rowPlace, TOUCH, type, veil } from "./look";
import { Pressable } from "./press";
import { WAIT_MS } from "./tokens";
import { tip, webStyle } from "../web";
import { t } from "../../core/shared/words";

/**
 * A screen whose code only runs once it is first drawn. esbuild keeps it in the same bundle, so it is there at once. Not with Suspense: that
 * keeps showing what it has in its place for 0.3 seconds, however soon the screen is ready.
 */
export function deferred<P extends object>(load: () => Promise<ComponentType<P>>) {
  let Component: ComponentType<P> | undefined;
  return function Deferred(props: P) {
    const [, draw] = useState<unknown>(), shown = Component;
    useLayoutEffect(() => {
      // Not `Component`: that may have come since this was drawn.
      if (shown) return;
      let here = true;
      // Thrown while drawing, a failure is told where the screen would be.
      load().then(found => { Component = found; if (here) draw({}); }, error => { if (here) draw(() => { throw error; }); });
      return () => { here = false; };
    }, []);
    return Component ? <Component {...props} /> : null;
  };
}

export const centeredRow = line;

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = Math.round(bytes / 1024);
  return kb < 1024 ? `${kb} KB` : kb < 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

/** An icon that is pressed, with its word where there is room for it. `accent` is for the one thing a place is there for, and `on` for what holds now. */
export function IconButton({ theme, icon, label, name = label, onPress, disabled, compact, showLabel, tone, on }: {
  theme: PluginTheme; icon: string; label: string; /** What it does, where the word has no room to say so. */ name?: string; onPress(event: GestureResponderEvent): void; disabled?: boolean; compact: boolean; showLabel?: boolean; tone?: "accent" | "danger"; on?: boolean;
}) {
  const c = theme.colors, main = tone === "accent", color = disabled ? veil(c.foreground, 0.38) : main ? c.accentForeground : tone === "danger" ? c.statusDanger : on ? ink(c) : c.foreground;
  return <Pressable {...showLabel ? {} : tip(label)} accessibilityRole="button" accessibilityLabel={name} aria-selected={on} disabled={disabled} onPress={onPress} hitSlop={reachOf(compact)}
    style={state => ({ ...line, justifyContent: "center", gap: 6, minHeight: compact ? TOUCH : 30, minWidth: compact ? TOUCH + 4 : 30, paddingHorizontal: showLabel ? compact ? 14 : 10 : compact ? 8 : 6, borderRadius: compact ? corner.pill : corner.button,
      backgroundColor: main ? disabled ? veil(c.foreground, 0.1) : c.accent : on ? blockColors(c).on : state.pressed || hoveredOf(state) ? veil(c.foreground, 0.08) : "transparent" })}>
    <Icon name={icon} size={compact ? 20 : 15} color={color} />
    {showLabel && <Text style={{ color, fontSize: type(theme, compact).text, fontWeight: main ? "600" : "500" }}>{label}</Text>}
  </Pressable>;
}

/** A field to type in. On a phone it is a line to write on, as in the dialogs of One UI; one to `search` by is a gray pill, and beside a pointer both are filled. */
export const fieldStyle = (theme: PluginTheme, compact = true, search = false): TextStyle => ({ color: theme.colors.foreground, fontSize: compact ? type(theme)[search ? "name" : "title"] : type(theme, false).text, minHeight: compact ? 48 : 30,
  // Its own line shows where the typing goes.
  ...compact && webStyle({ outlineStyle: "none" }),
  ...compact && !search ? { paddingHorizontal: 4, borderBottomWidth: 1.5, borderColor: ink(theme.colors) } : { paddingHorizontal: compact ? 18 : 10, borderRadius: compact ? corner.pill : corner.button, backgroundColor: blockColors(theme.colors)[search ? "rest" : "fill"] } });

export const Centered = ({ children, ground }: { children: ReactNode; ground?: string }) => <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24, backgroundColor: ground }}>{children}</View>;

/** What takes a moment. Most of it is there before anyone could read this, and a flash of it would only make that look slower. A `list` shows where its rows will be. */
export function LoadingView({ theme, label, list, compact = true }: { theme: PluginTheme; label?: string; list?: boolean; compact?: boolean }) {
  const [late, setLate] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLate(true), WAIT_MS); return () => clearTimeout(timer); }, []);
  if (list) {
    const bar = (width: DimensionValue, height: number) => <View style={{ width, height, borderRadius: height / 2, backgroundColor: blockColors(theme.colors).fill }} />;
    return <View accessibilityRole="progressbar" accessibilityLabel={label} style={{ flex: 1, paddingTop: 4, overflow: "hidden" }}>
      {late && Array.from({ length: 10 }, (_, at) => <View key={at} style={{ ...line, ...rowPlace(compact, compact ? ROW : 40), gap: 14, paddingHorizontal: 14, opacity: 1 - at * 0.09 }}>
        {bar(compact ? 32 : 18, compact ? 32 : 18)}<View style={{ flex: 1, gap: 7 }}>{bar(`${[62, 44, 71, 53][at % 4]}%`, 9)}{bar("28%", 7)}</View>
      </View>)}
    </View>;
  }
  return <Centered>{late && <>
    <ActivityIndicator size="large" color={ink(theme.colors)} />
    {!!label && <Text style={{ color: theme.colors.foregroundMuted, fontSize: type(theme).text, textAlign: "center" }}>{label}</Text>}
  </>}</Centered>;
}

/** A place with nothing to show: what is the matter, and what can be done about it. */
export function Empty({ theme, icon, title, detail, danger, whole, actions = [], children }: {
  theme: PluginTheme; icon: string; title: string; detail?: string; danger?: boolean; /** In place of all that a viewer would show, which has no ground of its own then: on white its buttons are white too. */ whole?: boolean; actions?: (false | { label: string; onPress(): unknown })[]; children?: ReactNode;
}) {
  const c = theme.colors, size = type(theme), paint = blockColors(c);
  return <Centered ground={whole ? paint.ground : undefined}>
    <View style={{ width: 72, height: 72, borderRadius: corner.pill, alignItems: "center", justifyContent: "center", backgroundColor: danger ? veil(c.statusDanger, 0.14) : paint.rest }}>
      <Icon name={icon} size={32} color={danger ? c.statusDanger : c.foregroundMuted} />
    </View>
    <Text style={{ maxWidth: 420, color: c.foreground, fontSize: size.title, fontWeight: "600", textAlign: "center" }}>{title}</Text>
    {!!detail && <Text style={{ maxWidth: 420, color: c.foregroundMuted, fontSize: size.text, textAlign: "center" }}>{detail}</Text>}
    {children}
    <View style={{ ...line, flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
      {actions.map(action => action && <Pressable key={action.label} accessibilityRole="button" onPress={() => void action.onPress()} hitSlop={REACH}
        style={state => ({ minHeight: TOUCH, justifyContent: "center", paddingHorizontal: 20, borderRadius: corner.pill, backgroundColor: state.pressed || hoveredOf(state) ? paint.over : paint.rest })}>
        <Text style={{ color: c.foreground, fontSize: size.text, fontWeight: "600" }}>{action.label}</Text>
      </Pressable>)}
    </View>
  </Centered>;
}
/** Of a longer message the first sentence is what one sees. A dot can also be in the name of a file, as in `1. Plan.xlsx`, so a word comes before it, or the end of a Korean sentence, and a capital after it. */
export function ErrorView({ theme, message, onRetry, actions = [], icon = "CircleAlert", children }: { theme: PluginTheme; message: string; onRetry?(): void; /** What else can be done. */ actions?: Parameters<typeof Empty>[0]["actions"]; icon?: string; children?: ReactNode }) {
  const [, title, detail] = /^(.+?(?:[다요]|[a-z]{2}[)'’]?))\.\s+([A-Z가-힣‘'].*)$/s.exec(message) ?? ["", message];
  return <Empty whole theme={theme} icon={icon} title={title} detail={detail} actions={[...actions, !!onRetry && { label: t("Retry"), onPress: onRetry }]}>{children}</Empty>;
}
