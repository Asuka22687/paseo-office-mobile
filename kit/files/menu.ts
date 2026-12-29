import { t } from "../../core/shared/words";

export interface FolderTab { panelId: string; label: string; icon: string }
/** The panels that take a folder of the PC, for its menu. */
export const folderTabs: FolderTab[] = [];

/** The same line in the menu of a file, wherever that is shown. */
export function attachment(path: string, send: (paths: string[]) => void) {
  return { id: "chat", icon: "MessageSquarePlus", label: t("Attach to AI chat"), run: () => send([path]) };
}
