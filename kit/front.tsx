import type { PluginTheme } from "../host/contract";
import { type PluginWorkspaceLayoutState, type PluginWorkspacePanelProps, useActionScope, useWorkspaceLayout } from "../host/client";
import { type ComponentType, createContext, type ReactNode, useContext, useLayoutEffect, useState } from "react";
import { legible } from "./design/tokens";
import { Shown } from "./inside/shown";
import { SwipeLock } from "./inside/swipe-guard";
import { hasMouse } from "./os";

const Front = createContext(true);
/** Whether the user sees this. Paseo keeps the screens, workspaces and tabs left behind mounted: those ask for nothing, show no window and leave Android's back button alone. */
export const useInFront = () => useContext(Front);

/** Whether a tab is seen in the workspace it is in. On a phone one that stands over the workspace covers all of it, and an open Explorer the pane behind it. */
export const tabSeen = (id: string, phone: boolean) => ({ tabs, panes, focusedTabId, explorer }: PluginWorkspaceLayoutState) =>
  tabs.some(tab => tab.id === focusedTabId && tab.paneId === null) ? id === focusedTabId
    : panes.some(({ kind, activeTabId }) => activeTabId === id && (!phone || (kind === "explorer") === explorer.visible));

/**
 * Paseo has a scope for what is ours in a screen or tab only while the user is there. It does not know of an Explorer that is closed, which
 * `seen` does, and neither of a closed sidebar nor of a tab first drawn behind another, which `Shown` does.
 */
function Place({ seen, children }: { seen: boolean; children: ReactNode }) {
  const scope = useActionScope("here", { active: !hasMouse }), [known, know] = useState(false);
  // It comes only after the first drawing. Where none ever comes, nothing is known, and a page must not be dead for that.
  useLayoutEffect(() => { if (scope) know(true); }, [scope]);
  // On a computer only one of those that are seen has the keys, and with them a scope.
  return <Shown>{shown => <Front.Provider value={shown && seen && (hasMouse || !known || !!scope)}>{children}</Front.Provider>}</Shown>;
}
/** A page of ours, or what stands in the sidebar, as Paseo gets it. */
export const placed = <Props extends { theme: PluginTheme }>(Page: ComponentType<Props>) => (props: Props) => <Place seen><Page {...props} theme={legible(props.theme)} /></Place>;
/** A tab of ours. */
export const placedTab = <Params,>(Panel: ComponentType<PluginWorkspacePanelProps<Params>>) => function Tab(props: PluginWorkspacePanelProps<Params>) {
  return <Place seen={useWorkspaceLayout(props.workspaceId, tabSeen(props.tab.id, props.layout.compact))}><Panel {...props} theme={legible(props.theme)} /></Place>;
};

/** Keeps a swipe to the right for what is ours, which opens the sidebar of Paseo otherwise, as long as it is `active` and in front. */
export const SwipeGuard = ({ active }: { active: boolean }) => <SwipeLock held={useInFront() && active} />;
