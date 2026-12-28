import { ATTACHMENTS, attachSearchRpc, folderPanelParams } from "../../../core/shared/folders";
import type { ClientFeature } from "../../../core/client/feature";
import { placed } from "../../../core/client/start";
import { typedText } from "../../../kit/files/model";
import { FOLDER_PANEL, showFolders } from "../../../kit/files/show";
import { deferred } from "../../../kit/design/ui";
import { t } from "../../../core/shared/words";

const FOLDER_KEYS = [["folders.find", t("Folders: Search"), "Mod+F"], ["folders.rename", t("Folders: Rename"), "F2"], ["folders.delete", t("Folders: Move to Recycle Bin"), "Delete"], ["folders.refresh", t("Folders: Refresh"), "F5"], ["folders.path", t("Folders: Copy path"), "Mod+Shift+C"]];
const FoldersPanel = placed(deferred(async () => (await import("./panel")).FoldersPanel));
export const folders: ClientFeature = { id: "folders", tab: FOLDER_PANEL, register(client) {
  client.addWorkspacePanel({
    id: FOLDER_PANEL, title: t("Folder"), icon: "FolderTree",
    // The main area is allowed so that arrangeExplorer can move the tab from there.
    locations: ["explorer", "workspace"],
    params: folderPanelParams,
    // One Folders tab per workspace; a new path retargets it.
    identity: () => FOLDER_PANEL,
    Component: FoldersPanel,
  });
  // They do something only where the panel says so. Paseo's settings can give them other keys.
  for (const [id, title, combo] of FOLDER_KEYS) {
    client.addAction({ id, title, context: "workspace" });
    client.addKeybinding({ action: id, combo, when: { scope: FOLDER_PANEL } });
  }
  client.addAttachmentSource({ id: ATTACHMENTS, title: t("PC files"), icon: "FileUp", pickerTitle: t("Attach PC file"),
    searchPlaceholder: t("Downloads or Desktop file name"), search: attachSearchRpc });
  client.addSlashCommand({
    name: "folder", description: t("Open a folder in the Folders tab (including outside the workspace)"), argumentHint: t("<path>"), context: "workspace",
    onSubmit: ({ args, workspaceLayout }) => showFolders(workspaceLayout, typedText(args) || undefined),
  });
  client.addCommandCenterItem({
    id: "open-folders", title: t("Open Folders tab"), icon: "FolderTree", context: "workspace",
    keywords: ["folder", "browse", "explorer", "files", t("Folder"), t("Explorer"), t("File")],
    onSelect: ({ workspaceLayout }) => showFolders(workspaceLayout),
  });
} };
