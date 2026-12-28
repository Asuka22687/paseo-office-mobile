import { defineSettings } from "../../host/contract";
import { useSettings, type PluginClientContext } from "../../host/client";
import { SettingsCard, SettingsSection, SettingsSwitch } from "../../host/ui";
import { useEffect, useSyncExternalStore } from "react";
import { z } from "zod";
import { legible } from "../../kit/design/tokens";
import type { ClientFeature } from "./feature";
import { t } from "../shared/words";

/** Whether this device was given the view once. After that it is the user's choice. */
const offered = defineSettings({ id: "sidebar-view", scope: "device", version: 1, schema: z.object({ offered: z.boolean().default(false) }) });

/**
 * Adds the list that stands in place of Paseo's own, and returns what puts it there the first time. It draws nothing, but needs to stand somewhere.
 * A Paseo that takes no such list, or not this one, keeps its own, and all else of the plugin is there as before.
 */
export function addSidebarView(client: PluginClientContext, { id, sidebarView }: ClientFeature) {
  const { Component, works, ...about } = sidebarView!, views = client.sidebarView;
  try {
    if (works?.() === false) throw Error("this Paseo has not all that it needs");
    client.addSidebarView({ id, ...about, Component: props => <Component {...props} theme={legible(props.theme)} leave={() => views.selectDefault()} /> });
  } catch (error) {
    console.warn(`[paseo-office] ${id} is not in the sidebar:`, error);
    return;
  }
  return function FirstView() {
    const state = useSettings(offered), due = state.status === "ready" && !state.values.offered;
    useEffect(() => {
      if (!due) return;
      let done = false;
      const take = () => {
        // Not yet known, or the user has the view of another plugin. One who has this already chose it, and may leave it without being brought back.
        const chosen = views.isActive(id);
        if (done || !chosen && !views.isActive("default")) return;
        done = true;
        // Remembered first: should that fail, it must not come back each time. With several PCs only one of their plugins gets to store it.
        void state.save({ offered: true }, state.revision).then(saved => saved && !chosen ? views.select(id) : undefined).catch(() => {});
      };
      const stop = views.subscribe(take);
      take();
      return () => void stop();
    }, [due]);
    return null;
  };
}

/** Turns the list on and off for this device, as Paseo's own settings do under the looks of the app. */
export function ViewSwitch({ client, feature: { id, sidebarView } }: { client: PluginClientContext; feature: ClientFeature }) {
  const views = client.sidebarView, on = useSyncExternalStore(listener => views.subscribe(listener), () => views.isActive(id));
  if (!sidebarView || sidebarView.works?.() === false) return null;
  return <SettingsSection title={t("Left sidebar")} info={t("This device only")}>
    <SettingsCard><SettingsSwitch label={sidebarView.title} hint={sidebarView.description} value={on} onValueChange={on => void (on ? views.select(id) : views.selectDefault())} /></SettingsCard>
  </SettingsSection>;
}
