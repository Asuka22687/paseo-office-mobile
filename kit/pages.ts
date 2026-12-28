import type { PluginScreenProps, PluginSidebarItemProps } from "../host/client";
import { useLayoutEffect, useState } from "react";

export type PageProps = PluginScreenProps & { hidden?: boolean; backToStart?(): boolean;
  /** Closes the whole screen. Only where Paseo's own arrow for that is hidden, for the page to show one at the top left. */
  leave?(): void };

type Session = { initial: string; active: string; switchTo: (page: string) => void };
/** The screens of each PC, the one in front last. Another PC's screen can be opened over one, and this PC's again over that. */
const sessions = new Map<string, Session[]>();
const inFront = (host: string) => sessions.get(host)?.at(-1);
const pending = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();

// Mount only visited pages. Keeping them mounted preserves drafts and scroll positions.
export function usePage(host: string, initial: string) {
  const [state, setState] = useState({ active: initial, visited: [initial] });
  useLayoutEffect(() => {
    const session: Session = {
      initial,
      active: state.active,
      switchTo(active) {
        setState(prev => prev.active === active ? prev : {
          active, visited: prev.visited.includes(active) ? prev.visited : [...prev.visited, active],
        });
      },
    };
    const change = (next: Session[]) => { sessions.set(host, next); listeners.get(host)?.forEach(update => update()); };
    change([...sessions.get(host) ?? [], session]);
    pending.delete(host);
    return () => change(sessions.get(host)!.filter(one => one !== session));
  }, [host, initial, state.active]);
  // The sidebar toggles two mounted pages. Back from the other page returns once.
  function backToStart() {
    if (state.active === initial) return false;
    setState(prev => ({ ...prev, active: initial }));
    return true;
  }
  return { ...state, backToStart };
}

/** Both pages stay mounted in one screen, so going from one to the other keeps what each was showing. */
export function showPage(host: string, target: string, openScreen: PluginSidebarItemProps["openScreen"], shown = true) {
  const current = inFront(host);
  if (current && shown) return current.switchTo(target);
  // Ignore double taps while Paseo is still mounting the screen.
  const now = Date.now();
  if (now < (pending.get(host) ?? 0)) return;
  pending.set(host, now + 800);
  openScreen({ screenId: target });
}

export function usePageButton({ host, currentScreen, openScreen }: PluginSidebarItemProps, target: string) {
  const [, refresh] = useState(0);
  useLayoutEffect(() => {
    const update = () => refresh(n => n + 1);
    const group = listeners.get(host.id) ?? new Set();
    listeners.set(host.id, group);
    group.add(update);
    update();
    return () => {
      group.delete(update);
      if (!group.size) {
        listeners.delete(host.id);
        pending.delete(host.id);
      }
    };
  }, [host.id]);
  const id = currentScreen?.screenId;
  const session = inFront(host.id);
  const active = (session && session.initial === id ? session.active : id) === target;
  return { active, onPress: () => showPage(host.id, target, openScreen, inFront(host.id)?.initial === id) };
}
