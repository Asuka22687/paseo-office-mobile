import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import type { RpcOutput } from "../../../host/contract";
import { type searchRpc, searchTerms, THIS_PC } from "../../shared/folders";
import { officeCacheDir, pruneOlderThan } from "../cache";
import { windowsTool } from "../compiler";
import { lowMemory } from "../memory";
import { hostPath, toClient, WINDOWS } from "../paths";
import { starting } from "../program";
import type { Handler } from "../reads";
import { t } from "../../shared/words";

/**
 * One `workers/search.cs` process that keeps the names it has read, so that the next search answers in
 * milliseconds. It ends after a quiet spell. A first look through a share goes on for a while even when
 * the phone sleeps.
 */
const IDLE_MS = 10 * 60_000, WALKING_MS = 60 * 60_000;
type Waiter = { resolve(value: never): void; reject(error: Error): void };
type Engine = { process: ChildProcessWithoutNullStreams; waiting: Map<number, Waiter> };
let engine: Promise<Engine> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let nextId = 0, generation = 0;
/** Until when a search that is still looking may go on, whatever else is asked meanwhile. */
let walking = 0;
const closed = () => Error(t("Search stopped unexpectedly. Try searching again."));
function rejectAll(engine: Engine, error: Error) {
  for (const waiter of engine.waiting.values()) waiter.reject(error);
  engine.waiting.clear();
}

export const PROBLEMS = (): Record<string, string> => ({
  denied: t("No permission to view this folder."),
  missing: t("Folder not found. Check the path."),
  offline: t("Can't connect to server. Check the address and PC network."),
});

async function start(): Promise<Engine> {
  const epoch = generation;
  const exe = await windowsTool("search"), directory = officeCacheDir("search");
  void pruneOlderThan(directory, 90);
  const child = await starting(() => {
    if (epoch !== generation) throw closed();
    return spawn(exe, [directory], { windowsHide: true, stdio: "pipe" });
  });
  if (missed.size) tell(child, 0, "changed", ...[...missed].map(encode));
  missed.clear();
  const waiting: Engine["waiting"] = new Map(), me = { process: child, waiting };
  const end = () => {
    rejectAll(me, Error(t("Search stopped responding. Try searching again.")));
    if (current !== me) return;
    clearTimeout(idle);
    engine = current = undefined;
    child.stdin.end();
  };
  child.on("error", end);
  child.on("close", end);
  child.stdin.on("error", end);
  child.stderr.on("error", end);
  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  createInterface({ input: child.stdout }).on("error", end).on("line", line => {
    let reply: { id: number; result: never; error?: string };
    // An error thrown here would end the whole daemon.
    try { reply = JSON.parse(line); } catch { return console.error("[search] unreadable answer"); }
    if (!reply || !Number.isSafeInteger(reply.id)) return;
    const { id, result, error } = reply;
    const waiter = waiting.get(id);
    if (!waiter) return;
    waiting.delete(id);
    if (error === undefined && result != null) return waiter.resolve(result);
    const known = typeof error === "string" && Object.hasOwn(PROBLEMS(), error);
    waiter.reject(Error(known ? PROBLEMS()[error] : t("Couldn't search. Try again.")));
  });
  return current = me;
}
let current: Engine | undefined;
export const running = () => !!current;

function rest() {
  const ms = Math.max(IDLE_MS, walking - Date.now());
  clearTimeout(idle);
  idle = setTimeout(closeSearch, lowMemory() ? Math.min(ms, IDLE_MS / 2) : ms);
}
/** Ends the process, which first saves what it has read of the network shares. */
export function closeSearch() {
  clearTimeout(idle);
  walking = 0;
  generation++;
  if (current) {
    rejectAll(current, closed());
    current.process.stdin.end();
  }
  engine = current = undefined;
}

const encode = (text: string) => Buffer.from(text).toString("base64");
const tell = (child: ChildProcessWithoutNullStreams, ...fields: (string | number)[]) => child.stdin.write(fields.join("\t") + "\n");
async function ask<T>(...fields: (string | number)[]): Promise<T> {
  if (!WINDOWS) throw Error(t("Only supported on Windows PCs."));
  const next = engine ??= start();
  next.catch(() => { if (engine === next) engine = undefined; });
  const active = await next;
  if (active !== current) throw closed();
  const { process: child, waiting } = active;
  rest();
  return new Promise<T>((resolve, reject) => {
    const id = ++nextId;
    const timeout = setTimeout(() => {
      waiting.delete(id);
      reject(Error(t("Search timed out. Try searching again.")));
    }, 30_000);
    waiting.set(id, {
      resolve(value) { clearTimeout(timeout); resolve(value); },
      reject(error) { clearTimeout(timeout); reject(error); },
    });
    tell(child, id, ...fields);
  });
}

/** The folders a file server shares. */
export const shares = (server: string) => ask<string[]>("shares", encode(server));

/** One folder with sizes and times, asked of the server in one go. `links` are the items that name another place. */
export const listFolder = (path: string) =>
  ask<{ folders: number; names: string; sizes: number[]; times: number[]; links: number[] }>("list", encode(path));

/** What a folder holds in all, as far as this gets in the time a phone waits. */
export const folderSize = (path: string) => ask<{ size: number; files: number; directories: number; partial: boolean }>("total", encode(path), 7000);

let changeCount = 0;
/** What was changed while no program ran to be told of it. What it kept of a share would seem up to date. */
const missed = new Set<string>();
/** How often this plugin has changed something in a folder. */
export const changes = () => changeCount;
/** Tells a running search which folders this plugin changed, so they are read again at once. */
export function changed(...folders: string[]) {
  changeCount++;
  if (current) void ask("changed", ...new Set(folders.map(encode))).catch(() => {}); else for (const folder of folders) missed.add(folder);
}

const NOTHING: RpcOutput<typeof searchRpc> = { matches: [], tag: "", base: "", terms: [], total: 0, files: 0, looked: 0, left: 0, refreshing: false, done: true, offline: false };
type Reply = Omit<typeof NOTHING, "terms" | "tag" | "base"> & { counts: number[] };

/** Files and folders under `root` with any of the comma-separated terms in their names. */
export const search: Handler<typeof searchRpc> = async ({ root, query, showHidden, sort = "name", descending = false, only = -1, limit = 200, mode = "", have }) => {
  const terms = searchTerms(query);
  if (root === THIS_PC || !terms.length) return NOTHING;
  const folder = hostPath(root), base = toClient(folder).replace(/\/$/, "");
  const { matches, counts, ...reply } = await ask<Reply>("find", encode(folder), encode(terms.join("\n")), only, limit, sort, descending ? 1 : 0, showHidden ? 1 : 0, mode, 300);
  walking = reply.done ? 0 : Date.now() + WALKING_MS;
  if (walking) rest();
  const tag = createHash("sha1").update(JSON.stringify(matches)).digest("base64").slice(0, 16);
  return { ...reply, tag, base, matches: tag === have ? null : matches, terms: terms.map((text, i) => ({ text, count: counts[i] })) };
};
