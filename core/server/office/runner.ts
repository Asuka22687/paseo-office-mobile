import { type ChildProcess, spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { windowsTool } from "../compiler";
import { CANCELLED, importing, lowMemory, MIB, officeJobs } from "../memory";
import { hostPath } from "../paths";
import { starting } from "../program";
import type { FileVersion } from "./files";
import { t } from "../../shared/words";

// Office is driven by a program of its own, workers/office.cs. What the work is about goes into it as a line of JSON, the
// password too, so that none of it is ever in a file or in a list of processes. It answers with things by name, each
// as soon as there is something to show.

/** Work with Office that waits for its turn, goes on, or is over. */
export interface OfficeWork {
  /** Settles with all of it done, when Office may still be closing. */
  done: Promise<void>;
  /** What it tells under this name, once it has. `last` lets go of it. Rejects when the work failed or ended without it. */
  told<T>(name: string | number, last?: boolean): Promise<T>;
  /** Asks for a page before its turn. */
  ask(name: string): void;
  /** Nobody needs the rest of it. */
  stop(): void;
}

/** What starts ahead of its work, by the name workers/office.cs has for it. */
const NAMES = { excel: "Excel", word: "Word", powerpoint: "PowerPoint", pdf: "Pdf" };
export type Lane = keyof typeof NAMES;
interface Options {
  /** What it works with. One that is ready is taken. Excel does one thing at a time, so this waits for others who use it. */
  lane?: Lane;
  /** Comes first when it is this one's turn. The file may have changed since. */
  before?(): Promise<unknown>;
  /** Gives up after this long without a word. */
  quietMs?: number;
  /** Hears of everything told, with its length. */
  heard?(name: string | number, length: number): void;
}

const TOO_LONG = () => t("Office didn't finish. Check if an Office window is open on your PC.");
const NOTHING = () => t("No result from Office. Check the file status.");
/** A program that was killed leaves half a line. */
const parse = (line: string) => { try { return JSON.parse(line); } catch { return {}; } };

type Program = { child: ChildProcess; lines: Interface };
/** On its own, as it has to outlive the plugin for as long as it takes to close Office. */
function begin(tool: string, ...args: string[]): Program {
  const child = spawn(tool, args, { detached: true, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  child.stdin!.on("error", () => {});
  return { child, lines: createInterface({ input: child.stdout! }) };
}

/** Programs that were started before there is work for them, and when one left as somebody came to the PC. */
const ready = new Map<Lane, Program & { rest: NodeJS.Timeout }>(), left = new Map<Lane, number>();
const READY_MS = 3 * 60_000, AWAY_MS = 60_000;
let closed = false;

/** Has the program running for whoever comes next, as that takes most of the time until a document shows. It goes again after a while without. */
export async function readyOffice(lane: Lane) {
  // After it left, it would leave at once until nobody has touched the PC for a minute.
  const free = () => !closed && !ready.has(lane) && (lane === "pdf" || !officeJobs.running) && !lowMemory() && Date.now() - (left.get(lane) ?? 0) > AWAY_MS;
  ready.get(lane)?.rest.refresh();
  if (process.platform !== "win32" || !free()) return;
  const tool = await windowsTool("office");
  if (!free()) return;
  const program = begin(tool, NAMES[lane]), gone = () => { if (ready.get(lane)?.child === program.child) { take(lane); left.set(lane, Date.now()); } };
  program.child.on("error", gone).on("close", gone);
  const rest = setTimeout(() => take(lane)?.child.stdin!.end(), READY_MS) as unknown as NodeJS.Timeout;
  rest.unref();
  ready.set(lane, { ...program, rest });
}
function take(lane: Lane) {
  const known = ready.get(lane);
  clearTimeout(known?.rest);
  ready.delete(lane);
  return known;
}
export function closeOffice() {
  closed = true;
  for (const lane of [...ready.keys()]) take(lane)?.child.stdin!.end();
}

interface Ahead {
  /** An AI has just written of them. The others are in a folder that somebody looks at. */
  named: boolean;
  /** At most this large. */
  bytes?: number;
  /** Takes Office, or minutes. Then nobody may be at the PC, who could be using Office. */
  heavy?(path: string): boolean;
  /** Settles with all of it done. */
  make(path: string, version: FileVersion): Promise<unknown>;
}
const DAY_MS = 24 * 60 * 60_000;
const busy = () => lowMemory() || officeJobs.running > 0 || importing();
let ahead: Promise<unknown> = Promise.resolve();
const seen = new Set<string>();
/**
 * Gets files ready before somebody opens them, one after the other and each version once: the last two that an AI wrote of today, or the three
 * newest of a folder from the last month. Not on a battery, nor while the PC has something else to do, nor what lies on a server or in the cloud.
 */
export function prepareAhead(files: string[], { named, bytes = 30 * MIB, heavy, make }: Ahead) {
  return ahead = ahead.then(async () => {
    // Behind a letter there may be a server as well, which has to say so only once and not for each file.
    if (!files.length || busy() || !named && (await realpath(dirname(hostPath(files[0])))).startsWith("\\\\")) return;
    const found = await Promise.all((named ? files.slice(-2) : files.slice(0, 500)).map(async file => {
      const path = hostPath(file), version = await stat(path).catch(() => null);
      return version && { path, version, key: `${path.toLowerCase()}|${version.mtimeMs}` };
    }));
    const next = found.flatMap(one => one && Date.now() - one.version.mtimeMs < DAY_MS * (named ? 1 : 30) ? one : [])
      .sort((a, b) => b.version.mtimeMs - a.version.mtimeMs).slice(0, 3).filter(({ key, version }) => !seen.has(key) && version.size <= bytes);
    for (const { path, version, key } of next) {
      // Asked before each, as somebody may have come while the one before was made.
      const asking = runOffice("idle", { path }), pc = await asking.told<{ idle: number; battery: boolean; near: boolean }>("idle");
      await asking.done;
      if (pc.battery || busy()) return;
      if (pc.idle < AWAY_MS && heavy?.(path)) continue;
      seen.add(key);
      // Opening it says what is wrong with it.
      if (named || pc.near) await make(path, version).catch(() => {});
    }
  }).catch(() => {});
}

export function runOffice(work: string, about: object, { lane, before, quietMs = 180_000, heard }: Options = {}): OfficeWork {
  const all = new Map<string | number, unknown>(), waiting = new Set<() => void>(), asked: string[] = [];
  let child: ChildProcess | undefined, stopped = false, over = false, failed = new Error(NOTHING());
  const wake = () => { for (const look of waiting) look(); waiting.clear(); };
  const done = new Promise<void>((resolve, reject) => void officeJobs.run(async () => {
    await before?.();
    const tool = await windowsTool("office"), begun = () => starting(() => { if (stopped) throw new Error(CANCELLED()); return begin(tool); });
    // Its turn ends when nobody has to wait for Excel any more, or else as soon as there is something to show.
    await new Promise<void>((free, fail) => {
      const early = !stopped && lane && take(lane);
      const start = (program: Program, silent: boolean) => {
        child = program.child;
        // One that hangs has not left for somebody at the PC, and is not begun again.
        const timer = setTimeout(() => { silent = false; reject(new Error(TOO_LONG())); child?.stdin?.end(); }, quietMs) as unknown as NodeJS.Timeout;
        child.on("error", fail).on("close", () => {
          clearTimeout(timer);
          // It left because somebody came to the PC, and has not seen what it was asked.
          if (silent && !stopped) { left.set(lane!, Date.now()); return void begun().then(other => start(other, false)).catch(fail); }
          reject(failed);
          free();
          // Who reads one document often reads another, and who has something done to a workbook has more done.
          if (early || work === "change") void readyOffice(lane!).catch(() => {});
        });
        program.lines.on("line", line => {
          const { name, told, ok, error, free: idle } = parse(line);
          // All that one says that leaves is that Office is free again.
          if (!idle) silent = false;
          timer.refresh();
          if (error !== undefined) reject(new Error(error));
          // It says so as well when it leaves the rest because nobody waits any more.
          if (ok) stopped ? reject(new Error(CANCELLED())) : resolve();
          if (name !== undefined) { all.set(name, told); heard?.(name, line.length); wake(); }
          if (idle && !silent || name !== undefined && lane !== "excel") free();
        });
        child.stdin!.write([JSON.stringify({ work, ...about }), ...asked, ""].join("\n"));
      };
      if (early) start(early, true); else begun().then(program => start(program, false)).catch(fail);
    });
  }, lane === "excel" ? lane : undefined).catch(reject));
  void done.catch((error: Error) => { failed = error; }).finally(() => { over = true; wake(); });
  return {
    done,
    async told<T>(name: string | number, last = false) {
      for (; !all.has(name); await new Promise<void>(look => waiting.add(look))) if (over) throw failed;
      const found = all.get(name) as T;
      if (last) all.delete(name);
      return found;
    },
    ask(name) { asked.push(name); if (child?.stdin?.writable) child.stdin.write(name + "\n"); },
    stop() { stopped = true; child?.stdin?.end(); },
  };
}
