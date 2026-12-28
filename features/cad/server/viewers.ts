import { shareReads } from "../../../core/server/reads";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { RpcInput, RpcOutput } from "../../../host/contract";
import type { Handler } from "../../../core/server/reads";
import { extensionOf } from "../../../core/shared/file-types";
import { conversionSeconds, VIEWER_EXTENSIONS, type ViewerKind, type viewerCancelRpc, type viewerChunkRpc, type viewerPrepareRpc } from "../../../core/shared/viewers";
import { CACHE_BYTES, officeCacheDir, pruneOlderThan, touchCache } from "../../../core/server/cache";
import { CANCELLED, heavyName } from "../../../core/server/memory";
import { hostPath } from "../../../core/server/paths";
import { workerPath } from "../../../core/server/workers";
import { readyConverter, runConverter } from "./converters";
import { t } from "../../../core/shared/words";

/** What decides how a kind looks once it is converted. */
const CONVERTERS: Record<ViewerKind, string[]> = {
  step: ["cad/step-convert.cjs", "cad/words.cjs", "cad/binary.cjs", "cad/freecad-step.py"],
  dwg: ["cad/dwg-convert.cjs", "cad/words.cjs", "cad/binary.cjs", "cad/dxf.cjs", "cad/dwg.cjs", "cad/flatten.cjs", "cad/../../../node_modules/@mlightcad/libredwg-web/package.json"],
};
const versions: Partial<Record<ViewerKind, string>> = {};
/** By content: an update of the plugin writes every file again, and old models stay good if the converter is as it was. */
async function converterVersion(kind: ViewerKind) {
  if (!versions[kind]) {
    const hash = createHash("sha256");
    for (const file of CONVERTERS[kind]) hash.update(await readFile(workerPath(file)));
    versions[kind] = hash.digest("hex").slice(0, 12);
  }
  return versions[kind];
}

/** Raw bytes per chunk; as base64 a chunk stays near 1 MB, well inside the frame's 4 MB messages. */
const CHUNK_BYTES = 768 * 1024;
const MAX_FILE_BYTES = 200 * 1024 * 1024;

/** A copied drawing can keep the original's modification time, so its content tells the version. */
type Source = { mtimeMs: number; size: number; digest: string };
const changed = () => new Error(t("Drawing has changed. Try again."));

type Sizes = { bytes: number; gzipBytes?: number };

interface Converted {
  revision: string;
  meta: Sizes;
}

// Each open checks the file's version. Transfers reuse the resolved
// path, never the file contents or an open file handle.
type Transfer = { parent: string; dir: string; sizes?: Sizes };
const transferDirs = new Map<string, Transfer>();
const transferKey = (path: string, kind: ViewerKind, mtime: number) => kind + "|" + path.toLowerCase() + "|" + mtime;
async function cacheDirectory(absolute: string, kind: ViewerKind, mtime: number, source?: Source): Promise<Transfer> {
  const key = transferKey(absolute, kind, mtime);
  const known = transferDirs.get(key);
  if (!source && known) return known;
  const info = source ?? await inspectSource(absolute);
  if (info.mtimeMs !== mtime) throw changed();
  const parent = join(officeCacheDir("models"), createHash("sha1").update(`${kind}|${absolute.toLowerCase()}`).digest("hex"));
  const dir = join(parent, `${info.digest}-${await converterVersion(kind)}`);
  if (known?.dir === dir) return known;
  transferDirs.delete(key);
  const transfer = { parent, dir };
  transferDirs.set(key, transfer);
  if (transferDirs.size > 32) transferDirs.delete(transferDirs.keys().next().value!);
  return transfer;
}

async function readConverted(dir: string): Promise<Converted | null> {
  try {
    const [json, { size }] = await Promise.all([readFile(join(dir, "meta.json"), "utf8"), stat(join(dir, "data.bin"))]);
    const meta = JSON.parse(json) as Sizes;
    if (!size || meta.bytes !== size) return null;
    if (meta.gzipBytes) {
      const compressed = await stat(join(dir, "data.gz")).catch(() => null);
      if (compressed?.size !== meta.gzipBytes) delete meta.gzipBytes;
    }
    return { meta, revision: basename(dir) };
  } catch {
    return null;
  }
}

// Windows or antivirus can update ctime seconds after a file is first opened. Recheck
// the content on metadata changes, but let identical bytes share a job and cache.
const digests = new Map<string, Promise<string>>();
async function hashFile(absolute: string) {
  const hash = createHash("sha256");
  for await (const block of createReadStream(absolute)) hash.update(block);
  return hash.digest("hex");
}

async function inspectSource(absolute: string): Promise<Source> {
  const { mtimeMs, ctimeMs, size } = await stat(absolute);
  if (size > MAX_FILE_BYTES) throw new Error(t("File exceeds 200 MB."));
  const key = [absolute.toLowerCase(), mtimeMs, ctimeMs, size].join("|");
  let digest = digests.get(key);
  if (!digest) {
    digest = hashFile(absolute);
    digests.set(key, digest);
    if (digests.size > 32) digests.delete(digests.keys().next().value!);
    digest.catch(() => { if (digests.get(key) === digest) digests.delete(key); });
  }
  return { mtimeMs, size, digest: await digest };
}

/** Deletes a conversion, first what makes it one. What a virus scanner has open stays until the next time. */
async function discard(dir: string) {
  for (const path of [join(dir, "meta.json"), dir]) await rm(path, { recursive: true, force: true }).catch(() => undefined);
}

/** Folders that are being filled, or emptied after a failure. */
const converting = new Map<string, Promise<unknown>>();

async function convert(absolute: string, kind: ViewerKind, info: Source, job: Job): Promise<Converted> {
  const { parent, dir } = await cacheDirectory(absolute, kind, info.mtimeMs, info);
  // Opened again right after it was cancelled: let the old converter finish cleaning its folder.
  await converting.get(dir);
  const cached = await readConverted(dir);
  if (cached) {
    // Mark the file's folder as used, so models still being looked at are not pruned.
    void touchCache(parent);
    // Whoever looks at one often opens another.
    void readyConverter(kind).catch(() => {});
    return cached;
  }
  const pending = (async () => {
    // Other versions of this file are no longer needed.
    for (const name of await readdir(parent).catch(() => [] as string[])) {
      const old = join(parent, name);
      if (old === dir || !converting.has(old)) await discard(old);
    }
    await mkdir(dir, { recursive: true });
    try {
      job.queued = true;
      await runConverter(kind, absolute, dir, () => {
        job.running = Date.now();
        job.dir = dir;
        if (job.reportedQueue) for (const wake of job.waiters) wake();
      }, job.stop.signal);
      if ((await inspectSource(absolute)).digest !== info.digest) throw changed();
      const result = await readConverted(dir);
      if (!result) throw new Error(t("Couldn't read conversion output."));
      void pruneOlderThan(dirname(parent), undefined, false, CACHE_BYTES);
      return result;
    } catch (error) {
      await discard(dir);
      throw error;
    }
  })();
  converting.set(dir, pending.catch(() => {}).finally(() => converting.delete(dir)));
  return pending;
}

// Conversion outlives any one phone request. Keep failures until a poll observes
// them, so a worker failing between two polls cannot trigger a conversion loop.
interface Job {
  file: string;
  /** Ends everything that goes on for the file, from the first look at it. */
  stop: AbortController;
  done?: Promise<void>;
  start: number;
  estimate: number;
  queued?: boolean;
  reportedQueue?: boolean;
  running?: number;
  dir?: string;
  meshBytes?: number;
  result?: Converted;
  error?: Error;
  finished?: number;
  expires?: ReturnType<typeof setTimeout>;
  waiters: Set<() => void>;
}

// A timed-out poll must detach immediately, even during a long import.
function waitForProgress(job: Job) {
  return new Promise<void>(resolve => {
    const wake = () => {
      clearTimeout(timer);
      job.waiters.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, 1400);
    job.waiters.add(wake);
  });
}
const rates = new Map<string, number>();
const jobs = new Map<string, Job>();
const stops = new Map<string, AbortController>();
const fileKey = (absolute: string, kind: ViewerKind) => kind + "|" + absolute.toLowerCase();

export async function viewerPrepare({ path, kind, retry }: RpcInput<typeof viewerPrepareRpc>) {
  const absolute = hostPath(path), file = fileKey(absolute, kind);
  if (!VIEWER_EXTENSIONS[kind].includes(extensionOf(absolute))) throw new Error(t("Unsupported file format."));
  const stop = stops.get(file) ?? new AbortController();
  stops.set(file, stop);
  const info = await inspectSource(absolute);
  if (stop.signal.aborted) throw new Error(CANCELLED());
  const key = JSON.stringify([file, info.digest]);
  const now = Date.now();
  let job = jobs.get(key);
  // A completed conversion can lose its files before the last chunk reaches the phone.
  if (!job || (retry && job.finished !== undefined)) {
    // A conversion discards older versions on disk. Restoring one needs a fresh lookup.
    for (const [id, previous] of jobs) if (previous.file === file && previous.finished !== undefined) {
      clearTimeout(previous.expires);
      jobs.delete(id);
    }
    const mb = info.size / 1048576;
    const bucket = kind + Math.round(Math.log2(Math.max(1, mb)));
    const base = conversionSeconds(kind, info.size);
    const ratio = rates.get(bucket) ?? 1;
    const next: Job = { file, stop, start: now, waiters: new Set(), estimate: Math.round(Math.min(280, base * ratio)) };
    next.done = convert(absolute, kind, info, next).then(result => {
      next.finished = Date.now();
      if (next.running) {
        const actual = (next.finished - next.running) / 1000;
        rates.set(bucket, 0.5 * ratio + 0.5 * Math.max(0.4, Math.min(3, actual / base)));
      }
      next.result = result;
    }, error => {
      next.error = error instanceof Error ? error : new Error(String(error));
      next.finished = Date.now();
    }).finally(() => {
      for (const wake of next.waiters) wake();
      // Expire even if the user never opens another model. Retain failures
      // longer so a late poll sees the error rather than starting a new job.
      next.expires = setTimeout(() => {
        if (jobs.get(key) === next) jobs.delete(key);
      }, next.error ? 30 * 60_000 : 10_000);
      (next.expires as unknown as { unref?(): void }).unref?.();
    });
    jobs.set(key, next);
    job = next;
  }
  if (!job.finished) await waitForProgress(job);
  // FreeCAD writes the intermediate mesh only after importing the STEP assembly.
  if (kind === "step" && job.dir && !job.finished) {
    job.meshBytes = await stat(join(job.dir, "freecad", "mesh.bin")).then(s => s.size, () => job.meshBytes);
  }
  if (job.error) throw job.error;
  const phase: RpcOutput<typeof viewerPrepareRpc>["phase"] = job.finished ? "ready"
    : job.running ? (job.meshBytes !== undefined ? "mesh" : "converting")
    : job.queued ? "queued" : "checking";
  if (phase === "queued") job.reportedQueue = true;
  return {
    sourceBytes: info.size,
    meshBytes: job.meshBytes,
    ready: !!job.finished, phase, ahead: phase === "queued" ? heavyName() : undefined,
    elapsed: (Date.now() - (job.running ?? job.start)) / 1000,
    estimate: job.estimate,
    file: job.result && describe(absolute, kind, info.mtimeMs, job.result),
  };
}

export const viewerCancel: Handler<typeof viewerCancelRpc> = async ({ path, kind }) => {
  const file = fileKey(hostPath(path), kind);
  const ended: (Promise<void> | undefined)[] = [];
  // Forget the failure too, so opening the file again converts it instead of repeating the message.
  for (const [id, job] of jobs) if (job.file === file && !job.result) {
    clearTimeout(job.expires);
    jobs.delete(id);
    if (!job.finished) ended.push(job.done);
  }
  stops.get(file)?.abort();
  stops.delete(file);
  await Promise.all(ended);
  return ended.length > 0;
};

function describe(absolute: string, kind: ViewerKind, mtime: number, { meta, revision }: Converted) {
  const { bytes, gzipBytes } = meta;
  const transfer = transferDirs.get(transferKey(absolute, kind, mtime));
  if (transfer && basename(transfer.dir) === revision) transfer.sizes = meta;
  return {
    packed: gzipBytes ? { bytes: gzipBytes, chunks: Math.ceil(gzipBytes / CHUNK_BYTES) } : undefined,
    name: basename(absolute),
    mtime,
    revision,
    meta,
    bytes,
    chunks: Math.ceil(bytes / CHUNK_BYTES),
  };
}

// A phone sends several different chunks at once after reconnecting. Restore the
// directory and expected sizes once, without sharing the chunk contents.
const restoreTransfer = shareReads(async ({ absolute, kind, mtime }: {
  absolute: string; kind: ViewerKind; mtime: number;
}) => {
  const transfer = await cacheDirectory(absolute, kind, mtime);
  if (!transfer.sizes) transfer.sizes = (await readConverted(transfer.dir))?.meta;
  return transfer;
});

export const viewerChunk: Handler<typeof viewerChunkRpc> = async ({ path, kind, mtime, revision, index, gzip }) => {
  const absolute = hostPath(path);
  const known = transferDirs.get(transferKey(absolute, kind, mtime));
  const transfer = known?.sizes ? known : await restoreTransfer({ absolute, kind, mtime });
  const { dir, sizes } = transfer;
  if (revision !== undefined && revision !== basename(dir)) throw changed();
  if (!sizes) throw new Error(t("Drawing needs to be prepared again. Try again."));
  const offset = Math.max(0, Math.floor(index)) * CHUNK_BYTES;
  const size = gzip ? sizes.gzipBytes : sizes.bytes;
  if (size === undefined) throw new Error(t("Drawing needs to be prepared again. Try again."));
  const length = Math.max(0, Math.min(CHUNK_BYTES, size - offset));
  if (!length) return { data: "" };
  const handle = await open(join(dir, gzip ? "data.gz" : "data.bin"), "r").catch(() => {
    throw new Error(t("Drawing needs to be prepared again. Try again."));
  });
  try {
    // Only the initialized range is encoded, including short final chunks.
    const buffer = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const { bytesRead } = await handle.read(buffer, read, length - read, offset + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    if (read !== length) throw new Error(t("Drawing needs to be prepared again. Try again."));
    return { data: buffer.toString("base64", 0, read) };
  } finally {
    await handle.close();
  }
};
