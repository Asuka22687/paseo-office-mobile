import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { constants, copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RpcInput, RpcOutput } from "../../../host/contract";
import type { Note } from "../../../core/shared/features";
import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { type BomRow, type Folder, leaf, parent, sortRows, wcTree, wcFind, wcSearch, wcFolder, wcBom, wcPreview, wcAsset, wcCancel, wcTransfer, wcDrawings, wcSave, wcAccount } from "../shared";
import { officeCacheDir, pruneOlderThan } from "../../../core/server/cache";
import { CANCELLED, importing, lowMemory, WorkQueue } from "../../../core/server/memory";
import { hostPath, toClient } from "../../../core/server/paths";
import { mapLimited } from "../../../core/server/files/folders";
import { changed } from "../../../core/server/files/search";
import { accountRefused, accountUser, serverKnown, setAccount } from "./account";
import { type Asset, fetchFile, hasProgram, LATE, lookupWorker, MINUTE, type Reply, readyFiles, retireFiles } from "./bridge";
import { t } from "../../../core/shared/words";

// One process answers all questions, so memory does not matter to them. A download has one of its own and can take minutes: nobody else waits for it.
const ASKED = 3, WAITING = 12, questions = new WorkQueue(() => ASKED, WAITING);
const downloads = new WorkQueue(() => lowMemory() ? 1 : importing() ? 2 : 3, WAITING);

/** The keys of a computer pass many items, and only the one they stop at is looked at: the newest goes first, and the oldest are given up. */
function newestFirst() {
  const waiting = new Map<string, { start(): void; drop(): void }>();
  let active = 0;
  const next = () => {
    while (active < ASKED && waiting.size) {
      const [key, { start }] = [...waiting].pop()!;
      waiting.delete(key);
      active++;
      start();
    }
  };
  return {
    run: <T>(key: string, task: () => Promise<T>) => new Promise<T>((resolve, reject) => {
      // Asked for by the account before.
      waiting.get(key)?.drop();
      waiting.set(key, { start: () => void task().then(resolve, reject).finally(() => { active--; next(); }), drop: () => reject(Error(CANCELLED())) });
      if (waiting.size > WAITING) { const [oldest, { drop }] = [...waiting][0]; waiting.delete(oldest); drop(); }
      next();
    }),
    /** Somebody is back at it. */
    again(key: string) {
      const job = waiting.get(key);
      if (job && waiting.delete(key)) waiting.set(key, job);
    },
  };
}

type TreeRow = [path: string, id: string, info: string, modified: string, description: string];

/** Tens of thousands of folders stay in the daemon. The phone asks for the few it shows. */
function indexFolders(rows: TreeRow[]) {
  const ids = new Map<string, string>(), children = new Map<string, Folder[]>();
  const all = rows.map(([path, id, info, modified, description]): Folder => ({ path, id, info, modified, description }));
  for (const folder of all) {
    ids.set(folder.path, folder.id);
    const base = parent(folder.path), siblings = children.get(base);
    if (siblings) siblings.push(folder);
    else children.set(base, [folder]);
  }
  // Sorting takes far longer than looking, so each order is made once.
  const orders = new Map<string, { folder: Folder; label: string }[]>();
  return {
    open(path: string): RpcOutput<typeof wcTree> {
      const id = ids.get(path);
      return id === undefined ? null : { id, folders: children.get(path) ?? [] };
    },
    find({ q, sort, limit }: RpcInput<typeof wcFind>): RpcOutput<typeof wcFind> {
      const key = sort.field + sort.descending;
      let order = orders.get(key);
      if (!order) orders.set(key, order = sortRows([...all], sort).map(folder =>
        ({ folder, label: [leaf(folder.path), folder.description, folder.info].join(" ").toLowerCase() })));
      const terms = q.toLowerCase().split(/\s+/), found = order.filter(({ label }) => terms.every(term => label.includes(term)));
      return { total: found.length, folders: found.slice(0, limit).map(({ folder }) => folder) };
    },
  };
}

async function hashOf(path: string) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(path)) hash.update(part);
  return hash.digest("hex");
}
/** Whether both are there with the same in them, to the last byte. */
const sameFile = async (a: string, b: string) => {
  try { return (await stat(a)).size === (await stat(b)).size && await hashOf(a) === await hashOf(b); } catch { return false; }
};
const keyOf = ({ id, file }: Asset) => JSON.stringify([id, file]);

/** One physical download can serve the viewer and several saves. Only the last one to cancel ends its worker. */
function assetDownloads(hintFor: (key: string) => unknown) {
  type Download = { users: number; abort: AbortController; result: Promise<string>; progress?: { received: number; total: number } };
  const running = new Map<string, Download>();

  function begin(asset: Asset, key: string) {
    const abort = new AbortController();
    const fetch = () => fetchFile(asset, hintFor(key), abort.signal, (received, total) => { job.progress = { received, total }; });
    const job: Download = { users: 0, abort, result: downloads.run(fetch, undefined, abort.signal).finally(() => running.delete(key)) };
    running.set(key, job);
    return job;
  }

  return {
    progress: (asset: Asset) => running.get(keyOf(asset))?.progress ?? null,
    async download(asset: Asset, signal: AbortSignal): Promise<string> {
      const key = keyOf(asset);
      // The one just cancelled is still removing its partial file.
      while (running.get(key)?.abort.signal.aborted) await running.get(key)!.result.catch(() => {});
      if (signal.aborted) throw Error(CANCELLED());
      const job = running.get(key) ?? begin(asset, key);
      job.users++;
      return new Promise<string>((resolve, reject) => {
        const leave = () => { if (--job.users) reject(Error(CANCELLED())); else job.abort.abort(); };
        signal.addEventListener("abort", leave, { once: true });
        void job.result.then(resolve, reject).finally(() => signal.removeEventListener("abort", leave));
      });
    },
  };
}

/** Whether lookups can work here. */
async function note(): Promise<Note> {
  if (!await hasProgram()) return { bad: true, text: t("Python 3 isn't installed on this PC. Install it from python.org.") };
  const user = accountUser(), refused = !!user && accountRefused();
  if (!serverKnown()) return { bad: true, user, text: t("Set WINDCHILL_URL and WINDCHILL_PRODUCT in %LOCALAPPDATA%\\paseo-office\\settings\\windchill.env on this PC.") };
  return { bad: !user || refused, user, text: !user ? t("Enter your account below to browse.") : refused ? t("Windchill rejected this account. If your password changed, update it below.") : t("Ready to browse.") };
}

export function registerWindchill(server: FeatureServer) {

  const lookups = lookupWorker();
  // Temporary Windchill URLs stay on the host. Only a server preview can add entries.
  const hints = new Map<string, { file: unknown; expires: number }>();
  const { progress, download } = assetDownloads(key => {
    const hint = hints.get(key);
    return hint && hint.expires > Date.now() ? hint.file : undefined;
  });
  /** The account's questions on their way. Those of an account before it are in a map that nobody looks at any more. */
  let pending = new Map<string, Promise<unknown>>();
  const previews = newestFirst();

  /** Asks Windchill. The same question asked again meanwhile gets the same answer. */
  function read<T>(op: string, input: object, timeoutMs = 45_000): Promise<T> {
    const request = JSON.stringify([op, input]), mine = pending, prior = mine.get(request);
    if (prior) { previews.again(request); return prior as Promise<T>; }
    const ask = () => lookups.ask(op, input, timeoutMs), queued = () => questions.run(ask);
    // The tree can take minutes, so it does not hold a place in the queue.
    const job = (op === "tree" ? ask() : op === "preview" ? previews.run(request, queued) : queued()).then(reply => {
      for (const { key, file } of reply.hints ?? []) {
        const id = keyOf({ id: key, file: String(file.ID) });
        if (mine !== pending) break;
        hints.delete(id);
        hints.set(id, { file, expires: Date.now() + 2 * MINUTE });
        if (hints.size > 1000) hints.delete(hints.keys().next().value!);
      }
      if (reply.error) throw Error(t(reply.error));
      if (op === "preview" && reply.hints?.length) readyFiles();
      return reply.value as T;
    }).finally(() => mine.delete(request));
    mine.set(request, job);
    return job;
  }

  type Held = { until: number; index: ReturnType<typeof indexFolders> };
  // Written in place: a half-written one is no JSON and counts as none.
  const treeFile = () => join(officeCacheDir("windchill"), "tree-1.json");
  let held: Held | undefined, refreshed = 0, kept: Promise<unknown> = Promise.resolve();
  const hold = (rows: TreeRow[], at: number): Held => ({ until: at + 60 * MINUTE, index: indexFolders(rows) });
  /** What was read before, also before a restart. */
  async function remembered() {
    if (held) return held;
    const file = treeFile(), mine = pending;
    // The one of the account before may still be on its way out.
    const before = await kept.then(() => Promise.all([readFile(file, "utf8"), stat(file)])).then(([text, { mtimeMs }]) => hold(JSON.parse(text), mtimeMs)).catch(() => undefined);
    return mine === pending ? held ??= before : held;
  }
  /** The folder tree. An old one is good enough to go on with while the next is read. */
  async function tree(refresh = false) {
    const file = treeFile(), mine = pending;
    await remembered();
    // The app asks again when Paseo has stopped waiting, which may be just before one is done.
    if (held && Date.now() < (refresh ? refreshed + 5_000 : held.until)) return held.index;
    // The first one ever asks Windchill about every folder, which can take minutes. All wait for that one.
    refresh &&= !!held;
    const next = read<TreeRow[]>("tree", { refresh }, 10 * MINUTE).then((rows): Held["index"] | Promise<Held["index"]> => {
      if (mine !== pending) return tree();
      if (refresh) refreshed = Date.now();
      kept = kept.then(() => mkdir(dirname(file), { recursive: true })).then(() => writeFile(file, JSON.stringify(rows))).catch(() => {});
      return (held = hold(rows, Date.now())).index;
    });
    if (!held || refresh) return next;
    next.catch(() => {});
    return held.index;
  }
  /** Tried before anything else may use it: one that is refused again and again would be locked. */
  async function change({ user, pass }: RpcInput<typeof wcAccount>) {
    const trial = lookupWorker(), reply = await trial.ask("login", { user, pass }, 20_000).catch((): Reply => ({ error: LATE() }));
    trial.retire();
    if (reply.login) throw Error(t("Incorrect username or password. Not saved."));
    const other = user !== accountUser();
    setAccount(user, pass);
    lookups.retire();
    retireFiles();
    pending = new Map();
    // Somebody else may see other folders.
    if (other) {
      hints.clear();
      held = undefined;
      await (kept = kept.then(() => rm(treeFile(), { force: true })).catch(() => {}));
    }
    return !reply.error;
  }
  let trying: { account: RpcInput<typeof wcAccount>; result: Promise<boolean> } | undefined;
  server.handle(wcAccount, account => {
    // Two taps, or two devices.
    if (trying?.account.user === account.user && trying.account.pass === account.pass) return trying.result;
    const mine = trying = { account, result: change(account).finally(() => { if (trying === mine) trying = undefined; }) };
    return mine.result;
  });
  server.handle(wcTree, async ({ path, refresh }) => (await tree(refresh)).open(path));
  server.handle(wcFind, async input => (await tree()).find(input));
  // The first folder is asked for by its path, and Windchill needs two more requests to find it by that.
  server.handle(wcFolder, async ({ id }) => read("folder", { id: id.startsWith("/") && (await remembered())?.index.open(id)?.id || id }));
  server.handle(wcSearch, input => read("search", input));
  server.handle(wcBom, async input => {
    const bom = wcBom.output.parse(await read("bom", input)), missing = "(part number unavailable)";
    return { ...bom, rows: bom.rows.map(([key, number, ...row]): BomRow => [key, number === missing ? t("(part number unavailable)") : number, ...row]) };
  });
  server.handle(wcPreview, input => read("preview", input));
  server.handle(wcDrawings, input => read("drawings", input));

  // Each device has its own, so that one that cancels does not stop the others.
  const views = new Map<string, { cancel: AbortController; result: Promise<string> }>(), viewOf = (asset: RpcInput<typeof wcCancel>) => asset.device + keyOf(asset);
  server.handle(wcTransfer, progress);
  server.handle(wcAsset, asset => {
    const key = viewOf(asset), active = views.get(key);
    if (active) return active.result;
    const cancel = new AbortController();
    const view = { cancel, result: download(asset, cancel.signal).finally(() => { if (views.get(key) === view) views.delete(key); }) };
    views.set(key, view);
    return view.result;
  });
  server.handle(wcCancel, async asset => {
    const key = viewOf(asset), view = views.get(key);
    // Opened again from now on, it starts afresh.
    views.delete(key);
    view?.cancel.abort();
    await view?.result.catch(() => {});
    return !!view;
  });
  server.handle(wcSave, async ({ files, to }) => {
    const { background, freeName, usableName } = await import("../../../core/server/files/actions");
    const root = officeCacheDir("windchill-mail"), dir = to ? hostPath(to) : join(root, randomUUID());
    if (!to) {
      await mkdir(dir, { recursive: true });
      void pruneOlderThan(root, 7, true);
    } else if (!(await stat(dir)).isDirectory()) throw new Error(t("Choose a folder to save to."));
    const taken = new Set((await readdir(dir)).map(name => name.toLowerCase()));
    const rows = files.map(({ id, file, name, size }) => ({ asset: { id, file }, size, own: usableName(name), name: freeName(usableName(name), false, taken) }));
    const total = rows.reduce((sum, row) => sum + row.size + 1, 0);
    return background(JSON.stringify(["windchill", to ?? dir, files.map(({ id, file, name }) => [id, file, name])]), async job => {
      let done = 0, saved = 0, refused: unknown;
      const failed: string[] = [], now = new Set<Asset>(), cancel = new AbortController();
      job.stop = () => cancel.abort();
      const count = setInterval(() => {
        let bytes = done;
        for (const asset of now) bytes += progress(asset)?.received ?? 0;
        job.percent = Math.min(99, Math.floor(bytes / total * 100));
      }, 400);
      try {
        // Two at a time leave the third place for what the user opens meanwhile.
        await mapLimited(rows, 2, async ({ asset, size, own, name }) => {
          if (cancel.signal.aborted) return;
          now.add(asset);
          try {
            const source = await download(asset, cancel.signal);
            if (job.stopped) return;
            // In a folder of the user the same file that was saved before is not put beside itself. One that was changed since is, under a name of its own.
            const before = new Set<string>();
            let there = false;
            for (let at; to && !there && (at = freeName(own, false, before)) !== name;) there = await sameFile(hostPath(source), join(dir, at));
            if (!there) await copyFile(hostPath(source), join(dir, name), constants.COPYFILE_EXCL);
            saved++;
          } catch (error) {
            failed.push(name);
            // An account that is refused for one is refused for all.
            if ((error as Reply).login) { refused = error; cancel.abort(); }
          }
          now.delete(asset);
          done += size + 1;
        });
      } finally {
        clearInterval(count);
        if (to) changed(dir);
      }
      if (job.stopped) throw new Error(t("Canceled.{0}", saved ? t(" {1} of {0} already saved.", rows.length, saved) : ""));
      if (refused) throw refused;
      if (failed.length) throw new Error(t("Failed to download {1} of {0} · {2}{3}", rows.length, failed.length, failed.slice(0, 5).join(", "), failed.length > 5 ? t(" and more") : ""));
      return to ? toClient(dir) : rows.map(row => toClient(join(dir, row.name))).join("\n");
    });
  });
  function clear() {
    lookups.retire();
    retireFiles();
    hints.clear();
    held = undefined;
  }
  server.onDisable(() => {
    for (const queue of [questions, downloads]) queue.cancelPending();
    clear();
  });
  return () => {
    for (const queue of [questions, downloads]) queue.close();
    clear();
  };
}
export const windchill: ServerFeature = { id: "windchill", register: registerWindchill, note };
