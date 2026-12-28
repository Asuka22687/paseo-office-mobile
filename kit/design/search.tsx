import type { PluginTheme } from "../../host/contract";
import { Icon, Shortcut, TextInput } from "../../host/ui";
import { type RefObject, useEffect, useRef, useState } from "react";
import { type TextInput as NativeTextInput, View, type ViewStyle } from "react-native";
import { blockColors, corner, line, REACH, TOUCH, type } from "./look";
import { contextMenuProps } from "./menu-state";
import { nativeColors } from "./native";
import { Pressable } from "./press";
import { IconButton } from "./ui";
import { pasteLines, webStyle } from "../web";
import { t } from "../../core/shared/words";

/** Whether a field has the focus. A tap on a word below it takes the focus first, so the end of it is felt a little later. */
export function useFocused(): [boolean, (focused: boolean) => void] {
  const [focused, set] = useState(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  return [focused, next => {
    clearTimeout(timer.current);
    if (next) set(true); else timer.current = setTimeout(() => set(false), 250);
  }];
}

/** What is looked for in a page. On a phone the field is only there while it is used: from `begin` to `end`. */
export function useSearch(first = "") {
  const [text, set] = useState(first), [begun, setBegun] = useState(!!first), [focused, onFocused] = useFocused();
  return { text, set, open: begun || !!text, focused, onFocused, begin: () => setBegun(true), end: () => { set(""); setBegun(false); } };
}

/** The one field that something is looked for in, on all pages and in all windows: a gray pill. */
export function SearchBox({ theme, compact = true, value, onChangeText, label, hint = label, onSubmit, onFocused, onClose, onDown, field, action, style, ...rest }: {
  theme: PluginTheme; compact?: boolean; value: string; onChangeText(text: string): void; label: string; /** What stands in it while it is empty, where that is not the label. */ hint?: string; autoFocus?: boolean; editable?: boolean;
  onSubmit?(): void; onFocused?(focused: boolean): void; /** Given where the field is only there while it is used. */ onClose?(): void; /** Leaves it for what stands below. */ onDown?(): void;
  field?: RefObject<NativeTextInput | null>; /** The shortcut that leads to it. */ action?: string; style?: ViewStyle;
}) {
  const own = useRef<NativeTextInput>(null), input = field ?? own, size = type(theme, compact), colors = nativeColors(theme), [hovered, setHovered] = useState(false), [focused, setFocused] = useState(false);
  const focus = (on: boolean) => { setFocused(on); onFocused?.(on); };
  // Several lines can be pasted into it. A phone does not tell of a field that is taken away with the focus in it.
  useEffect(() => { pasteLines(input.current); return () => onFocused?.(false); }, []);
  return <Pressable still accessible={false} tabIndex={-1} onPress={() => input.current?.focus()} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)} {...contextMenuProps(() => {})}
    style={{ ...line, flex: 1, minWidth: 0, gap: 8, minHeight: compact ? TOUCH : 28, paddingLeft: compact ? 16 : 10, borderRadius: corner.pill, borderWidth: 1, borderColor: compact ? "transparent" : focused ? colors.borderFocus : hovered ? colors.borderAccent : "transparent",
      backgroundColor: blockColors(theme.colors).rest, ...webStyle({ cursor: "text" }), ...focused && !compact && webStyle({ outlineColor: colors.accent, outlineWidth: 2, outlineOffset: 1, outlineStyle: "solid" }), ...style }}>
    <Icon name="Search" size={compact ? 18 : 14} color={colors.foregroundMuted} />
    <TextInput ref={input} {...rest} accessibilityLabel={label} value={value} onChangeText={onChangeText} onSubmitEditing={onSubmit} onFocus={() => focus(true)} onBlur={() => focus(false)}
      onKeyPress={({ nativeEvent: { key } }) => { if (key === "Escape" && value) onChangeText(""); else if (key === "ArrowDown") onDown?.(); }}
      placeholder={hint} placeholderTextColor={colors.foregroundMuted} returnKeyType="search" autoCapitalize="none" autoCorrect={false}
      style={{ flex: 1, minWidth: 0, padding: 0, minHeight: compact ? TOUCH - 2 : undefined, fontSize: compact ? size.name : size.text, color: colors.foreground, ...webStyle({ outlineWidth: 0, outlineStyle: "none" }) }} />
    {!!action && !value && !focused && <Shortcut action={action} />}
    {value || onClose ? compact ? <IconButton theme={theme} compact icon="X" label={value ? t("Clear search") : t("Close search")} onPress={() => value ? onChangeText("") : onClose!()} /> :
      <Pressable accessibilityRole="button" accessibilityLabel={t("Clear search")} onPress={() => value ? onChangeText("") : onClose!()} hitSlop={REACH} style={{ width: 26, height: 26, alignItems: "center", justifyContent: "center", borderRadius: corner.pill }}>
        <Icon name="X" size={13} color={colors.foregroundMuted} />
      </Pressable> : <View style={{ width: 8 }} />}
  </Pressable>;
}
