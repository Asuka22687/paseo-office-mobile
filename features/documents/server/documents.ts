import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Handler } from "../../../core/server/reads";
import { extensionOf, OLD_OFFICE_EXTENSIONS, PDF_EXTENSIONS, SLIDE_EXTENSIONS, WORD_EXTENSIONS } from "../../../core/shared/file-types";
import { type documentOpenRpc, type documentPageRpc, LIGHT_EDGE_PX, PAGE_PENDING_MESSAGE } from "../shared";
import { CACHE_BYTES, officeCacheDir, pruneOlderThan, touchCache } from "../../../core/server/cache";
import { ANY_LOCK, assertPlainOfficeFile, assertPlainPdf, checkVersion, type FileVersion, readOfficeFile } from "../../../core/server/office/files";
import { type Lock, NEEDS_PASSWORD, unlock, WRONG_PASSWORD } from "../../../core/server/office/encrypted";
import { type Lane, type OfficeWork, prepareAhead, runOffice } from "../../../core/server/office/runner";
import { hostPath } from "../../../core/server/paths";
import { t } from "../../../core/shared/words";

type Kind = "slides" | "word" | "pdf";
/** What draws them. */
const LANES: Record<Kind, Lane> = { slides: "powerpoint", word: "word", pdf: "pdf" };

/** Longest edge of a page image: sharp enough to zoom into drawings on a phone. */
const PAGE_EDGE_PX = 2400;
const MAX_PAGES = 300;
/** A locked document is unlocked in memory once, to try the password. */
const MAX_LOCKED_BYTES = 200 * 1024 * 1024;
/** How long Word may be busy with one document without a word. */
const QUIET_MS = 5 * 60_000;

/** What is known of the pages: their sizes, and whether Word is still working out how many `more` there are. */
interface Pages {
  pages: [number, number][];
  truncated: boolean;
  more?: boolean;
}

function kindOf(path: string): Kind {
  const extension = extensionOf(path);
  if (SLIDE_EXTENSIONS.includes(extension)) return "slides";
  if (WORD_EXTENSIONS.includes(extension)) return "word";
  if (PDF_EXTENSIONS.includes(extension)) return "pdf";
  throw new Error(t("Only PowerPoint, Word, and PDF files are supported."));
}

/** Refuses files that are not what their name says, and PDFs a sensitivity label encrypted, which Office does not open. Tells how others are locked. */
async function assertReadable(path: string, kind: Kind, version?: FileVersion): Promise<Lock | null> {
  if (kind === "pdf") return assertPlainPdf(path).then(() => null);
  return kind === "slides"
    ? assertPlainOfficeFile(path, SLIDE_EXTENSIONS, "PowerPoint", version, ANY_LOCK)
    : assertPlainOfficeFile(path, WORD_EXTENSIONS, t("Word"), version, ANY_LOCK);
}

/** Page images live in one folder per file, with a folder per version of the file inside. */
function cacheDirectory(absolute: string, version: FileVersion, locked = false) {
  const parent = join(officeCacheDir(locked ? LOCKED_PAGES : "pages"), createHash("sha1").update(absolute.toLowerCase()).digest("hex"));
  return { parent, dir: join(parent, `${version.mtimeMs}-${version.size}`) };
}

// The pages of a document locked with a password or by a label are only there while it is read: they go after a pause, when
// the plugin stops, and at its next start should it have been killed.
const LOCKED_PAGES = "pages-locked", LOCKED_IDLE_MS = 15 * 60_000;
const reading = new Map<string, { legacyPassword?: string; forget(): void; timer?: ReturnType<typeof setTimeout> }>();
/** Tries for some seconds, as Office may be about to write there. */
const wipe = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
const removeLocked = () => wipe(officeCacheDir(LOCKED_PAGES));
const swept = removeLocked();

function keepReading(dir: string, legacyPassword?: string) {
  const known = reading.get(dir) ?? { legacyPassword, forget: () => { reading.delete(dir); void wipe(dir); } };
  if (legacyPassword !== undefined && known.legacyPassword !== legacyPassword) throw new Error(WRONG_PASSWORD());
  clearTimeout(known.timer);
  // Not while Office still writes there.
  known.timer = setTimeout(() => works.has(dir) ? keepReading(dir) : known.forget(), LOCKED_IDLE_MS);
  (known.timer as unknown as { unref?(): void }).unref?.();
  reading.set(dir, known);
}

export function closeDocuments() {
  for (const { timer } of reading.values()) clearTimeout(timer);
  reading.clear();
  for (const work of works.values()) work.stop();
  void removeLocked();
}

/** What a folder with all its pages tells of them. One made `ahead` only has the first. */
type Finished = Pages & { ahead?: boolean };
const finished = (dir: string) => readFile(join(dir, "done"), "utf8").then(text => JSON.parse(text) as Finished).catch(() => null);

/** The documents being drawn, by their folder. That goes on after the document has opened. */
const works = new Map<string, OfficeWork & { ahead: boolean }>();

function describeFailure({ message }: Error, access: Access): Error {
  if (message === "PASSWORD") return new Error(t("Password-protected PDF can't be opened."));
  if (message === "NO_PAGES") return new Error(t("No pages."));
  if (message === "NO_RIGHT") return new Error(t("This document's sensitivity label doesn't allow reading its contents."));
  if (message.startsWith("OPEN:")) return new Error(access.byOffice ? access.password ? WRONG_PASSWORD() : NEEDS_PASSWORD() : t("Office on this PC couldn't open the file: {0}", message.slice(5)));
  return new Error(t("Couldn't convert document: {0}", t(message)));
}

/**
 * Draws the pages into `dir`: the first one small, then what somebody waits for, then the small ones and the large ones. `part` leaves it at
 * the first, or goes on from there. It is `done` when the folder is, or is gone after a failure.
 */
function draw(absolute: string, kind: Kind, parent: string, dir: string, version: FileVersion, access: Access, part: "all" | "first" | "rest" = "all") {
  if (process.platform !== "win32") throw new Error(t("Document viewer requires a Windows PC."));
  const ahead = part === "first" || undefined;
  const office = runOffice(kind, { path: absolute, password: access.password, out: dir, most: MAX_PAGES, edge: PAGE_EDGE_PX, light: LIGHT_EDGE_PX, label: access.lock === "label" || undefined, ahead }, {
    // What is ready is for somebody who waits.
    lane: ahead ? undefined : LANES[kind], quietMs: QUIET_MS,
    async before() {
      // Older versions of this file, and anything a stopped run left, are no longer needed. An older one that a virus scanner has open stays until the next time.
      for (const name of await readdir(parent).catch((): string[] => [])) {
        const other = join(parent, name);
        if (other === dir ? part !== "rest" : !works.has(other)) await rm(other, { recursive: true, force: true }).catch(error => { if (other === dir) throw error; });
      }
      await mkdir(dir, { recursive: true });
      await assertReadable(absolute, kind, version);
    },
  });
  const settled = office.done.then(async () => {
    checkVersion(await stat(absolute), version);
    const first = await office.told<Pages>("first").catch(() => null), { pages, truncated } = first && !first.more ? first : await office.told<Pages>("pages");
    // A folder without this was cut short and is drawn again.
    await writeFile(join(dir, "done"), JSON.stringify({ pages, truncated, ahead } satisfies Finished));
    void pruneOlderThan(dirname(parent), undefined, false, CACHE_BYTES);
  }).catch(async () => {
    await wipe(dir);
    clearTimeout(reading.get(dir)?.timer);
    reading.delete(dir);
  }).finally(() => works.delete(dir));
  const work: OfficeWork & { ahead: boolean } = { ...office, ahead: !!ahead, done: settled, told: (name, last) => office.told<never>(name, last).catch(async (error: Error) => { await settled; throw describeFailure(error, access); }) };
  works.set(dir, work);
  return work;
}

/** The document's pages, as soon as the first can be shown. Word takes a while longer for the `whole` document. */
async function open(absolute: string, kind: Kind, version: FileVersion, access: Access, whole: boolean): Promise<Pages & { dir: string }> {
  const { parent, dir } = cacheDirectory(absolute, version, !!access.lock);
  const active = reading.has(dir), early = works.get(dir);
  // Its first page is there in a moment, with somebody waiting for it now.
  if (early?.ahead) { early.ask("now"); await early.done; }
  if (access.lock) keepReading(dir, access.byOffice ? access.password : undefined);
  if (!works.has(dir) && (active || !access.byOffice)) {
    // Only Office can tell whether an old password is right, so pages on the disk are for those who gave it.
    const known = await finished(dir);
    if (known) {
      // Mark the file's folder as used, so documents still being read are not pruned.
      void touchCache(parent);
      if (known.ahead && !works.has(dir)) draw(absolute, kind, parent, dir, version, access, "rest");
      return { dir, pages: known.pages, truncated: known.truncated };
    }
  }
  // Another request may have started it while this one looked at the disk.
  const work = works.get(dir) ?? draw(absolute, kind, parent, dir, version, access);
  const first = await Promise.race([work.told<Pages>("pages"), work.told<Pages>("first")]);
  return { dir, ...(whole && first.more ? await work.told<Pages>("pages") : first) };
}

/** How a document is opened. A label needs nothing: Office knows who is signed in. */
interface Access {
  lock: Lock | null;
  password?: string;
  /** Only Office can tell whether the password is right. */
  byOffice?: boolean;
}
async function accessTo(absolute: string, kind: Kind, version: FileVersion, typed: string | undefined): Promise<Access> {
  const lock = await assertReadable(absolute, kind);
  if (lock) await swept;
  if (lock !== "password") return { lock };
  if (OLD_OFFICE_EXTENSIONS.includes(extensionOf(absolute))) {
    if (!typed) throw new Error(NEEDS_PASSWORD());
    return { lock, password: typed, byOffice: true };
  }
  if (version.size > MAX_LOCKED_BYTES) throw new Error(t("Password-protected file is too large (over 200 MB)."));
  const file = await readOfficeFile(absolute, [extensionOf(absolute)], "Office", version);
  return { lock, password: (await unlock(file, typed)).password };
}

export const documentOpen: Handler<typeof documentOpenRpc> = async ({ path, password: typed, whole = false }) => {
  const absolute = hostPath(path);
  const kind = kindOf(absolute);
  const info = await stat(absolute), access = await accessTo(absolute, kind, info, typed);
  const { dir, pages, truncated, more = false } = await Promise.race([open(absolute, kind, info, access, whole), pending()]);
  // The first page comes along, which saves the phone the way back and forth. Of a Word document that is a quick picture until all of it is there.
  const first = await readFile(join(dir, more ? "quick.jpg" : pageName(0, true))).catch(() => undefined);
  checkVersion(await stat(absolute), info);
  return { name: basename(absolute), mtime: info.mtimeMs, size: info.size, kind, pages, truncated, more, cover: first && pageOf(first, true) };
};

/** Draws documents before they are opened. Of a PDF the first page is enough, the others come fast. Not locked ones, whose pages do not stay. */
export const drawAhead = (files: string[], named: boolean) => prepareAhead(files, { named, heavy: path => kindOf(path) !== "pdf", async make(absolute, version) {
  const kind = kindOf(absolute), { parent, dir } = cacheDirectory(absolute, version);
  if (await assertReadable(absolute, kind, version) || await finished(dir) || works.has(dir)) return;
  await draw(absolute, kind, parent, dir, version, { lock: null }, kind === "pdf" ? "first" : "all").done;
} });

/** How long a request waits for Office before the app has to ask again. Paseo itself ends one after 30 seconds. */
const WAIT_MS = 20_000;
const pending = () => sleep(WAIT_MS, undefined, { ref: false }).then((): never => { throw new Error(PAGE_PENDING_MESSAGE()); });

/** A page image for the phone. Behind a light one, workers/office.cs tells where on it something stands, and in how many bytes. */
function pageOf(image: Buffer, light?: boolean) {
  const end = image.length - 2, told = light && end > 0 ? image.readUInt16BE(end) : 0;
  // An older version wrote none, and its JPEGs end with a much larger number.
  const from = told > 5_000 ? image.length : image.length - told;
  return { data: image.toString("base64", 0, from), ink: from < end ? image.toString("base64", from, end) : undefined };
}

const pageName = (index: number, light?: boolean) => `page-${Math.floor(index) + 1}${light ? "-lo" : ""}.jpg`;

export const documentPage: Handler<typeof documentPageRpc> = async ({ path, mtime, size, index, light }) => {
  const absolute = hostPath(path), version = { mtimeMs: mtime, size: size ?? (await stat(absolute)).size };
  const locked = cacheDirectory(absolute, version, true).dir;
  if (reading.has(locked)) keepReading(locked);
  const dir = reading.has(locked) ? locked : cacheDirectory(absolute, version).dir, name = pageName(index, light), work = works.get(dir);
  const read = () => readFile(join(dir, name)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  let data = await read();
  if (!data && work) {
    work.ask(name);
    const failure = await Promise.race([work.told<string | null>(name), pending()]);
    if (failure) throw new Error(t("Couldn't render this page: {0}", failure));
    data = await read();
  }
  if (!data) {
    // Opening it again has to draw a damaged version once more. An index without a page is no reason to.
    if (!works.has(dir) && (await finished(dir))?.pages?.[index]) await rm(join(dir, "done"), { force: true });
    throw new Error(t("Couldn't read page. Try again."));
  }
  // What is all drawn is known to be of this version. It can be read on while somebody writes to the document, or without its drive.
  if (work) checkVersion(await stat(absolute), version);
  return pageOf(data, light);
};
