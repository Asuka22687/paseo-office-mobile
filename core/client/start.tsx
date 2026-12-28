import type { PluginTheme } from "../../host/contract";
import type { PluginClientContext, PluginScreenProps, PluginSurfaceProps } from "../../host/client";
import type { ComponentType } from "react";
import { View } from "react-native";
import { LEAVE } from "../../kit/escape";
import { addFileActions } from "../../kit/file-actions";
import { FullScreen } from "../../kit/inside/full-screen";
import { usePage } from "../../kit/pages";
import { addFarScreen, lendPc } from "../../kit/pcs";
import { SwipeGuard, useInFront } from "../../kit/inside/swipe-guard";
import { legible } from "../../kit/design/tokens";
import { registerFileViewers } from "../../kit/viewer/for-file";
import { addViewers } from "../../kit/viewer/registry";
import { isWeb } from "../../kit/web";
import { arrangeExplorer } from "./default-tab";
import type { ClientFeature } from "./feature";
import { PageButton } from "./page-button";
import { addSidebarView } from "./sidebar-view";
import { Feature, FeatureSettings } from "./toggles";
import { t } from "../shared/words";

/** With a guard that holds nothing, for `useInFront` to know where it is. */
export function placed<Props extends { theme: PluginTheme }>(Panel: ComponentType<Props>) {
  return (props: Props) => <><SwipeGuard active={false} /><Panel {...props} theme={legible(props.theme)} /></>;
}

/** All pages in one screen of Paseo, so that going from one to another keeps what each was showing. */
function pageScreen(initial: string, pages: ClientFeature[]) {
  return function PageScreen(given: PluginScreenProps) {
    const props = { ...given, theme: legible(given.theme) };
    const { active, visited, backToStart } = usePage(props.host.id, initial), inFront = useInFront();
    return <FullScreen layout={props.layout} theme={props.theme}>{leave => <><SwipeGuard active />{pages.map(feature => {
      const { id, page } = feature;
      if (!page || !visited.includes(id)) return null;
      return <View key={id} style={{ flex: 1, display: active === id ? "flex" : "none" }}>
        <Feature feature={feature} host={props.host.id} theme={props.theme}>
          {/* Under a screen opened over it, a page rests as it does behind the other page. */}
          <page.Screen {...props} hidden={active !== id || !inFront} backToStart={backToStart} leave={leave} />
        </Feature>
      </View>;
    })}</>}</FullScreen>;
  };
}

/** Everything the plugin adds to the app: what the features of the list have, in their order. */
export function start(client: PluginClientContext, list: ClientFeature[]) {
  for (const { viewers = [], fileActions = [], farScreen } of list) {
    addViewers(viewers);
    addFileActions(fileActions);
    if (farScreen) addFarScreen(farScreen);
  }
  client.addAction({ id: LEAVE, title: t("Close menu · Clear selection"), context: "workspace" });
  client.addKeybinding({ action: LEAVE, combo: "Escape", when: { scope: LEAVE } });
  const stops: ((() => unknown) | void)[] = [];
  // A new Paseo may have taken away what one feature needs, and the others are there without it.
  for (const { id, register } of list) try { stops.push(register?.(client)); } catch (error) { console.warn(`[paseo-office] ${id} is not all there:`, error); }
  registerFileViewers(client);
  client.addSettingsScreen({ id: "features", title: t("Per-PC features"), icon: "Settings", Component: (props: PluginSurfaceProps) => <FeatureSettings {...props} theme={legible(props.theme)} client={client} list={list} /> });
  client.addCommandCenterItem({
    id: "pc-settings", title: t("Per-PC feature settings"), icon: "Settings", context: "global",
    keywords: [t("Settings"), t("Sidebar"), ...list.flatMap(({ toggle }) => toggle ? [toggle.label, ...toggle.words ?? []] : [])],
    onSelect: ({ openSettings }) => openSettings("features"),
  });
  // On a computer the bar above a page keeps its buttons and says nothing: a zero-width space, as Paseo refuses an empty title. On the phone the whole bar goes, and has its words where it stays.
  const pages = list.filter(({ page }) => page), title = isWeb ? "\u200b" : pages.map(({ page }) => page!.title).join(" / ");
  const [FirstView] = list.filter(({ sidebarView }) => sidebarView).map(feature => addSidebarView(client, feature));
  // A function each, not a loop: the phone has one variable for all rounds of a loop, and every button became the last one's.
  pages.forEach((feature, index) => {
    const { id, page } = feature;
    client.addScreen({ id, title, Component: pageScreen(id, pages) });
    client.addSidebarHeaderItem({ id, title: page!.title, Component: props => <>
      {index === 0 && FirstView && <FirstView />}
      <PageButton {...props} feature={feature} />
    </> });
  });
  stops.push(arrangeExplorer(client, list.flatMap(({ tab }) => tab ?? [])), lendPc(client));
  return () => { for (const stop of stops) stop?.(); };
}
