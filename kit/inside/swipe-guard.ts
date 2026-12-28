import { Component, type Context, createContext, createElement, useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { contextOf, type Fiber, placeOf, provider } from "./tree";

/**
 * On a phone a swipe to the right anywhere opens Paseo's sidebar, which gets in the way of panning a
 * sheet, a photo or a drawing. While a guard is on screen that swipe does nothing. The sidebar still
 * opens from the menu button of the screen behind the back arrow.
 *
 * Paseo has a switch for this, which its own sheets use, but does not hand it to plugins, and neither
 * does it tell them which screen is in front. Both are looked up among the parents of this component, by
 * their shape. A Paseo that no longer has them opens the sidebar as before and nothing else changes.
 */
type Lock = { setOpenGestureBlocked(token: object, blocked: boolean): void };
type Navigation = { isFocused(): boolean; addListener(event: "focus" | "blur", run: () => void): () => void };

type Provided = Record<string, unknown>;
const isLock = (value: Provided) => typeof value.setOpenGestureBlocked === "function";
/** One screen. The app as a whole and a stack of screens can tell the same, but always say that they are in front. */
export const isScreen = (value: Provided) => typeof value.isFocused === "function" && typeof value.addListener === "function" && !("resetRoot" in value || "emit" in value);

/** What Paseo keeps for a workspace or tab that stays mounted out of sight: whether it is the one in sight, around the very children of what is `active`. */
export function sightOf(from: Fiber | null | undefined): Fiber | undefined {
  for (let fiber = from; fiber; fiber = fiber.return) {
    const own = fiber.memoizedProps, over = fiber.return?.memoizedProps;
    if (typeof own?.value === "boolean" && typeof over?.active === "boolean" && own.children === over.children) return fiber;
  }
  return undefined;
}

// A hook cannot look among its parents, so it uses what any guard has found there.
const anySight = createContext(true), anyScreen = createContext<Navigation | undefined>(undefined), listeners = new Set<() => void>();
let found: { sight?: Context<boolean>; screen?: Context<Navigation | undefined> } = {};
function listen(run: () => void) {
  listeners.add(run);
  return () => { listeners.delete(run); };
}

/** Whether this is on the screen, workspace and tab the user sees. Those left behind stay mounted. True where Paseo does not tell. */
export function useInFront() {
  const { sight = anySight, screen = anyScreen } = useSyncExternalStore(listen, () => found);
  const shown = useContext(sight), navigation = useContext(screen);
  const follow = useCallback((run: () => void) => {
    const stop = navigation && [navigation.addListener("focus", run), navigation.addListener("blur", run)];
    return () => stop?.forEach(end => end());
  }, [navigation]);
  return useSyncExternalStore(follow, () => navigation?.isFocused() ?? true) && shown;
}

function Hold({ lock, active }: { lock: Lock; active: boolean }) {
  const [token] = useState({}), held = useInFront() && active;
  useEffect(() => {
    if (!held) return;
    const block = (on: boolean) => { try { lock.setOpenGestureBlocked(token, on); } catch { /* As without a guard. */ } };
    block(true);
    return () => block(false);
  }, [lock, held]);
  return null;
}

export class SwipeGuard extends Component<{ active: boolean }, { lock?: Lock }> {
  state: { lock?: Lock } = {};

  componentDidMount() {
    const phone = Platform.OS !== "web";
    try {
      const fiber = placeOf(this);
      // On a computer a page goes on under another one, as the mail that is being written, and what is in another workspace rests.
      const { sight = contextOf<boolean>(sightOf(fiber)), screen = phone ? contextOf<Navigation | undefined>(provider(fiber, isScreen)) : undefined } = found;
      if (sight !== found.sight || screen !== found.screen) {
        found = { sight, screen };
        listeners.forEach(run => run());
      }
      if (phone) this.setState({ lock: provider(fiber, isLock)?.memoizedProps?.value as Lock | undefined });
    } catch { /* As without a guard. */ }
  }
  render() {
    const { lock } = this.state;
    return lock ? createElement(Hold, { lock, active: this.props.active }) : null;
  }
}
