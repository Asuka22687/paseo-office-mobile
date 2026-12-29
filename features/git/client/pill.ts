import { CHANGES, DIFF, type PluginComposerPillItemProps, useWorkspace, useWorkspaceLayout } from "../../../host/client";
import { useEffect, useRef } from "react";

/** Paseo brings the Explorer in and puts its tab there in two steps. */
const TOGETHER_MS = 500;

/**
 * Has the changed lines above the message box (+12 -3) lead to the Git tab. Paseo leaves no say in what they open, so this stands beside
 * them, draws nothing, and puts Git in the place of what they opened: Paseo's Changes, together with an Explorer that was hidden, or its
 * diff beside one that was not. Changes added to an Explorer in sight were chosen by hand and stay, and so does a diff opened from them.
 * With Git in sight already the diff stays too: closing it would leave a press that does nothing.
 */
export function ChangesToGit({ workspaceId }: PluginComposerPillItemProps) {
  const layout = useWorkspaceLayout(workspaceId), directory = useWorkspace(workspaceId, workspace => workspace.directory), path = useRef(directory);
  path.current = directory;
  useEffect(() => {
    let before = layout.get(), came = -Infinity;
    return layout.subscribe(() => {
      const was = before, now = before = layout.get();
      if (now.explorer.visible && !was.explorer.visible) came = Date.now();
      const has = (tabs: typeof now.tabs, id: string) => tabs.some(tab => tab.id === id), withExplorer = Date.now() - came < TOGETHER_MS;
      const tab = now.tabs.find(({ id, panelId }) => (panelId === CHANGES || panelId === DIFF) && !has(was.tabs, id));
      // Without any before, they are only being read from the last time.
      if (!tab || !was.tabs.length || (tab.panelId === CHANGES ? !withExplorer : now.tabs.some(({ panelId }) => panelId === CHANGES))) return;
      const inSight = was.panes.some(({ kind, activeTabId }) => (kind !== "explorer" || was.explorer.visible) && was.tabs.some(({ id, panelId }) => id === activeTabId && panelId.endsWith("/git")));
      if (tab.panelId === DIFF && inSight) return;
      try {
        const { paneId } = layout.open({ panelId: "git", params: { path: path.current ?? undefined, show: "changes" } }, { placement: { type: "explorer" } });
        layout.close(tab.id);
        // Git may be in the main area, which a phone has under the Explorer.
        if (withExplorer && now.panes.some(({ id, kind }) => id === paneId && kind === "main")) layout.explorer.hide();
      } catch { /* What Paseo opened stays. */ }
    });
  }, [layout]);
  return null;
}
