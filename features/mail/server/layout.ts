import { changedLayout, folderLayout, type MailFolderLayout, type mailLayoutRpc, type mailSaveLayoutRpc } from "../shared";
import type { Handler } from "../../../core/server/reads";
import { jsonSetting } from "../../../core/server/settings";

// The folder pane's order and open folders. Not cache: nothing prunes the settings folder.
const store = jsonSetting<MailFolderLayout>("mail-folders.json", raw => changedLayout({}, folderLayout.partial().parse(raw)));

export const mailLayout: Handler<typeof mailLayoutRpc> = () => store.read();

/** Saves one change at a time, through a temporary file, so a half-written file never stays. */
export const mailSaveLayout: Handler<typeof mailSaveLayoutRpc> = change => store.update(current => changedLayout(current, change));
