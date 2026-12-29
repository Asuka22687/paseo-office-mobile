import type { PluginTheme } from "../../host/contract";
import { Icon, Shortcut } from "../../host/ui";
import { Fragment, useState } from "react";
import { Text, View } from "react-native";
import { Drop } from "./drop";
import { type MenuItem, type MenuState, type Pressed, under } from "./menu-state";
import { type NativeColors, nativeColors } from "./native";
import { Count, Dots, ink, line, type, veil } from "./look";
import { Pressable } from "./press";
import { isDesk, isWeb } from "../os";
import { belowFocus, webStyle } from "../web";
import { t } from "../../core/shared/words";

/** The line under the pointer is the one the keys are at. Chrome tells of a pointer that rests where the menu opens, so only one that moves counts. */
type Line = { currentTarget: { focus?(options: object): void; blur?(): void } };
const FOLLOW = isWeb && { onMouseMove: ({ currentTarget }: Line) => currentTarget.focus?.({ preventScroll: true }), onMouseLeave: ({ currentTarget }: Line) => currentTarget.blur?.() };

/**
 * What can be done with something, in groups: the usual first and what deletes apart at the end. On a phone it is words alone, as in One UI, over the
 * button that was pressed for it. The menu of a row, which has no button, opens where the finger or the pointer is.
 */
export function ContextMenu({ menu, compact, colors, onClose }: { menu: MenuState; compact: boolean; colors: NativeColors; onClose(): void }) {
  const groups = menu.groups.filter(group => group.length > 0), { theme } = colors, size = type(theme, compact);
  const press = (item: MenuItem) => ({ accessibilityRole: "menuitem", "aria-selected": item.on, disabled: item.disabled, onPress: () => { onClose(); item.onSelect(); } }) as const;
  const tint = ({ danger, on, icon }: MenuItem) => danger ? colors.statusDanger : on || icon === "Check" ? ink(colors) : colors.foregroundMuted;
  const faded = ({ disabled }: MenuItem) => ({ opacity: disabled ? 0.45 : 1 });
  const about = (item: MenuItem) => <>
    {!!item.note && <Text numberOfLines={1} style={{ fontSize: size.small, color: colors.foregroundMuted }}>{item.note}</Text>}
    {!!item.count && <Count theme={theme} count={item.count} />}
    {item.on && <Icon name="Check" size={compact ? 18 : 14} color={ink(colors)} />}
  </>;
  const spoken = (item: MenuItem) => [item.label, item.note, item.count && t("{0} needing attention", item.count)].filter(Boolean).join(", ");
  const words = groups.map((group, index) => <Fragment key={index}>
    {index > 0 && <Dots colors={colors} />}
    {group.map(item => <Pressable key={item.id} {...press(item)} accessibilityLabel={spoken(item)} style={{ ...line, gap: 16, minHeight: 48, paddingHorizontal: 24, ...faded(item) }}>
      <Text numberOfLines={1} ellipsizeMode="middle" style={{ flexGrow: 1, flexShrink: 1, fontSize: size.title, fontWeight: item.on ? "600" : "400", color: item.danger ? colors.statusDanger : item.on ? ink(colors) : colors.foreground }}>{item.label}</Text>
      {about(item)}
    </Pressable>)}
  </Fragment>);
  const keyed = !menu.pageX && !menu.pageY, [focused] = useState(belowFocus), { pageX, pageY } = keyed && focused || menu, point = { left: pageX, top: pageY, width: 0, height: 0 };
  if (compact) return <Drop theme={theme} compact name={menu.title} at={menu.box ?? point} close={onClose}>{words}</Drop>;
  return <Drop theme={theme} compact={false} name={menu.title} at={!keyed && menu.box || point} keyed={keyed} close={onClose}>
    {groups.map((group, index) => <Fragment key={index}>
      {index > 0 && <View style={{ height: 1, marginVertical: 4, marginHorizontal: 8, backgroundColor: colors.borderAccent }} />}
      {group.map(item => <Pressable key={item.id} {...press(item)} {...!item.disabled && FOLLOW} {...isDesk && !item.disabled && { hoverStyle: { backgroundColor: veil(colors.foreground, 0.08) } }} style={state => ({ ...line, gap: 8, minHeight: 28, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, ...faded(item),
        backgroundColor: state.pressed || (state as { focused?: boolean }).focused ? veil(colors.foreground, 0.08) : "transparent", ...webStyle({ outlineStyle: "none" }) })}>
        <View style={{ width: 16, alignItems: "center" }}><Icon name={item.icon} size={14} color={tint(item)} /></View>
        <Text numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, fontSize: size.text, color: item.danger ? colors.statusDanger : colors.foreground }}>{item.label}</Text>
        {about(item)}
        {item.action ? <Shortcut action={item.action} /> : !!item.keys && <Text style={{ fontSize: size.small, color: colors.foregroundMuted }}>{item.keys}</Text>}
      </Pressable>)}
    </Fragment>)}
  </Drop>;
}

/** The menu of a page. `open` it from the press of a button, or from a place that `under` told of before; `view` is drawn as the last thing in the page. `closed` is told once it is gone. */
export function useMenu(theme: PluginTheme, compact: boolean, closed?: () => void) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const open = (title: string, at: Pressed | Omit<MenuState, "title" | "groups">, groups: (MenuItem | false | null | undefined)[][]) =>
    setMenu({ title, ..."nativeEvent" in at ? under(at) : at, groups: groups.map(group => group.filter(item => !!item)).filter(group => group.length) });
  return { shown: !!menu, open, view: menu && <ContextMenu menu={menu} compact={compact} colors={nativeColors(theme)} onClose={() => { setMenu(null); closed?.(); }} /> };
}
