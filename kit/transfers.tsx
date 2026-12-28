import type { PluginTheme } from "../host/contract";
import { useRpc } from "../host/client";
import { Icon } from "../host/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { jobStopRpc, jobUndoRpc, pieceRpc, transferRpc } from "../core/shared/folders";
import { shareCopy } from "./inside/share";
import { useFileJob } from "./jobs";
import { blockColors, blockOf, ink, lifted, line, Meter, raised, TextButton, type } from "./design/look";
import { friendlyError, isTransportError, withRetry } from "./rpc-retry";
import { UNDO_MS } from "./design/tokens";
import { IconButton } from "./design/ui";
import { t } from "../core/shared/words";

type Mode = "copy" | "move";
export type Transfer = { key: number; host: string; mode: Mode; count: number; to: string; id?: string; percent: number | null;
  state: "running" | "done" | "failed"; text: string; undo?: boolean; /** What became of Cancel, once pressed. */ stopping?: string;
  /** On its way to this phone, not a job of the PC. */ here?: boolean };

// Files keep moving while the user goes elsewhere, so every screen shows the same ones.
let all: Transfer[] = [], nextKey = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => void listeners.delete(listener); };
const publish = (next: Transfer[]) => { all = next; listeners.forEach(listener => listener()); };
const change = (key: number, patch: Partial<Transfer>) => publish(all.map(item => item.key === key ? { ...item, ...patch } : item));
/** When what is done goes by itself. */
const leaving = new Map<number, ReturnType<typeof setTimeout>>();
const dismiss = (key: number) => { clearTimeout(leaving.get(key)); leaving.delete(key); publish(all.filter(item => item.key !== key)); };
const nameOf = (path: string) => path.replace(/\/$/, "").split("/").pop() || path;

/** Copies and moves on the PC, shown by `TransferBar` wherever the user is. */
export function useTransfers(host: string) {
  const list = useSyncExternalStore(subscribe, () => all, () => all);
  const start = useRpc(transferRpc), stop = useRpc(jobStopRpc), back = useRpc(jobUndoRpc), read = useRpc(pieceRpc);
  const finish = useFileJob(), client = useQueryClient();
  const run = async (mode: Mode, count: number, to: string, begin: () => Promise<string>, doing: string, did: string, undo = false) => {
    const key = ++nextKey;
    let begun = false;
    publish([...all.filter(item => item.host !== host || item.state === "running" || item.undo), { key, host, mode, count, to, percent: null, state: "running", text: doing }]);
    try {
      const id = await begin();
      begun = true;
      change(key, { id });
      let shown: number | null = null;
      // Every screen with a list draws itself again for this.
      const folder = await finish(id, percent => { if (percent !== shown) change(key, { percent: shown = percent }); });
      change(key, { state: "done", undo, text: did, to: folder });
      leaving.set(key, setTimeout(() => dismiss(key), UNDO_MS));
      return "done" as const;
    } catch (error) {
      change(key, { state: "failed", text: friendlyError(error) });
      return begun ? "failed" as const : "refused" as const;
    } finally {
      for (const name of ["folders", "folders-search", "folder-thumb"]) void client.invalidateQueries({ queryKey: [name, host] });
    }
  };
  return {
    list: list.filter(item => item.host === host),
    /** Resolves to whether it all arrived, some may have, or nothing was even begun. */
    send: (mode: Mode, paths: string[], to: string, name?: string) => {
      const { length } = paths, where = nameOf(to), [doing, did] = mode === "copy"
        ? name ? [t("Copying {1} to '{0}'", where, name), t("Copied {1} to '{0}'", where, name)] : [t("Copying {1} {1|item|items} to '{0}'", where, length), t("Copied {1} {1|item|items} to '{0}'", where, length)]
        : name ? [t("Moving {1} to '{0}'", where, name), t("Moved {1} to '{0}'", where, name)] : [t("Moving {1} {1|item|items} to '{0}'", where, length), t("Moved {1} {1|item|items} to '{0}'", where, length)];
      return run(mode, length, to, () => start({ mode, paths, to, name }), doing, did, mode === "move");
    },
    undo: async (item: Transfer, to: string) => {
      const { key, id, count } = item;
      dismiss(key);
      const result = await run("move", count, to, () => back({ id: id! }), t("Restoring {0} {0|item|items}", count), t("Moved {0} {0|item|items} back", count));
      // Files are still where they should not be, one of them open for instance, so it stays on offer.
      if (result !== "done") publish([...all, item]);
      return result;
    },
    /** Any other work on the PC that fills the folder `to`. */
    fill: (what: string, count: number, to: string, begin: () => Promise<string>) =>
      run("copy", count, to, begin, t("Saving {1} to '{0}'", nameOf(to), what), t("Saved {1} to '{0}'", nameOf(to), what)),
    /** Hands a copy of a file to another app of this phone. */
    share: async (path: string) => {
      const key = ++nextKey, name = nameOf(path), wanted = () => all.some(item => item.key === key);
      publish([...all, { key, host, mode: "copy", count: 1, to: "", percent: 0, state: "running", text: t("Fetching {0}", name), here: true }]);
      let version: string | undefined, index = 0, pieces = 1;
      try {
        await shareCopy(name, async () => {
          const piece = index < pieces ? await withRetry(() => read({ path, version, index }), { attempts: 10, longestMs: 5000, shouldContinue: wanted }) : undefined;
          // Also once all of it is there: nothing opens over what the user has gone on to.
          if (!wanted()) throw Error(t("Canceled."));
          if (!piece) return undefined;
          ({ version, pieces } = piece);
          change(key, { percent: Math.round(++index / pieces * 100) });
          return piece.data;
        });
        dismiss(key);
      } catch (error) { change(key, { state: "failed", text: friendlyError(error) }); }
    },
    /** Says at once that it was asked, and asks until the PC hears it: the files go on without the phone. */
    stop: ({ id, key, here }: Transfer) => {
      if (here) return dismiss(key);
      if (!id) return;
      const running = () => all.some(item => item.key === key && item.state === "running");
      change(key, { stopping: t("Canceling") });
      void withRetry(() => stop({ id }), { attempts: 300, timeoutMs: 15_000, longestMs: 5000, shouldContinue: () => {
        change(key, { stopping: t("Waiting to connect to cancel") });
        return running();
      } }).catch(error => change(key, { stopping: isTransportError(error) ? undefined : friendlyError(error) }));
    },
    dismiss: (item: Transfer) => dismiss(item.key),
  };
}

/** What is going on or was just done, with what can be done about it. */
export function StatusLine({ theme, compact = true, state, text, percent, children, dismiss }: {
  theme: PluginTheme; compact?: boolean; state: Transfer["state"]; text: string; percent?: number | null; children?: ReactNode; dismiss?(): void;
}) {
  const c = theme.colors, running = state === "running", size = type(theme, compact), { edge, outer } = blockOf(compact);
  return <View accessibilityLiveRegion="polite" style={{ marginHorizontal: edge, marginBottom: 6, borderRadius: outer, ...compact ? { ...lifted, backgroundColor: raised(c) } : { backgroundColor: blockColors(c).rest } }}>
    <View style={{ ...line, gap: compact ? 8 : 6, paddingLeft: compact ? 14 : 10, paddingRight: compact ? 4 : 2, minHeight: compact ? 48 : 32 }}>
      {running ? <ActivityIndicator size="small" color={ink(c)} /> :
        <Icon name={state === "done" ? "CircleCheckBig" : "CircleAlert"} size={compact ? 18 : 15} color={state === "done" ? c.statusSuccess : c.statusDanger} />}
      <Text numberOfLines={running ? 1 : 3} ellipsizeMode="middle" style={{ flex: 1, fontSize: size.text, color: c.foreground }}>
        {text}{running && percent != null ? ` · ${percent}%` : ""}</Text>
      {children}
      {!running && dismiss && <IconButton theme={theme} compact={compact} icon="X" label={t("Dismiss")} onPress={dismiss} />}
    </View>
    {running && <View style={{ paddingHorizontal: 14, paddingBottom: 8 }}><Meter colors={c} share={(percent ?? 0) / 100} /></View>}
  </View>;
}

/** What was just done, for as long as one press takes it back: the same on every screen, over the bar at the lower edge. Give each a `key` of its own. */
export function UndoLine({ theme, compact, text, failed, undo, label = t("Undo##2"), gone }: { theme: PluginTheme; compact?: boolean; text: string; /** Some of it was not done, which stays until it was read. */ failed?: boolean; undo?: false | (() => void); label?: string; gone(): void }) {
  useEffect(() => {
    if (failed) return;
    const timer = setTimeout(gone, UNDO_MS);
    return () => clearTimeout(timer);
  }, [failed, text]);
  return <StatusLine theme={theme} compact={compact} state={failed ? "failed" : "done"} text={text} dismiss={gone}>
    {undo && <TextButton theme={theme} compact={compact} tone="accent" label={label} onPress={undo} />}
  </StatusLine>;
}

/** One line per copy or move: how far it is, then where to go next. */
export function TransferBar({ theme, transfers, here, open }: {
  theme: PluginTheme; transfers: ReturnType<typeof useTransfers>; here?: string; open?(path: string): void;
}) {
  return <>{transfers.list.map(item => <StatusLine key={item.key} theme={theme} state={item.state} text={item.state === "running" ? item.stopping ?? item.text : item.text} percent={item.percent} dismiss={() => transfers.dismiss(item)}>
    {item.state === "done" && item.undo && <TextButton theme={theme} tone="accent" label={t("Undo##2")} onPress={() => void transfers.undo(item, item.to)} />}
    {item.state === "done" && open && item.to !== here && <TextButton theme={theme} strong label={t("Open")} name={t("Open folder")} onPress={() => { transfers.dismiss(item); open(item.to); }} />}
    {item.state === "running" && <TextButton theme={theme} strong label={t("Cancel")} disabled={!item.id && !item.here || !!item.stopping} onPress={() => transfers.stop(item)} />}
  </StatusLine>)}</>;
}
