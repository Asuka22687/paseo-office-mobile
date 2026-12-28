import { Platform } from "react-native";
import { looked } from "./tree";
import { t } from "../../core/shared/words";

type Haptics = { impactAsync?(style: string): Promise<unknown> };

/** Lets a finger feel something, as Paseo's own lists do. The app has a module for it, which a plugin has no way to ask for. */
export function buzz(style: "light" | "medium" | "heavy") {
  if (Platform.OS !== "android") return;
  const haptics = (globalThis as { expo?: { modules?: { ExpoHaptics?: Haptics } } }).expo?.modules?.ExpoHaptics;
  looked(t("Haptics"), !!haptics?.impactAsync);
  void haptics?.impactAsync?.(style)?.catch?.(() => {});
}
