import type { PluginWorkspaceLayout } from "../../host/client";

export const FOLDER_PANEL = "folders";
/** Brings the folder tab to the front, in the folder `path` if there is one, at `show` in it. */
export function showFolders(layout: Pick<PluginWorkspaceLayout, "open" | "explorer">, path?: string, show?: string) {
  layout.open({ panelId: FOLDER_PANEL, params: { ...(path && { path }), ...(show && { show }) } }, { placement: { type: "explorer" } });
  layout.explorer.show();
}
