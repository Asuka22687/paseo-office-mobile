import { isWeb } from "../os";
import { canCopyPng, copyPng } from "../web";
import { looked } from "./tree";
import { t } from "../../core/shared/words";

type Clipboard = { setImageAsync?(png: string): Promise<unknown> };
const clipboard = () => (globalThis as { expo?: { modules?: { ExpoClipboard?: Clipboard } } }).expo?.modules?.ExpoClipboard;

/** Whether a picture can go on the clipboard. The app of a phone has a module that does it, of which a plugin is only given the part for text. */
export function canCopyPicture() {
  if (isWeb) return canCopyPng();
  const can = !!clipboard()?.setImageAsync;
  looked(t("Copying pictures"), can);
  return can;
}
/** Puts a PNG on the clipboard, in base64. Called while the button is pressed, with a picture that may still be on its way. */
export const copyPicture = async (png: Promise<string>) => isWeb ? copyPng(png) : clipboard()!.setImageAsync!(await png);
