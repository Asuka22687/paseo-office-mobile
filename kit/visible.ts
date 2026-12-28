import type { PluginWorkspaceLayoutState } from "../host/client";

/** This run of the app, also for a plugin that is loaded again in it. */
const run = (globalThis as unknown as Record<symbol, number>)[Symbol.for("paseo-office.run")] ??= Date.now();
/**
 * Names one opening of a tab, for the tab to remember which of them it has done. Paseo keeps a tab with its `params`, but counts
 * its `revision` from each start of the app: 0 is a tab from an earlier run, and 1 has been there before.
 */
export const openingOf = (revision: number) => run + ":" + revision;

/** A tab without a pane stands above the workspace on phones, even with Explorer open. */
const covered = ({ tabs, focusedTabId }: PluginWorkspaceLayoutState) =>
  tabs.some(tab => tab.id === focusedTabId && tab.paneId === null);

/** Whether a tab is what the user sees: focused, or on top in an Explorer that nothing covers. With "any" also in another pane, as Git beside the chat. */
export const tabVisible = (id: string, where: "explorer" | "any" = "explorer") => (layout: PluginWorkspaceLayoutState) =>
  layout.focusedTabId === id || ((where === "any" || layout.explorer.visible) && !covered(layout) &&
    layout.panes.some(pane => (where === "any" || pane.kind === "explorer") && pane.activeTabId === id));

/** The same for a viewer of a file, which an open Explorer covers on phones, unless it stands above both. */
export const viewerVisible = (id: string) => (layout: PluginWorkspaceLayoutState) =>
  layout.focusedTabId === id && (!layout.explorer.visible || covered(layout));
