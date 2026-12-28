import { Component, createElement, useEffect, useState } from "react";
import { Platform } from "react-native";
import { placeOf, provider } from "./tree";

/**
 * On a phone a swipe to the right anywhere opens Paseo's sidebar, which gets in the way of panning a
 * sheet, a photo or a drawing. While one of these is `held` that swipe does nothing. The sidebar still
 * opens from the menu button of the screen behind the back arrow. `SwipeGuard` (kit/front.tsx) says when.
 *
 * Paseo has a switch for this, which its own sheets use, but does not hand it to plugins. It is looked up among the parents of this
 * component, by its shape. A Paseo that no longer has it opens the sidebar as before and nothing else changes.
 */
type Switch = { setOpenGestureBlocked(token: object, blocked: boolean): void };

function Hold({ to, held }: { to: Switch; held: boolean }) {
  const [token] = useState({});
  useEffect(() => {
    if (!held) return;
    const block = (on: boolean) => { try { to.setOpenGestureBlocked(token, on); } catch { /* As without a guard. */ } };
    block(true);
    return () => block(false);
  }, [to, held]);
  return null;
}

export class SwipeLock extends Component<{ held: boolean }, { to?: Switch }> {
  state: { to?: Switch } = {};

  componentDidMount() {
    if (Platform.OS === "web") return;
    try { this.setState({ to: provider(placeOf(this), value => typeof value.setOpenGestureBlocked === "function")?.memoizedProps?.value as Switch | undefined }); } catch { /* As without a guard. */ }
  }
  render() {
    const { to } = this.state;
    return to ? createElement(Hold, { to, held: this.props.held }) : null;
  }
}
