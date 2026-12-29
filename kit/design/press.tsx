import type { Ref } from "react";
import { Pressable as Bare, type PressableProps, type PressableStateCallbackType, type View, type ViewStyle } from "react-native";
import { isAndroid } from "../os";
import { buzz } from "../inside/haptics";
import { feels, WAVE } from "./tokens";

const PHONE = isAndroid, RIPPLE = { color: WAVE, foreground: true };
/** What a finger feels, and nowhere else is it said how strong: `feels` in tokens.ts. */
export const feel = (what: keyof typeof feels) => { const style = feels[what]; if (style) buzz(style); };

type Look = ViewStyle | false | undefined;
/** `still` is for what is no button to look at, as the ground behind a menu: pressing it shows nothing. */
export type PressProps = Omit<PressableProps, "style"> & { ref?: Ref<View>; still?: boolean; style?: Look | ((state: PressableStateCallbackType) => Look) };

/**
 * Whatever is pressed, on all screens. On a phone a wave says that it was, within its corners, and a long press is felt once it has taken hold;
 * beside a pointer `style` shows it by its color. Screens do not use the one of React Native.
 */
export function Pressable({ still, style, onLongPress, ...press }: PressProps) {
  // Paseo waits as long: a list that is scrolled takes the finger before then, and no row lights up for it.
  const wave = PHONE && !still && { android_ripple: RIPPLE, unstable_pressDelay: 100 }, own = typeof style === "function" ? style : () => style;
  return <Bare {...press} {...wave} onLongPress={onLongPress && (event => { feel("hold"); onLongPress(event); })}
    // Android draws the wave in a rectangle, unless the view cuts off what is outside of its corners. `borderWidth`: React Native 0.86 draws nothing at all
    // in such a view once a border was taken away from it (facebook/react-native#57789, and so has Paseo it).
    style={wave ? state => ({ borderWidth: 0, ...own({ ...state, pressed: false }) || undefined, overflow: "hidden" }) : style as PressableProps["style"]} />;
}
