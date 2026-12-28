import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { canPreview, type shortcutRpc, thumbBatchSize, type thumbnailsRpc } from "../../shared/folders";
import { DOCUMENT_EXTENSIONS, EXCEL_EXTENSIONS, extensionOf } from "../../shared/file-types";
import { run } from "../ask";
import { officeCacheDir, pruneOlderThan } from "../cache";
import { windowsTool } from "../compiler";
import { lowMemory, WorkQueue } from "../memory";
import { hostPath, toClient, WINDOWS } from "../paths";
import { shortcutTarget } from "../shortcut";
import type { Handler } from "../reads";
import { assertPlainOfficeFile, assertPlainPdf } from "../office/files";
import { starting } from "../program";
import { t } from "../../shared/words";

const jobs = new WorkQueue(() => 1, 16);

/** The absolute path a shortcut names, if it is a file or folder that exists now. */
async function existing(target: string | null) {
  if (!target || !isAbsolute(target) || /\.lnk$/i.test(target)) return null;
  const info = await stat(target).catch(() => null);
  return info && (info.isDirectory() || info.isFile()) ? { path: toClient(resolve(target)), directory: info.isDirectory() } : null;
}

export const shortcut: Handler<typeof shortcutRpc> = async ({ path }) => {
  if (!WINDOWS || !/\.lnk$/i.test(path)) throw Error(t("Only Windows shortcuts are supported."));
  const link = hostPath(path);
  const asShell = async () => (await run(await windowsTool("files"), ["link", link], 10_000)).out.trim();
  const target = await existing(await readFile(link).then(shortcutTarget, () => null)) ?? await existing(await asShell().catch(() => null));
  if (!target) throw Error(t("Shortcut target not found. Check the path and PC connection."));
  return target;
};

const EDGE = { row: 80, tile: 256, large: 1024, full: 2048 };
const office = [...DOCUMENT_EXTENSIONS, ...EXCEL_EXTENSIONS];
const store = officeCacheDir("thumbs");
/** Files Windows has no picture for, until when. They would otherwise start a process on every visit. */
const blank = new Map<string, number>();

/** Where this version of the file keeps its picture, or null for a file that is not there. */
async function thumbKey(file: string, edge: number) {
  try {
    const { mtimeMs, size } = await stat(file);
    // The program is named after its source, so pictures drawn by another version are not taken for its own.
    return join(store, createHash("sha1").update([file.toLowerCase(), mtimeMs, size, edge, await windowsTool("thumbnails")].join("|")).digest("hex"));
  } catch { return null; }
}
/** Whether a file may be read. That takes looking into it, up to a quarter of a megabyte for each PDF, so it is asked only of one without a picture. */
const plain = (file: string) => {
  const ext = extensionOf(file);
  const check = ext === "pdf" ? assertPlainPdf(file) : office.includes(ext) ? assertPlainOfficeFile(file, office, "Office") : Promise.resolve();
  return check.then(() => true, () => false);
};

/**
 * The program that decodes pictures. Starting it costs more than a dozen pictures do, so it stays for the
 * next rows of a scroll and ends soon after.
 */
type Painter = { child: ChildProcessWithoutNullStreams; paint?(item: number, picture: string): void; gone?(): void };
let painter: Painter | undefined, nextId = 0, closed = false, resting: ReturnType<typeof setTimeout> | undefined;
const REST_MS = 60_000, PAINT_MS = 15_000;

function dismiss(kill = false) {
  clearTimeout(resting);
  const old = painter;
  painter = undefined;
  if (kill) old?.child.kill();
  else old?.child.stdin.end();
  old?.gone?.();
}

async function summon() {
  if (painter) return painter;
  const tool = await windowsTool("thumbnails"), child = await starting(() => spawn(tool, [], { windowsHide: true, stdio: "pipe" }));
  const me: Painter = { child };
  const end = () => { if (painter === me) dismiss(true); else me.gone?.(); };
  for (const source of [child, child.stdin, child.stdout, child.stderr]) source.on("error", end);
  child.on("close", end);
  child.stderr.resume();
  child.stdout.setEncoding("latin1");
  createInterface({ input: child.stdout }).on("error", end).on("line", line => {
    const [id, item, picture] = line.split("\t");
    if (Number(id) === nextId) me.paint?.(Number(item), picture ?? "");
  });
  return painter = me;
}
/** The program goes once nobody has wanted a picture for a while. */
function rest() {
  clearTimeout(resting);
  resting = setTimeout(dismiss, closed ? 0 : lowMemory() ? REST_MS / 6 : REST_MS);
}

/** One picture for each file: empty when Windows has none, missing when the program did not get to it. */
async function paint(files: string[], edge: number): Promise<(string | undefined)[]> {
  clearTimeout(resting);
  const me = await summon(), pictures: (string | undefined)[] = files.map(() => undefined);
  let left = files.length;
  await new Promise<void>(done => {
    // A file that some program's preview hangs on must not take the others with it.
    const timer = setTimeout(() => dismiss(true), PAINT_MS);
    me.gone = () => { clearTimeout(timer); me.gone = me.paint = undefined; done(); };
    me.paint = (item, picture) => {
      if (pictures[item] === undefined) left--;
      pictures[item] = picture;
      if (!left) me.gone?.();
    };
    me.child.stdin.write([++nextId, edge, ...files.map(file => Buffer.from(file).toString("base64"))].join("\t") + "\n");
  });
  if (painter) rest();
  return pictures;
}

let lastEdge = EDGE.row;
/** The pictures kept of these files, and which files have none yet. */
async function drawn(files: string[], edge: number) {
  const keys = await Promise.all(files.map(file => thumbKey(file, edge)));
  const result = await Promise.all(keys.map(key => key ? readFile(key, "latin1").catch(() => null) : null));
  const missing = await Promise.all(files.map(async (file, i) => keys[i] && !result[i] && !(blank.get(keys[i])! > Date.now()) && await plain(file) ? [i] : []));
  return { keys, result, missing: missing.flat() };
}

// No full images cross the relay.
export const thumbnails: Handler<typeof thumbnailsRpc> = async ({ paths, size }) => {
  const edge = EDGE[size ?? "tile"];
  if (!WINDOWS || !paths.every(canPreview) || (size === "full" && paths.length !== 1)) throw Error(t("Preview isn't supported for this format."));
  if (size !== "full") lastEdge = edge;
  const files = paths.map(hostPath), { keys, result, missing } = await drawn(files, edge);
  if (!missing.length) return result;
  await jobs.run(async () => {
    const pictures = await paint(missing.map(i => files[i]), edge);
    await mkdir(store, { recursive: true });
    await Promise.all(missing.map(async (i, item) => {
      result[i] = pictures[item] || null;
      if (result[i]) return writeFile(keys[i]!, result[i]!, "latin1").catch(() => {});
      // One that another program holds has its picture as soon as that lets go.
      const readable = await open(files[i], "r").then(file => file.close(), () => false) !== false;
      if (blank.size > 2000) blank.clear();
      if (readable) blank.set(keys[i]!, Date.now() + (pictures[item] === undefined ? 60_000 : 600_000));
      return undefined;
    }));
  });
  void pruneOlderThan(store);
  return result;
};

/** Starts the program as soon as a folder is shown whose pictures are not all there: the app asks for them right after it. */
export async function warmThumbnails(paths: string[]) {
  const idle = () => WINDOWS && !closed && !painter && !jobs.running && !lowMemory();
  // In the queue, so that a request at the same time does not start another one.
  if (idle() && (await drawn(paths.slice(0, thumbBatchSize).map(hostPath), lastEdge)).missing.length && idle()) await jobs.run(async () => { await summon(); rest(); });
}

export function closeExplorer() {
  closed = true;
  jobs.close();
  dismiss();
}
