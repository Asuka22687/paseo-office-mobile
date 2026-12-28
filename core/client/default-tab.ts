import { CHANGES, FILES_PANEL, type PluginClientContext } from "../../host/client";

/** Paseo's own tabs, which every new workspace starts with. */
const BUILT_IN = [FILES_PANEL, CHANGES];

/**
 * Makes a workspace's Explorer start with the plugin's own tabs, the first one in front, instead of
 * Paseo's Files and Changes. Each workspace is arranged once per app start; what the user opens or picks afterwards
 * stays until the next one.
 */
export function arrangeExplorer(client: PluginClientContext, [first, ...others]: string[]) {
  if (!first) return () => {};
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const seen = new Set<string>();
  let stopped = false;
  // Shortly after a start the app may not know its workspaces or layouts yet.
  const retry = (attempt: () => void | Promise<unknown>, left = 20) => {
    Promise.resolve().then(attempt).catch(() => {
      if (stopped || !left) return;
      const timer = setTimeout(() => {
        timers.delete(timer);
        retry(attempt, left - 1);
      }, 1000);
      timers.add(timer);
    });
  };
  const add = (id: string) => {
    if (stopped || seen.has(id)) return;
    seen.add(id);
    retry(() => place(id));
  };
  const place = (id: string) => {
    const layout = client.workspaceLayout(id);
    // Asking first tells an unknown workspace, which throws, from one without the tab.
    const { tabs: known, panes } = layout.get();
    if (!known.length) throw Error("The layout is not loaded");
    const find = (panelId: string) => known.find(tab => tab.panelId.endsWith(`/${panelId}`));
    const extra = known.filter(tab => BUILT_IN.includes(tab.panelId)), missing = others.filter(id => !find(id));
    // Git used to open in the main area. With Paseo's tabs gone, where one is now is the user's choice.
    if (extra.length) for (const tab of others.flatMap(id => find(id) ?? []))
      if (panes.some(pane => pane.kind === "main" && pane.id === tab.paneId)) layout.move(tab.id, { type: "explorer" });
    // A tab that moves to the Explorer becomes its active one, one opened there in the background
    // does not. Neither slides the Explorer out over a phone's screen.
    if (!find(first)) layout.move(layout.open({ panelId: first, params: {} }, { intent: "background" }).tabId, { type: "explorer" });
    for (const panelId of missing) layout.open({ panelId, params: {} }, { intent: "background", placement: { type: "explorer" } });
    // Last, because Paseo fills an Explorer that is left empty with these two again.
    extra.forEach(tab => layout.close(tab.id));
  };
  const unsubscribe = client.paseo.workspaces.subscribe(update => {
    if (update.kind === "upsert") add(update.workspace.id);
  });
  let release = () => {};
  retry(async () => {
    release(); // Of a try that got the first page, but not the others.
    // Without a subscription of its own the plugin hears nothing about workspaces made later.
    let result: Awaited<ReturnType<typeof client.paseo.workspaces.list>> =
      await client.paseo.workspaces.list({ subscribe: {}, page: { limit: 200 } });
    const { subscription } = result;
    release = () => void subscription?.release().catch(() => {});
    if (stopped) return release();
    for (;;) {
      for (const { id } of result.entries) add(id);
      const cursor = result.pageInfo.hasMore && result.pageInfo.nextCursor;
      if (!cursor || stopped) return;
      result = await client.paseo.workspaces.list({ page: { limit: 200, cursor } });
    }
  });
  return () => {
    stopped = true;
    unsubscribe();
    release();
    timers.forEach(clearTimeout);
  };
}
