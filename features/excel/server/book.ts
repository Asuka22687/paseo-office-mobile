import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { EXCEL_EXTENSIONS } from "../../../core/shared/file-types";
import { lowMemory, MIB, runHeavy } from "../../../core/server/memory";
import { hostPath } from "../../../core/server/paths";
import { EXCELS_OWN, lockIn, NEEDS_PASSWORD, unlock, WRONG_PASSWORD } from "../../../core/server/office/encrypted";
import { type FileVersion, readOfficeFile } from "../../../core/server/office/files";
import type { Done, excelChangeRpc } from "../shared";
import type { RpcOutput } from "../../../host/contract";
import type { Sheet } from "./cells";
import type { ChartRef, Picture, Pictures } from "./drawings";
import { NotOpened, OUTDATED, readThroughExcel } from "./through-excel";
import { readXlsx } from "./xlsx";
import { t } from "../../../core/shared/words";

/** A workbook, whoever reads it. */
export interface Book {
  /** Of the sheets that are not hidden. */
  names: string[];
  sheet(index: number): Promise<Sheet>;
  /** Excel only saves workbooks with one of the company's labels. */
  labelled: boolean;
  mayEdit: boolean;
  /** The pictures of the sheets that were read, by their id: where in the file one is, or how to get it where Excel draws it. */
  media: Map<string, string | (() => Promise<Picture | undefined>)>;
  part(path: string): Promise<Buffer | null>;
  /** The charts and shapes of those sheets, by the id of their picture. */
  charts: Map<string, ChartRef>;
  /** Lets go of the file, should Excel still be reading it, and tells whether it was. */
  close?(): boolean;
  /** What the last thing that was done to it went over. */
  did?: RpcOutput<typeof excelChangeRpc>["did"];
  /** Roughly what it takes in memory by now. */
  size: number;
}
export interface OpenBook extends Book {
  path: string;
  /** Of the file, or for one that is in no file the number `draftOf` gave it in the place of a time. */
  version: FileVersion;
  /** What opened a workbook locked with a password. Nothing of such a workbook stays on the disk. */
  password: string | undefined;
  /** Pictures ready for the app, by the number of their sheet: those in the file, and with `chart` before it those Excel draws. */
  pictures: Map<string, Promise<Pictures>>;
}

const MAX_FILE_BYTES = 60 * MIB;
/** From this size on, a workbook is read when no other large file is. */
const HEAVY_BYTES = 16 * MIB;
const CACHE_BYTES = 256 * MIB, CACHE_IDLE_MS = 4 * 60_000;

interface Entry { version: FileVersion; usedAt: number; loaded: OpenBook | null; book: Promise<OpenBook>; trying?: string }
/** Open workbooks by path, the one used last at the end. One nobody has read for a while is read again when it is needed. Behind the path of a draft stands its number. */
const cache = new Map<string, Entry>();
const versionsOf = (path: string) => [...cache.keys()].filter(key => key === path || key.startsWith(path + "|"));

/** What was done to files and is not saved, by the number of what that makes of them. So it can be made again. */
const drafts = new Map<number, { path: string; mtime: number; done: Done }>(), MOST_DRAFTS = 50;
/** The number that stands for a version of the file with this done to it, always the same one. Below 0, as no time of a file is. */
export function draftOf(path: string, mtime: number, done: Done): number {
  const about = { path: hostPath(path), mtime, done }, draft = -1 - Number.parseInt(createHash("sha256").update(JSON.stringify(about)).digest("hex").slice(0, 12), 16);
  drafts.delete(draft);
  drafts.set(draft, about);
  if (drafts.size > MOST_DRAFTS) drafts.delete(drafts.keys().next().value!);
  return draft;
}
let sweeper: NodeJS.Timeout | undefined;

function trim() {
  const now = Date.now(), tight = lowMemory();
  let bytes = 0, count = 0;
  for (const [path, { loaded, usedAt }] of [...cache].reverse()) {
    if (!loaded) continue;
    bytes += loaded.size;
    if (now - usedAt >= (tight ? 60_000 : CACHE_IDLE_MS) || ++count > 1 && (tight || count > 3 || bytes > CACHE_BYTES)) forget(path);
  }
  if (cache.size) (sweeper ??= setInterval(trim, 60_000) as unknown as NodeJS.Timeout).unref();
  else sweeper = void clearInterval(sweeper);
}

// A workbook the app still shows may have left the cache, and saving opens it again in Excel. Passwords
// are kept in memory for that, for the version they opened, until the plugin stops.
const passwords = new Map<string, FileVersion & { password: string }>();
/** The password this version of the workbook was opened with. */
export function passwordOf(path: string, version: FileVersion): string | undefined {
  const known = passwords.get(path);
  return known?.mtimeMs === version.mtimeMs && known.size === version.size ? known.password : undefined;
}
/** Updates the remembered password after saving a new version of the workbook. */
export function rememberPassword(path: string, version: FileVersion, password: string) {
  passwords.set(path, { mtimeMs: version.mtimeMs, size: version.size, password });
}

/** The hidden Excel that may still read it lets go of the file, or does once it has opened it. */
function forget(key: string) {
  cache.get(key)?.book.then(book => book.close?.(), () => {});
  cache.delete(key);
}
/** Lets go of the file, and of all that was made of it. That can be made again while the file is the same one. */
export function forgetBook(path: string) { versionsOf(path).forEach(forget); }
/** Forgets all workbooks, when the plugin stops. */
export function clearBooks() {
  for (const key of cache.keys()) forget(key);
  drafts.clear();
  passwords.clear();
  trim();
}

/**
 * The workbook at `path`. With `mtime`, the version the app already shows: taken from the cache while it is there,
 * and refused once the file is another one. Opening one locked with a password takes that password each time, as in Excel.
 * `first` is the sheet that will be asked for.
 */
export async function loadBook(path: string, mtime?: number, password?: string, first = 0): Promise<OpenBook> {
  const absolute = hostPath(path), number = mtime !== undefined && mtime < 0 ? mtime : undefined, key = number === undefined ? absolute : `${absolute}|${number}`, use = (entry: Entry) => {
    cache.delete(key);
    cache.set(key, entry);
    entry.usedAt = Date.now();
    return entry.book;
  };
  const keep = (entry: Entry) => {
    void use(entry).then(book => { entry.loaded = book; entry.usedAt = Date.now(); trim(); }, () => { if (cache.get(key) === entry) cache.delete(key); });
    return entry.book;
  };
  const cached = cache.get(key);
  if (cached && (number !== undefined || cached.loaded && cached.version.mtimeMs === mtime)) return use(cached);
  const { size, mtimeMs } = await stat(absolute), version = { size, mtimeMs };
  if (number !== undefined) {
    const draft = drafts.get(number), made = cache.get(key);
    if (made) return use(made);
    if (draft?.path !== absolute) throw new Error(t("The preview session on the PC ended, so no more can be loaded. You can still save your changes."));
    if (mtimeMs !== draft.mtime) throw new Error(OUTDATED());
    // Excel does one thing at a time. What it still reads of the versions before is read again should somebody go back there.
    for (const other of versionsOf(absolute)) if (cache.get(other)?.loaded?.close?.()) cache.delete(other);
    const secret = passwordOf(absolute, version);
    return keep({ version: { size, mtimeMs: number }, usedAt: 0, loaded: null, book: readThroughExcel(absolute, version, secret, first, draft.done).then(book => Object.assign(book, { path: absolute, version: { size, mtimeMs: number }, password: secret, pictures: new Map() })) });
  }
  if (mtime !== undefined && mtimeMs !== mtime) throw new Error(OUTDATED());
  if (size > MAX_FILE_BYTES) throw new Error(t("File is too large to open (over 60 MB)."));
  const opens = mtime === undefined ? password : passwordOf(absolute, version), read = () => open(absolute, version, opens, first);
  // Somebody else may be trying another password. Once that has failed, one of those who waited reads it for all with the same one.
  for (let same = cache.get(absolute); same?.version.mtimeMs === mtimeMs && same.version.size === size; same = cache.get(absolute)) {
    const book = await (!same.loaded && same.trying !== opens ? same.book.catch(() => null) : same.book);
    if (!book) continue;
    if (cache.get(absolute) === same) void use(same);
    if (mtime === undefined && ![undefined, EXCELS_OWN, password].includes(book.password)) throw new Error(password ? WRONG_PASSWORD() : NEEDS_PASSWORD());
    return book;
  }
  // The version before it is of no use to anybody.
  forget(absolute);
  return keep({ version, usedAt: 0, loaded: null, trying: opens, book: size >= HEAVY_BYTES || lowMemory() ? runHeavy(read, basename(absolute)) : read() });
}

/** A sheet of the workbook, `early` also while Excel works its formulas out. After a failure the next request reads the file again. */
export async function sheetIn(book: OpenBook, index: number, early = false): Promise<Sheet> {
  if (!book.names[index]) throw new Error(t("Sheet not found."));
  try { const sheet = await book.sheet(index); if (!early) await sheet.working; return sheet; }
  catch (error) {
    // By now there may be a newer version in its place.
    for (const key of versionsOf(book.path)) if (cache.get(key)?.loaded === book) forget(key);
    throw error;
  }
}

async function open(path: string, version: FileVersion, typed: string | undefined, first: number): Promise<OpenBook> {
  const file = await readOfficeFile(path, EXCEL_EXTENSIONS, t("Excel"), version), lock = await lockIn(file);
  let password: string | undefined;
  const throughExcel = (opens?: string) => readThroughExcel(path, version, password = opens, first), read = async (): Promise<Book> => {
    if (lock === "label" || !lock && !/\.xls[xm]$/i.test(path)) return throughExcel();
    // An old format does not say by itself whether the password is right. Only Excel knows.
    if (/\.xls$/i.test(path)) return throughExcel(typed).catch((error: unknown) => { throw error instanceof NotOpened ? new Error(typed ? WRONG_PASSWORD() : NEEDS_PASSWORD()) : error; });
    const opened = lock ? await unlock(file, typed) : null;
    if (!/\.xls[xm]$/i.test(path)) return throughExcel(opened?.password);
    password = opened?.password;
    const book = await readXlsx(opened?.bytes ?? file, path, () => throughExcel(password)).catch(async (error: Error) => {
      // What is only unusual is nothing special to Excel. What is written for people to read ends as a sentence does, and an error of the code does not.
      if (/\.$/.test(error.message)) throw error;
      return throughExcel(password).catch(() => { throw new Error(t("Couldn't read the Excel file. It may be corrupted or still copying.")); });
    });
    if (opened?.labelled) book.labelled = true;
    return book;
  };
  const book = await read();
  if (!book.names.length) throw new Error(t("No sheets to display."));
  if (password) passwords.set(path, { ...version, password });
  return Object.assign(book, { path, version, password, pictures: new Map() });
}
