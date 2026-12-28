import type { PluginTheme } from "../../host/contract";
import type { PluginScreenProps } from "../../host/client";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Platform, StatusBar, View } from "react-native";
import { type Fiber, looked } from "./tree";
import { t } from "../../core/shared/words";

const HOST = 5;
type Fabric = { setNativeProps?(node: unknown, props: object): void };

const has = (fiber: Fiber | null, testID: string): boolean => {
  for (let next = fiber; next; next = next.sibling) if (next.memoizedProps?.testID === testID || has(next.child, testID)) return true;
  return false;
};
function views(fiber: Fiber | null, out: unknown[] = []): unknown[] {
  if (!fiber) return out;
  if (fiber.tag === HOST) { if (fiber.stateNode?.node) out.push(fiber.stateNode.node); return out; }
  for (let next = fiber.child; next; next = next.sibling) views(next, out);
  return out;
}

/** The title bar Paseo draws above a plugin's screen, found from a view inside that screen. */
function barOf(view: unknown): Fiber | undefined {
  if (!view || typeof view !== "object") return;
  let fiber = Reflect.ownKeys(view).map(key => (view as Record<PropertyKey, unknown>)[key]).find((value): value is Fiber =>
    !!value && typeof value === "object" && "memoizedProps" in value && "return" in value) ?? null;
  while (fiber && fiber.memoizedProps?.testID !== "plugin-surface-body") fiber = fiber.return;
  while (fiber?.return?.memoizedProps?.testID === "plugin-surface-body") fiber = fiber.return;
  const bar = fiber?.return?.child;
  // Anything but the known arrangement is left as it is.
  if (!bar || bar === fiber || !(bar.memoizedProps?.testID === "plugin-surface-title" || has(bar.child, "plugin-surface-title"))) return;
  return bar;
}
export const titleBar = (view: unknown) => views(barOf(view) ?? null);
/** What the arrow in that bar does: closes the screen, however far one went inside it. */
export function closer(view: unknown): (() => void) | undefined {
  for (let part = barOf(view) ?? null; part && part.tag !== HOST; part = part.child) {
    const close = part.memoizedProps?.onBack;
    if (typeof close === "function") return () => void close();
  }
}

/**
 * Gives a page the whole phone. Paseo has no setting for this, so its title bar is taken out of the layout; should a
 * later Paseo be built differently, the bar just stays. Only Android. The page gets what the bar's arrow did, for an arrow of
 * its own: Android's back button first goes through every folder and search one has been to.
 */
export function FullScreen({ layout, theme, children }: { layout: PluginScreenProps["layout"]; theme: PluginTheme; children(leave?: () => void): ReactNode }) {
  const box = useRef<View>(null), [whole, setWhole] = useState(false), [leave, setLeave] = useState<() => void>();
  useLayoutEffect(() => {
    if (Platform.OS !== "android" || !layout.compact) return;
    try {
      const fabric = (globalThis as { nativeFabricUIManager?: Fabric }).nativeFabricUIManager, found = titleBar(box.current);
      looked(t("Header gestures"), !!found.length);
      if (!fabric?.setNativeProps || !found.length) return;
      const draw = (display: "none" | "flex") => { for (const node of found) fabric.setNativeProps!(node, { display }); };
      draw("none");
      setWhole(true);
      // Looked up anew when pressed, as Paseo may have drawn its bar again.
      if (closer(box.current)) setLeave(() => () => closer(box.current)?.());
      // Paseo keeps its bar over what it puts in the place of this page, such as its question after an update.
      return () => { try { draw("flex"); } catch { /* It is gone as well. */ } };
    } catch { /* The bar stays. */ }
  }, [layout.compact]);
  // Turned on its side the phone has another bar of Paseo, which stays and is below the clock already. The way out stays too: the remote screen ends by it.
  return <View ref={box} collapsable={false} style={{ flex: 1, backgroundColor: theme.colors.surface0, paddingTop: whole && layout.compact ? StatusBar.currentHeight ?? 0 : 0 }}>{children(leave)}</View>;
}
