import type { PluginTheme } from "../../host/contract";
import { Modal } from "../../host/ui";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { ScrollView, Text, useWindowDimensions, View } from "react-native";
import { FILL, Layer } from "./layer";
import { blockColors, corner, drawer, hoveredOf, line, shade, toneOf, type, veil } from "./look";
import { Pressable } from "./press";
import { t } from "../../core/shared/words";

interface DialogProps { theme: PluginTheme; compact: boolean; title: string; close(): void; gap?: number; /** Something is typed in it. */ typing?: boolean; children: ReactNode }
/** What has to be answered: a question, or a name to type. On a phone it is a card at the lower edge, where the thumb is, as those of One UI; beside a pointer it is a dialog of Paseo. What is chosen from is in a `Sheet`. */
export function Dialog({ compact, ...props }: DialogProps) {
  const { title, close, gap = 14, children } = props;
  return compact ? <Popup {...props} /> : <Modal title={title} open onOpenChange={open => { if (!open) close(); }}>
    <Modal.Content contentContainerStyle={{ padding: 16, gap }}>{children}</Modal.Content>
  </Modal>;
}

/** Paseo has such windows only on a PC, so this is the phone's own. */
function Popup({ theme, title, close, gap = 14, typing, children }: Omit<DialogProps, "compact">) {
  const { colors } = theme, { height } = useWindowDimensions(), [there, setThere] = useState(!typing);
  // Android brings the keyboard only to a field of a window that is there already. Should it not tell, it is there by then.
  useEffect(() => { const timer = setTimeout(() => setThere(true), 350); return () => clearTimeout(timer); }, []);
  return <Layer name={t("Close window")} fade close={close} onShow={() => setThere(true)} ground={<View style={{ ...FILL, backgroundColor: shade(colors) }} />}>
    {/* What is typed in stands so high that no keyboard covers it. */}
    <View pointerEvents="box-none" style={{ flex: 1, justifyContent: typing ? "flex-start" : "flex-end", padding: 12, paddingBottom: drawer.below, paddingTop: typing ? Math.round(height * 0.14) : 24 }}>
      <View role="dialog" aria-modal aria-label={title} accessibilityViewIsModal style={{ alignSelf: "center", width: "100%", maxWidth: 420, maxHeight: "85%", borderRadius: corner.popup, overflow: "hidden", backgroundColor: colors.surface0 }}>
        <ScrollView style={{ flexGrow: 0 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap }}>
          <Text accessibilityRole="header" style={{ fontSize: type(theme).title, fontWeight: "600", color: colors.foreground }}>{title}</Text>
          {there && children}
        </ScrollView>
      </View>
    </View>
  </Layer>;
}

export interface Answer { label: string; /** `accent` for what the dialog is there for, `danger` for what takes something away. */ tone?: "accent" | "danger"; disabled?: boolean; onPress(): void }
/** What a dialog is answered with, at its lower end. On a phone they are words, as in One UI: side by side with a line between them, or three of them one below the other. Beside a pointer they are buttons at the right. */
export function Answers({ theme, compact = true, answers }: { theme: PluginTheme; compact?: boolean; answers: (false | undefined | Answer)[] }) {
  const c = theme.colors, paint = blockColors(c), shown = answers.filter(answer => !!answer), below = compact && shown.length > 2;
  if (compact) return <View style={{ flexDirection: below ? "column" : "row", alignItems: below ? undefined : "center" }}>
    {shown.map(({ label, tone, disabled, onPress }, at) => <Fragment key={label}>
      {at > 0 && !below && <View style={{ width: 1, height: 16, backgroundColor: veil(c.foreground, 0.16) }} />}
      <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={{ ...!below && { flex: 1 }, minHeight: 48, alignItems: "center", justifyContent: "center", paddingHorizontal: 8, borderRadius: corner.pill }}>
        <Text style={{ color: disabled ? veil(c.foreground, 0.38) : tone ? toneOf(c, tone) : c.foreground, fontSize: type(theme).title, fontWeight: "600", textAlign: "center" }}>{label}</Text>
      </Pressable>
    </Fragment>)}
  </View>;
  return <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
    {shown.map(({ label, tone, disabled, onPress }) => {
      const main = tone === "accent", danger = tone === "danger", color = disabled ? veil(c.foreground, 0.38) : main ? c.accentForeground : danger ? c.statusDanger : c.foreground;
      return <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
        style={state => ({ minHeight: 32, alignItems: "center", justifyContent: "center", paddingHorizontal: 16, paddingVertical: 4, borderRadius: corner.button,
          backgroundColor: disabled ? veil(c.foreground, 0.1) : main ? c.accent : danger ? veil(c.statusDanger, state.pressed || hoveredOf(state) ? 0.24 : 0.14) : state.pressed || hoveredOf(state) ? paint.over : paint.rest })}>
        <Text style={{ color, fontSize: type(theme, false).text, fontWeight: "600", textAlign: "center" }}>{label}</Text>
      </Pressable>;
    })}
  </View>;
}

/** A question with a button for each answer. */
export function Question({ theme, compact, title, text, close, answers }: { theme: PluginTheme; compact: boolean; title: string; text: string; close(): void; answers: Answer[] }) {
  return <Dialog {...{ theme, compact, title, close }}>
    <Text style={{ color: theme.colors.foreground, fontSize: type(theme, compact).text }}>{text}</Text>
    <Answers {...{ theme, compact, answers }} />
  </Dialog>;
}

/** What is known of one thing, to be read and copied: each value below its name, and beside it where there is room. */
export function Facts({ theme, compact = true, facts }: { theme: PluginTheme; compact?: boolean; facts: (false | undefined | [name: string, value: string])[] }) {
  const c = theme.colors, size = type(theme, compact);
  return <View>
    {facts.map(fact => fact && <View key={fact[0]} style={compact ? { gap: 2, paddingVertical: 8 } : { ...line, alignItems: "flex-start", gap: 10, paddingVertical: 5 }}>
      <Text style={{ width: compact ? undefined : 76, flexShrink: 0, color: c.foregroundMuted, fontSize: size.small }}>{fact[0]}</Text>
      <Text selectable style={{ ...!compact && { flex: 1 }, color: c.foreground, fontSize: size.text }}>{fact[1]}</Text>
    </View>)}
  </View>;
}
