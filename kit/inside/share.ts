import { Platform } from "react-native";
import { looked } from "./tree";
import { t } from "../../core/shared/words";

type Does<Given extends unknown[]> = (...given: [...Given, how: object]) => Promise<unknown>;
interface Modules {
  ExponentFileSystem?: { cacheDirectory: string; deleteAsync: Does<[at: string]>; makeDirectoryAsync: Does<[at: string]>; writeAsStringAsync: Does<[at: string, data: string]> };
  ExpoSharing?: { shareAsync: Does<[at: string]> };
}
const modules = () => (globalThis as { expo?: { modules?: Modules } }).expo?.modules ?? {};

/** Whether this phone can hand a file to its other apps. The app has what Paseo's own download does it with, which a plugin has no way to ask for. */
export function canShare() {
  if (Platform.OS !== "android") return false;
  const { ExponentFileSystem: files, ExpoSharing: sharing } = modules(), can = !!files?.cacheDirectory && !!sharing;
  looked(t("Share"), can);
  return can;
}

/** How many are on their way, how many there were, and what clears those away that are not. */
let going = 0, count = 0, cleared: Promise<unknown> | undefined;
/** Keeps a copy on the phone, of which `next` gives one piece after the other in base64 and then nothing, and opens Android's list of apps for it. */
export async function shareCopy(name: string, next: () => Promise<string | undefined>) {
  const files = modules().ExponentFileSystem!, all = files.cacheDirectory + "paseo-office-share/", folder = `${all}${++count}/`, copy = folder + encodeURIComponent(name);
  // Those before have long been taken by the apps they were for.
  if (!going++) cleared = files.deleteAsync(all, { idempotent: true });
  try {
    await cleared;
    await files.makeDirectoryAsync(folder, { intermediates: true });
    for (let append = false, data = await next(); data !== undefined; append = true, data = await next()) {
      await files.writeAsStringAsync(copy, data, { encoding: "base64", append }).catch(() => { throw Error(t("Couldn't save file to phone. Check available storage.")); });
    }
    // Android has room for one of them at a time.
    await modules().ExpoSharing!.shareAsync(copy, { dialogTitle: name }).catch(() => { throw Error(t("Couldn't open the share sheet. Close any open share sheet or restart Paseo.")); });
  } finally { going--; }
}
