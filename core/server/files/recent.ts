import type { RpcOutput } from "../../../host/contract";
import type { recentRpc } from "../../shared/folders";
import type { Handler } from "../reads";
import { jsonSetting } from "../settings";

type Recent = RpcOutput<typeof recentRpc>;
// A stale entry in the file must not break the next write.
const valid = (item: unknown): item is string => typeof item === "string" && !!item.trim() && item.length <= 4096;
const first = (item: string, list: string[]) => [item, ...list.filter(other => other.toLowerCase() !== item.toLowerCase())].slice(0, 8);
const store = jsonSetting<Recent>("recent.json", raw => Object.fromEntries(Object.entries((raw ?? {}) as Record<string, unknown>)
  .map(([kind, list]) => [kind, Array.isArray(list) ? [...new Set(list.filter(valid))].slice(0, 8) : []])), { cache: true });

/** Kept on the PC, so the phone and the PC offer the same ones. Not cache: nothing prunes the settings folder. */
export const recent: Handler<typeof recentRpc> = input => {
  const given = Object.entries(input).filter((entry): entry is [string, string] => valid(entry[1]));
  if (!given.length) return store.read();
  return store.update(old => ({ ...old, ...Object.fromEntries(given.map(([kind, item]) => [kind, first(item.trim(), old[kind] ?? [])])) }));
};
