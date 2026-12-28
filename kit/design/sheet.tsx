import { type ReactNode, useMemo, useState } from "react";
import { type LayoutChangeEvent, Text, useWindowDimensions, View } from "react-native";
import type { PluginTheme } from "../../host/contract";
import { Modal } from "../../host/ui";
import { BottomEdge, SheetContent } from "../inside/sheet";
import { blockOf, type } from "./look";

/** What Paseo draws at the top of a sheet to pull it by. */
const HANDLE = 24;
/** So much of the screen a sheet takes at most. One that needs more is as Paseo makes it: at two thirds first, and it can be pulled up to here. */
const MOST = 0.9;

/**
 * Something to choose from: a menu, folders, the values of a column. On a phone it comes up from below, as high as what is in it and no
 * higher; beside a pointer it is a dialog of Paseo. What is asked or typed is in a `Dialog` instead. `height` is for what scrolls by
 * itself: how high all of it would be, or Infinity where that is not known or changes, as with folders one goes through.
 */
export function Sheet({ theme, compact, title, open = true, close, height, gap = blockOf(compact).apart, children }: {
  theme: PluginTheme; compact: boolean; title: string; open?: boolean; close(): void; height?: number; gap?: number; children: ReactNode;
}) {
  const window = useWindowDimensions(), [own, setOwn] = useState<number | null>(null), [below, setBelow] = useState(0), list = height !== undefined, { edge, apart } = blockOf(compact);
  // Until it is known how high it is, it begins low and goes on rising.
  const need = Math.ceil(HANDLE + (own ?? (list ? 48 : 176)) + (height ?? 0) + below), fits = need <= window.height * MOST;
  // What is searched in needs room beside the keyboard.
  const heights = useMemo(() => fits ? list ? [need, `${MOST * 100}%`] : [need] : undefined, [fits, list, need]);
  const measure = ({ nativeEvent: { layout } }: LayoutChangeEvent) => setOwn(layout.height), change = (open: boolean) => { if (!open) close(); };
  if (!compact) return <Modal title={title} open={open} onOpenChange={change}>
    <Modal.Content scrollable={!list} contentContainerStyle={{ padding: 0, paddingVertical: apart, gap, ...list && { height: Math.min(height + apart * 2, Math.max(360, Math.min(640, window.height * 0.72))) } }}>{children}</Modal.Content>
  </Modal>;
  const head = <Text accessibilityRole="header" numberOfLines={2} ellipsizeMode="middle" style={{ paddingHorizontal: edge + 14, paddingTop: 4, paddingBottom: Math.max(0, 14 - gap), fontSize: type(theme).title, fontWeight: "600", color: theme.colors.foreground }}>{title}</Text>;
  return <>
    <BottomEdge found={setBelow} />
    <Modal title={title} open={open} onOpenChange={change}>
      <SheetContent heights={heights} scrollable={!list} contentContainerStyle={{ padding: 0, gap: 0 }}>{bare => list
        ? <><View onLayout={measure} style={{ paddingBottom: gap }}>{bare && head}</View><View style={{ flex: 1, minHeight: 0, gap, paddingBottom: apart }}>{children}</View></>
        : <View onLayout={measure} style={{ gap, paddingBottom: apart + 6 }}>{bare && head}{children}</View>}</SheetContent>
    </Modal>
  </>;
}
