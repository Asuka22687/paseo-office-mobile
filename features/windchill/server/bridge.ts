import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { ask } from "../../../core/server/ask";
import { CANCELLED, lowMemory } from "../../../core/server/memory";
import { starting } from "../../../core/server/program";
import { killTree, workerPath } from "../../../core/server/workers";
import { t } from "../../../core/shared/words";

/**
 * What stands between the plugin and Windchill: workers/windchill.py, run by the PC's Python. Nothing else here
 * knows of either. Another way to reach Windchill needs what is exported here.
 */
const SCRIPT = "windchill/windchill.py", ENDED = () => t("Windchill lookup ended unexpectedly. Try again."), NO_PYTHON = () => t("Couldn't run Python on this PC. Make sure Python 3 is installed.");
export const LATE = () => t("Windchill is slow to respond. Try again shortly.");
export const MINUTE = 60_000;
const IDLE_MS = 3 * MINUTE;
export type Asset = { id: string; file: string };
type Hint = { key: string; file: { ID: unknown } };
export type Reply = { value?: unknown; error?: string; /** The account was refused. */ login?: boolean; hints?: Hint[] };
type Waiter = { resolve(reply: Reply): void; reject(error: Error): void };
type Worker = { child: ChildProcessWithoutNullStreams; waiting: Map<number, Waiter>; ended: string };

/** Whether this PC has what it runs on. */
export const hasProgram = async () => /^Python 3/.test(await ask("python.exe", "-I", "-V"));

/** One Python process, kept for the next question: starting it and logging in again takes longer than most answers. */
export function lookupWorker() {
  let current: Worker | undefined, idle: ReturnType<typeof setTimeout> | undefined, nextId = 0;

  function start(): Worker {
    const child = spawn("python.exe", ["-I", workerPath(SCRIPT)], { windowsHide: true, stdio: "pipe" });
    const me: Worker = { child, waiting: new Map(), ended: ENDED() };
    const end = () => {
      if (current === me) current = undefined;
      for (const waiter of me.waiting.values()) waiter.reject(Error(me.ended));
      me.waiting.clear();
    };
    child.on("error", () => { me.ended = NO_PYTHON(); end(); }).on("close", end);
    child.stdin.on("error", () => {});
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    createInterface({ input: child.stderr }).on("error", () => {}).on("line", line => self.tell(line));
    createInterface({ input: child.stdout }).on("error", end).on("line", line => {
      let reply: Reply & { id?: number };
      try { reply = JSON.parse(line); } catch { return; }
      const waiter = me.waiting.get(reply?.id ?? -1);
      if (!waiter) return;
      me.waiting.delete(reply.id!);
      // The account may have been corrected since. The next one reads it again.
      if (reply.login) retire(me);
      waiter.resolve(reply);
    });
    return me;
  }
  /** It ends once it has finished what it is doing, such as writing the tree. New lookups get another one. */
  function retire(me = current) {
    if (current === me) { current = undefined; clearTimeout(idle); }
    me?.child.stdin.end();
  }
  function rest() {
    clearTimeout(idle);
    if (current && !current.waiting.size) idle = setTimeout(retire, lowMemory() ? MINUTE / 2 : IDLE_MS);
  }
  const self = {
    /** Whether it downloads a file, and what it says of that. */
    busy: false, tell(_line: string) {},
    get runs() { return !!current; },
    retire,
    /** With a `signal` the process itself is ended by it, and by the time running out. Then this settles only once it is gone. */
    ask(op: string, input: object, timeoutMs: number, signal?: AbortSignal) {
      let stop = () => {};
      return starting(() => new Promise<Reply>((resolve, reject) => {
        if (signal?.aborted) return reject(Error(CANCELLED()));
        clearTimeout(idle);
        const me = current ??= start(), id = ++nextId;
        const kill = (why: string) => { me.ended = why; retire(me); killTree(me.child); };
        const timer = setTimeout(() => {
          if (signal) return kill(LATE());
          me.waiting.delete(id);
          retire(me);
          reject(Error(LATE()));
        }, timeoutMs);
        stop = () => kill(CANCELLED());
        signal?.addEventListener("abort", stop, { once: true });
        const settle = (act: () => void) => { clearTimeout(timer); act(); };
        me.waiting.set(id, { resolve: reply => settle(() => resolve(reply)), reject: error => settle(() => reject(error)) });
        me.child.stdin.write(JSON.stringify({ ...input, op, at: id }) + "\n");
      })).finally(() => { signal?.removeEventListener("abort", stop); rest(); });
    },
  };
  return self;
}

/** Those that download a file each, as only their end stops that at once. The next file finds one that is logged in. */
const files = new Set<ReturnType<typeof lookupWorker>>();
function spare() {
  const free = [...files].filter(({ busy }) => !busy), worker = free.find(({ runs }) => runs) ?? free[0] ?? lookupWorker();
  files.add(worker);
  return worker;
}
/** An account that was changed is read by the next ones. */
export const retireFiles = () => { for (const worker of files) worker.retire(); };
/** What was looked at is often opened next, and need not wait for Python to start. */
export function readyFiles() {
  const worker = spare();
  if (!worker.runs && !lowMemory()) void worker.ask("ready", {}, MINUTE).catch(() => {});
}

/** Downloads one file into the cache and tells where it is. `hint` is what a preview said of it. */
export async function fetchFile(asset: Asset, hint: unknown, signal: AbortSignal, onProgress: (received: number, total: number) => void) {
  const worker = spare();
  worker.busy = true;
  let partial = "";
  worker.tell = line => {
    if (line.startsWith("partial ")) partial = line.slice(8);
    const match = /^bytes (\d+) (\d+)$/.exec(line);
    // Until then it is still the end of the file before.
    if (match && partial) onProgress(+match[1], +match[2]);
  };
  try {
    const { error, value, login } = await worker.ask("asset", { ...asset, hint }, 10 * MINUTE, signal);
    if (error) throw Object.assign(Error(error), { login });
    return value as string;
  } catch (error) {
    // One that was ended could not remove its own partial download.
    if (partial) await rm(partial, { force: true }).catch(() => {});
    throw error;
  } finally { worker.busy = false; }
}
