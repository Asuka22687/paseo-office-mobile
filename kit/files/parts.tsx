import { Icon, ScrollView } from "../../host/ui";
import { Fragment, type ReactNode, type RefObject, useMemo, useRef, useState } from "react";
import { ActivityIndicator, type GestureResponderEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView as NativeScrollView,
  Text, View, type ViewStyle } from "react-native";
import { Pressable, type PressProps } from "../design/press";
import { blockColors, corner, hoveredOf, ink, lifted, line, raised, TOUCH, type } from "../design/look";
import { SwipeGuard } from "../inside/swipe-guard";
import { tip, webStyle } from "../web";
import { contextMenuProps } from "../design/menu-state";
import { breadcrumbSegments } from "./model";
import type { NativeColors } from "../design/native";
import { t } from "../../core/shared/words";

export const horizontal = line;

/** Text that a long press or a drag on the web does not mark. */
export const unmarked = webStyle({ userSelect: "none" });

/** A button that shows when it is pointed at or pressed. Held or right-clicked it opens its menu. */
export function Press({ label, tint, active, style, onMenu, ...rest }: Omit<PressProps, "style"> & {
  label?: string; tint?: string; active?: boolean; style?: ViewStyle; onMenu?(x: number, y: number): void;
}) {
  const menu = ({ nativeEvent: { pageX, pageY } }: { nativeEvent: { pageX: number; pageY: number } }) => onMenu!(pageX, pageY);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} {...rest}
    {...onMenu && { onLongPress: menu, ...contextMenuProps(event => { event.preventDefault(); menu(event); }) }}
    style={state => ({ ...style, ...(active || state.pressed || hoveredOf(state)) && { backgroundColor: tint } })} />;
}

/** A button of a window with a pointer. Phones have `IconButton` and `Pill`. */
export function NavButton({ icon, label, disabled, colors, onPress, onMenu }: {
  icon: string; label: string; disabled?: boolean; colors: NativeColors; onPress(): void; onMenu?(x: number, y: number): void;
}) {
  return <Press label={label} disabled={disabled} onPress={onPress} onMenu={onMenu} tint={blockColors(colors).over}
    style={{ ...horizontal, gap: 5, height: 28, maxWidth: 160, paddingHorizontal: 8, borderRadius: corner.button, opacity: disabled ? 0.45 : 1 }}>
    <Icon name={icon} size={14} color={colors.foregroundMuted} />
    <Text numberOfLines={1} style={{ fontSize: type(colors.theme, false).small, color: colors.foregroundMuted, flexShrink: 1, ...unmarked }}>{label}</Text>
  </Press>;
}

/**
 * Pills in a row that scrolls sideways. While a finger brings a scrolled row back, Paseo does not take the push to the
 * right for its sidebar; anywhere else, and in a row that is at its beginning, it does.
 */
export function PillRow({ children, row, gap = 8, onSize }: { children: ReactNode; row?: RefObject<NativeScrollView | null>; gap?: number; onSize?(): void }) {
  const at = useRef(0), [held, setHeld] = useState(false), release = () => setHeld(false);
  return <View onTouchStart={() => setHeld(at.current > 4)} onTouchEnd={release} onTouchCancel={release}>
    <SwipeGuard active={held} />
    <ScrollView ref={row} onContentSizeChange={onSize} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" scrollEventThrottle={32}
      onScroll={({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => { at.current = nativeEvent.contentOffset.x; }}
      style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ alignItems: "center", gap, paddingHorizontal: 12, paddingVertical: gap ? 6 : 0 }}>
      {children}
    </ScrollView>
  </View>;
}

export function Breadcrumbs({ root, home, windows, colors, compact, onOpen, onMenu }: {
  compact?: boolean; root: string; home: string | undefined; windows: boolean; colors: NativeColors; onOpen(path: string): void; onMenu?(path: string, pageX: number, pageY: number): void;
}) {
  const segments = useMemo(() => breadcrumbSegments(root, home, windows), [root, home, windows]);
  const scroller = useRef<NativeScrollView>(null), end = () => scroller.current?.scrollToEnd({ animated: false });
  // A phone has it as Samsung's My Files does: a bar of its own, with a house for where it all begins. It says where one is, and no title does.
  if (compact) return <View style={{ flex: 1, minWidth: 0, height: TOUCH, ...lifted, borderRadius: corner.pill, overflow: "hidden", backgroundColor: raised(colors) }}>
    <PillRow row={scroller} gap={0} onSize={end}>
      {segments.map(({ path, label }, index) => {
        const here = index === segments.length - 1, first = windows && !index;
        return <Fragment key={path}>
          {index > 0 && <Icon name="ChevronRight" size={16} color={colors.foregroundMuted} />}
          <Pressable accessibilityRole="button" accessibilityLabel={here ? t("Current folder {0}", label) : t("Go to {0}", label)} aria-selected={here} onPress={() => onOpen(path)} style={{ ...horizontal, gap: 6, height: TOUCH, minWidth: 32, justifyContent: "center", paddingHorizontal: 6, borderRadius: corner.button }}>
            {first && <Icon name="House" size={18} color={here ? ink(colors) : colors.foregroundMuted} />}
            {(here || !first) && <Text numberOfLines={1} style={{ maxWidth: 220, fontSize: type(colors.theme).name, fontWeight: here ? "600" : "400", color: here ? ink(colors) : colors.foregroundMuted }}>{label}</Text>}
          </Pressable>
        </Fragment>;
      })}
    </PillRow>
  </View>;
  // Keep the current folder in view when the path is wider than the panel.
  return <ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false} onContentSizeChange={end}
    style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ alignItems: "center", paddingHorizontal: 4 }}>
    {segments.map(({ path, label }, index) => <Fragment key={path}>
      {index > 0 && <Icon name="ChevronRight" size={12} color={colors.foregroundExtraMuted} />}
      <Press label={path} tint={colors.surfaceSidebarHover} onPress={() => onOpen(path)} onMenu={onMenu && ((x, y) => onMenu(path, x, y))}
        style={{ height: 22, alignItems: "center", paddingHorizontal: 4, borderRadius: 4, justifyContent: "center" }}>
        <Text numberOfLines={1} style={{ fontSize: type(colors.theme, false).small, color: index === segments.length - 1 ? colors.foreground : colors.foregroundMuted, ...unmarked }}>{label}</Text>
      </Press>
    </Fragment>)}
  </ScrollView>;
}

export function ToolbarButton({ icon, label, disabled, on, colors, onPress }: {
  /** null shows a spinner. */
  icon: string | null;
  label: string; disabled?: boolean; /** It is what holds now. */ on?: boolean; colors: NativeColors; onPress(event: GestureResponderEvent): void;
}) {
  return <Press {...tip(label)} label={label} disabled={disabled} onPress={onPress}
    tint={colors.interactionHighlight} aria-selected={on} style={{ width: 28, height: 28, borderRadius: 6, alignItems: "center", justifyContent: "center", flexShrink: 0, opacity: disabled ? 0.4 : 1, backgroundColor: on ? blockColors(colors).on : undefined }}>
    {icon ? <Icon name={icon} size={16} color={on ? ink(colors) : colors.foregroundMuted} /> : <Spinner color={colors.foregroundMuted} />}
  </Press>;
}
export const Spinner = ({ color }: { color: string }) => <View style={{ transform: [{ scale: 0.7 }] }}><ActivityIndicator size="small" color={color} /></View>;
