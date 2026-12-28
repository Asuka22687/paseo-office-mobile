import type { PluginTheme } from "../../host/contract";
import type { PluginScreenProps } from "../../host/client";
import { Component, createRef, type ReactNode } from "react";
import { Platform, StatusBar, View } from "react-native";
import { routerNear } from "./router";
import { looked, placeOf } from "./tree";
import { t } from "../../core/shared/words";

/** What the ref of a View tells of those around it: React Native has a browser's words for it, from 0.82 on. */
interface Element { parentElement: Element | null; previousElementSibling: Element | null; textContent: string | null; setNativeProps(props: object): void }

/** The title bar that Paseo draws over a page: what stands right before the page and says its title. Anything else is left as it is. */
export function barOver(page: Element | null, title: string): Element | undefined {
  let at = page;
  while (at && !at.previousElementSibling) at = at.parentElement;
  const bar = at?.previousElementSibling;
  return bar?.textContent?.includes(title) ? bar : undefined;
}

interface Props { layout: PluginScreenProps["layout"]; host: PluginScreenProps["host"]; theme: PluginTheme; /** What the page was registered with. */ title: string; children(leave?: () => void): ReactNode }
/**
 * Gives a page the whole phone. Paseo has no setting for this, so its title bar is taken out of the layout; should a later Paseo be
 * built differently, the bar just stays. Only Android. The page gets what the bar's arrow did, for an arrow of its own: Android's back
 * button first goes through every folder and search one has been to.
 */
export class FullScreen extends Component<Props, { leave?: () => void }> {
  state: { leave?: () => void } = {};
  private readonly box = createRef<View>();
  private bar?: Element;

  componentDidMount() { this.arrange(); }
  componentDidUpdate({ layout }: Props) { if (layout.compact !== this.props.layout.compact) this.arrange(); }
  // Paseo keeps its bar over what it puts in the place of this page, such as its question after an update.
  componentWillUnmount() { try { this.bar?.setNativeProps({ style: { display: "flex" } }); } catch { /* It is gone as well. */ } }
  private arrange() {
    const { title, layout, host } = this.props;
    if (Platform.OS !== "android" || !layout.compact) return;
    try {
      const bar = barOver(this.box.current as unknown as Element | null, title), router = routerNear(placeOf(this));
      looked(t("Header gestures"), !!bar);
      // Without an arrow of its own the page needs that bar.
      if (!bar || !router) return;
      bar.setNativeProps({ style: { display: "none" } });
      this.bar = bar;
      this.setState({ leave: () => { if (router.canGoBack()) router.back(); else router.replace(`/h/${encodeURIComponent(host.id)}`); } });
    } catch { /* The bar stays. */ }
  }
  render() {
    const { props: { theme, layout, children }, state: { leave } } = this;
    // Turned on its side the phone has another bar of Paseo, which stays and is below the clock already. The way out stays too: the remote screen ends by it.
    return <View ref={this.box} collapsable={false} style={{ flex: 1, backgroundColor: theme.colors.surface0, paddingTop: leave && layout.compact ? StatusBar.currentHeight ?? 0 : 0 }}>{children(leave)}</View>;
  }
}
