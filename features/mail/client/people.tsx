import type { PluginTheme } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import { Icon, ScrollView, TextInput } from "../../../host/ui";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type NativeSyntheticEvent, type ScrollView as NativeScrollView, Text, type TextInput as NativeTextInput, type TextInputKeyPressEventData, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { type MailColleague, joinRecipients, mailPeopleRpc, type MailPerson, personName, splitRecipients } from "../shared";
import { blockColors, BlockRow, corner, line, type } from "../../../kit/design/look";
import { useSettled } from "../../../kit/use-settled";
import { holdsFocus, isWeb, keepsFocus, pasteLines, webStyle } from "../../../kit/web";
import { formRow, Initial } from "./ui";
import { t } from "../../../core/shared/words";

/** Only the address is kept and sent. Whose it is was told by the address book, or by the mail that is answered. */
const names = new Map<string, string>();
export const rememberNames = (people: MailPerson[]) => { for (const { name, address } of people) if (name && address) names.set(address.toLowerCase(), name); };
/** Also the name of `"Kim, Min" <c@d.com>`. */
const nameOf = (one: string) => {
  const [, name = names.get(one.toLowerCase()) ?? "", address = one] = /^\s*"?([^"<]+?)"?\s*<([^>]*)>$/.exec(one) ?? [];
  return personName({ name, address });
};

/**
 * Who a mail goes to: each as a pill that can be taken out, then what is being typed, and below it whom of the company that may mean.
 * `value` is the text a plain field would have, also of what is not finished yet, and is what will be sent.
 */
export function People({ theme, compact, host, label, value, onChange, disabled, placeholder, tall = 0, toTop, children }: {
  theme: PluginTheme; compact: boolean; host: string; label: string; value: string; onChange(value: string): void; disabled?: boolean; placeholder?: string;
  /** How much of the form is seen above a phone's keyboard, and what brings the line that begins at `y` up to its top. */
  tall?: number; toTop?(y: number): void; children?: ReactNode;
}) {
  const c = theme.colors, size = type(theme, compact), high = compact ? 36 : 26, [last, setLast] = useState(""), input = useRef<NativeTextInput>(null);
  /** The marked one of those offered, the text they were closed for, and the pill that shows its address. */
  const [at, setAt] = useState(0), [closed, setClosed] = useState(""), [opened, setOpened] = useState(""), [focused, setFocused] = useState(false);
  useEffect(() => pasteLines(input.current), []);
  // Not when the text came from elsewhere since, as a draft that is taken up again.
  const typed = last && (value === last || value.endsWith("; " + last)) ? last : "", people = splitRecipients(value.slice(0, value.length - typed.length));
  const set = (people: string[], typed: string) => { setLast(typed); setAt(0); setClosed(""); onChange([joinRecipients(people), typed].filter(Boolean).join("; ")); };
  const change = (text: string) => {
    const more = splitRecipients(text);
    // A comma in quotes belongs to the name, also while they are still open.
    if (more.length < 2 && !/[;,\n]/.test(text.replace(/"[^"\n]*("|$)/g, ""))) return set(people, text);
    const rest = /[;,\n]\s*$/.test(text) ? [] : more.splice(-1);
    set([...people, ...more], joinRecipients(rest));
  };
  /** A browser tells of a blur also when only its window is left. What is half typed then goes on later. */
  const onBlur = () => { if (holdsFocus(input.current)) return; setFocused(false); finish(); };
  const finish = () => { if (typed.trim()) set([...people, ...splitRecipients(typed)], ""); };

  const ask = useRpc(mailPeopleRpc), text = typed.trim().slice(0, 100), asked = useSettled(text, 100);
  const found = useQuery({
    queryKey: ["mail-people", host, asked], queryFn: () => ask({ text: asked }), enabled: !!asked, staleTime: 300_000, retry: false,
    // Those of the letters before stay until the next are there, but not under another name.
    placeholderData: (old, before) => asked && before?.queryKey[1] === host && String(before.queryKey[2])[0] === asked[0] ? old : undefined,
  });
  const has = new Set(people.map(one => one.toLowerCase())), open = !!text && text !== closed && !disabled;
  const said = found.data?.reason || !found.isPlaceholderData && asked === text && !text.includes("@") && found.data?.people.length === 0 && t("No matching people");
  const offers = open ? (found.data?.people ?? []).filter(one => !has.has(one.address.toLowerCase())).slice(0, compact ? undefined : 8) : [], mark = Math.min(at, offers.length - 1);
  const pick = (one: MailColleague) => { rememberNames([one]); set([...people, one.address], ""); };
  /** The marked one, unless it was offered for other letters. */
  const enter = () => { const one = asked === text && !found.isPlaceholderData && offers[mark]; if (one) pick(one); else finish(); return !!one; };
  const onKey = (event: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
    const { key, isComposing } = event.nativeEvent as TextInputKeyPressEventData & { isComposing?: boolean };
    const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
    // In an empty field the key takes up the one before it again, whose last letter a browser would then delete.
    if (key === "Backspace" && !typed && people.length) set(people.slice(0, -1), joinRecipients(people.slice(-1)));
    else if (!offers.length || isComposing) return;
    else if (step) setAt((mark + step + offers.length) % offers.length);
    else if (key === "Escape") setClosed(text);
    else if (key !== "Tab" || !enter()) return;
    event.preventDefault();
  };
  // A field nobody writes in takes no line of its own under the pills. A press beside it is meant for it.
  const idle = !focused && !typed && people.length > 0, room = typed || !people.length ? 88 : 2, start = size.text * 5;
  const rows = offers.map((one, index) => { const on = index === mark, muted = { color: on ? c.foreground : c.foregroundMuted, fontSize: size.small }; return <BlockRow key={one.address} {...{ colors: c, compact, on }} line={66}
    accessibilityLabel={`${one.name} ${one.address}`} aria-selected={on} onPress={() => pick(one)} {...isWeb && { onMouseMove: () => setAt(index) }}>
    <Initial theme={theme} name={one.name} size={compact ? 40 : 30} />
    {/* The address has a line to itself: it is what tells two people of one name apart. */}
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <View style={{ ...line, gap: 8 }}>
        <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: "70%", color: c.foreground, fontSize: size.name, fontWeight: "600" }}>{one.name}</Text>
        {!!one.about && <Text numberOfLines={1} style={{ flex: 1, ...muted }}>{one.about}</Text>}
      </View>
      <Text numberOfLines={1} style={muted}>{one.address}</Text>
    </View>
    {one.group && <Icon name="Users" size={16} color={muted.color} />}
  </BlockRow>; });
  // On a phone the field goes to the top and those offered fill what the keyboard leaves, to be scrolled while the letters go on.
  const spot = useRef(0), list = useRef<NativeScrollView>(null), [own, setOwn] = useState(0), offering = compact && offers.length > 0;
  useEffect(() => { if (offering) toTop?.(spot.current); }, [offering]);
  useEffect(() => list.current?.scrollTo({ y: 0, animated: false }), [asked]);
  // `zIndex` is for the list that hangs over the form on a PC. Android nests its views anew when it comes or goes, and the field loses the keyboard.
  return <View onLayout={({ nativeEvent: { layout } }) => { spot.current = layout.y; }} style={{ ...formRow(theme, compact, focused), zIndex: !compact && offers.length ? 10 : undefined }}>
    <Pressable accessible={false} tabIndex={-1} disabled={disabled} onPress={() => input.current?.focus()} onLayout={({ nativeEvent: { layout } }) => setOwn(Math.round(layout.height))} style={{ ...line, alignItems: "flex-start", gap: 8, paddingLeft: 14, paddingRight: children ? 0 : 14 }}>
      <View style={{ width: start, minHeight: high + (compact ? 12 : 10), justifyContent: "center" }}><Text style={{ color: c.foregroundMuted, fontSize: size.text }}>{label}</Text></View>
      <View style={{ ...line, flex: 1, minWidth: 0, flexWrap: "wrap", columnGap: 6 }}>
        {people.map((one, index) => <View key={index + one} style={{ ...line, height: high, marginVertical: compact ? 6 : 5, maxWidth: "100%", paddingLeft: 12, borderRadius: corner.pill, backgroundColor: blockColors(c).fill }}>
          {/* Two people can have one name. */}
          <Text numberOfLines={1} onPress={() => setOpened(opened === one ? "" : one)} style={{ flexShrink: 1, color: c.foreground, fontSize: size.text }}>{opened === one ? one : nameOf(one)}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t("Remove {1} from {0}", label, nameOf(one))} disabled={disabled} onPress={() => set(people.filter((_, at) => at !== index), typed)}
            hitSlop={{ top: 6, bottom: 6, right: 6 }} style={{ width: high, height: high, alignItems: "center", justifyContent: "center" }}><Icon name="X" size={compact ? 14 : 12} color={c.foregroundMuted} /></Pressable>
        </View>)}
        <TextInput ref={input} accessibilityLabel={label} value={typed} onChangeText={change} onFocus={() => setFocused(true)} onBlur={onBlur} onSubmitEditing={enter} blurOnSubmit={false} editable={!disabled} onKeyPress={onKey}
          placeholder={people.length ? undefined : placeholder} placeholderTextColor={c.foregroundMuted} autoCapitalize="none" autoCorrect={false} keyboardType="email-address"
          style={{ ...idle ? { position: "absolute", right: 0, bottom: 0, width: 1 } : { flexGrow: 1, flexBasis: room, minWidth: room }, minHeight: high + (compact ? 12 : 10), color: c.foreground, fontSize: size.name, paddingVertical: compact ? 12 : 6, ...webStyle({ outlineWidth: 0, outlineStyle: "none" }) }} />
      </View>
      {children}
    </Pressable>
    {open && !!said && <Text style={{ paddingHorizontal: 14, paddingBottom: 10, color: c.foregroundMuted, fontSize: size.small }}>{said}</Text>}
    {/* A press must not take the focus from the field first, which would end what is typed. On a phone they push down what is below, or would not feel a touch there.
        Only a pointer that moves marks one: where it rests when they come up says nothing. */}
    {offers.length > 0 && <View {...keepsFocus} style={compact ? {} :
      { position: "absolute", top: "100%", left: start + 12, width: 400, maxWidth: "80%", padding: 4, borderWidth: 1, borderColor: c.border, borderRadius: corner.card, backgroundColor: c.surface1, ...webStyle({ boxShadow: "0 8px 24px rgba(0,0,0,.28)" }) }}>
      {compact ? <ScrollView ref={list} nestedScrollEnabled keyboardShouldPersistTaps="always" style={{ maxHeight: Math.max(size.name * 13, tall - own - 16) }}>{rows}</ScrollView> : rows}
    </View>}
  </View>;
}
