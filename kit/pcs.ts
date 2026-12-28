import { useHosts, type PluginClientContext, type PluginHostSummary } from "../host/client";
import { useEffect, useSyncExternalStore } from "react";
import { pcState, type PcState } from "../core/shared/pc";
import { language } from "../core/shared/words";
import type { Features } from "../core/shared/features";
import { useThere } from "./gone-pcs";

/** What the plugin of one PC lends to the plugins of the others. */
export type Pc = Pick<PluginClientContext, "subscribe" | "openScreen" | "openSettings"> & Partial<Pick<PluginClientContext, "rpc" | "workspaceLayout">> & Partial<PcState>;
export type KnownPc = Pick<PluginHostSummary, "label" | "status"> & {
  id: string;
  /** Missing while it is not connected, and where the plugin is missing or older than this. */
  pc?: Pc;
};

/** How a feature shows the screen of a PC on another device, for what only opens there. */
export type FarScreen = { feature: keyof NonNullable<Pc["features"]>; icon: string; label: string;
  /** Where it is turned off: what it would be good for, and the button to its settings. */
  off: string; turnOn: string;
  open(pc: Pc): void };
let far: FarScreen | undefined;
export const addFarScreen = (screen: FarScreen) => { far = screen; };
export const farScreen = () => far;

// The app runs the plugin once for each PC, each only in reach of its own PC. globalThis is all that they share, and their
// versions may differ: a change to this shape needs a new number.
type Shared = { pcs: ReadonlyMap<string, Pc>; listeners: Set<() => void>; last: Map<string, unknown> };
const KEY = Symbol.for("paseo-office.pcs.1"), all = globalThis as unknown as Record<symbol, Shared | undefined>;
const shared = all[KEY] ??= { pcs: new Map(), listeners: new Set(), last: new Map() };

function change(edit: (pcs: Map<string, Pc>) => void) {
  const pcs = new Map(shared.pcs);
  edit(pcs);
  shared.pcs = pcs;
  for (const listener of shared.listeners) listener();
}
function listen(listener: () => void) {
  shared.listeners.add(listener);
  return () => { shared.listeners.delete(listener); };
}

/**
 * A subscription that comes back. Paseo makes one again after a lost connection, but not once the plugin of that PC has stopped,
 * as it does for an update or when the PC starts again. `lost` runs each time it ends.
 */
export function follow(subscribe: (closed: () => void) => ReturnType<Pc["subscribe"]>, lost = () => {}) {
  let wait = 2000, over = false, stop = () => {}, timer: ReturnType<typeof setTimeout> | undefined;
  function start() {
    let closed = false;
    const end = () => {
      if (closed || over) return;
      closed = true;
      lost();
      timer = setTimeout(start, wait);
      wait = Math.min(wait * 2, 60_000);
    };
    try {
      const handle = stop = subscribe(end);
      handle.ready.then(() => { if (!closed) wait = 2000; }, end);
    } catch { end(); }
  }
  start();
  return () => { over = true; clearTimeout(timer); stop(); };
}

/** Tells the plugin which PC it belongs to, where a page of it knows that first. */
let introduce = (_id: string) => {};

/** Lets the plugins of the other PCs read this one's monitor and open its pages. */
export function lendPc({ paseo, subscribe, rpc, openScreen, openSettings, workspaceLayout }: PluginClientContext) {
  let id: string | undefined, state: PcState | undefined, mine: Pc | undefined, timer: ReturnType<typeof setTimeout> | undefined, stopped = false;
  function publish() {
    if (!id || stopped) return;
    const known = id, next = mine = { subscribe, rpc, openScreen, openSettings, workspaceLayout, ...state };
    change(pcs => pcs.set(known, next));
  }
  async function identify(wait: number) {
    try { introduce((await paseo.hosts.list()).self.serverId); }
    catch { if (!stopped && !id) timer = setTimeout(() => void identify(Math.min(wait * 2, 60_000)), wait); }
  }
  introduce = own => { if (!id) { id = own; clearTimeout(timer); publish(); } };
  void identify(2000);
  const unfollow = follow(onClosed => subscribe(pcState, { language: language() }, next => { state = next; publish(); }, { onClosed }));
  return () => {
    stopped = true;
    clearTimeout(timer);
    unfollow();
    // After an update the new version may be here before the old one has left.
    if (id && shared.pcs.get(id) === mine) change(pcs => pcs.delete(id!));
  };
}

/** What the plugin of a PC lends right now, for something that is done there once. */
export const pcOf = (id: string) => shared.pcs.get(id);

/** Every PC of this device in Paseo's own order, however it is connected, but for those the user took out. `own` is the PC of the page that asks. */
export function usePcs(own: string): KnownPc[] {
  useEffect(() => introduce(own), [own]);
  const pcs = useSyncExternalStore(listen, () => shared.pcs, () => shared.pcs);
  return useThere(useHosts(), ({ serverId }) => serverId).map(({ serverId, label, status }) => ({ id: serverId, label, status, pc: status === "online" ? pcs.get(serverId) : undefined }));
}

// Of its own, as the plugins of PCs that were not updated yet know nothing of it.
type Shown = { id: string | null; listeners: Set<() => void> };
const SHOWN = Symbol.for("paseo-office.shown.1"), sidebar = (globalThis as unknown as Record<symbol, Shown | undefined>)[SHOWN] ??= { id: null, listeners: new Set() };
/** The one PC whose workspaces stand in the sidebar, or null for those of all. The list tells it for as long as it is there. */
export function tellShown(id: string | null) {
  if (sidebar.id === id) return;
  sidebar.id = id;
  for (const listener of sidebar.listeners) listener();
}
export const useShown = () => useSyncExternalStore(listener => { sidebar.listeners.add(listener); return () => { sidebar.listeners.delete(listener); }; }, () => sidebar.id, () => sidebar.id);

/**
 * Whose page a button of the sidebar opens. Paseo draws the button of one PC only, that of the screen which is open, whatever PC is chosen in
 * the list. `on` is whether it is turned on at that one, undefined while that is not known. With all PCs in the list the one at hand is first.
 * `anywhere`: the page is good for all PCs, so any that has it will do.
 */
export function pageAt(pcs: readonly KnownPc[], own: string, on: boolean | undefined, feature: keyof Features, shown: string | null, anywhere = false): KnownPc | undefined {
  const has = ({ id, pc }: KnownPc) => id === own ? on : pc?.features?.[feature], asked = shown === null ? undefined : pcs.find(({ id }) => id === shown);
  if (asked && has(asked)) return asked;
  if (asked && !anywhere) return;
  // Another one would only stand there until this one is known.
  if (on === undefined) return;
  return pcs.find(pc => pc.id === own && on) ?? pcs.find(has);
}

/** The last reading of a PC, so that a change of page does not start with an empty monitor. */
export const lastOf = <T>(id: string) => shared.last.get(id) as T | undefined;
export const keepLast = (id: string, value: unknown) => { shared.last.set(id, value); };
