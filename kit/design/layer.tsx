import type { ReactNode } from "react";
import { Modal as Window } from "react-native";
import { useInFront } from "../back";
import { Pressable } from "./press";

export const FILL = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;
/**
 * What opens over a page of a phone stands in here, and in nothing else: a menu, a question, the places to go to. It lies over the whole screen, Paseo's
 * own bars too, wherever in a page it is drawn. A place on the page is the same place in here, as Paseo draws from edge to edge. Going back and
 * pressing beside it `close` it. While another screen is in front, as the chat that a notification leads to, it is not there. `ground` is what dims the page, `fade` lets all of it come slowly.
 */
export const Layer = ({ name, close, ground, fade, onShow, children }: { name: string; close(): void; ground?: ReactNode; fade?: boolean; onShow?(): void; children: ReactNode }) => useInFront() &&
  <Window visible transparent animationType={fade ? "fade" : "none"} statusBarTranslucent navigationBarTranslucent onShow={onShow} onRequestClose={close}>
    {ground}
    <Pressable still accessibilityLabel={name} style={FILL} onPress={close} />
    {children}
  </Window>;
