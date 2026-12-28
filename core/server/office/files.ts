import { open, type FileHandle } from "node:fs/promises";
import { extensionOf, OLD_OFFICE_EXTENSIONS } from "../../shared/file-types";
import { Compound, type Lock, lockOf } from "./encrypted";
import { t } from "../../shared/words";

const ENCRYPTED_MESSAGE = () => t("This document is encrypted by a sensitivity label and can't be opened here.");
/** For readers that open locked documents themselves, or leave it to Office. */
export const ANY_LOCK: readonly Lock[] = ["password", "label"];
const DAMAGED_LOCK = () => t("Encrypted file is corrupted or still copying.");

/** What keeps the OLE container behind `handle` closed. Only its list of contents is read. */
async function readLock(handle: FileHandle): Promise<Lock | null> {
  const { size } = await handle.stat();
  return lockOf(await Compound.open(async (offset, length) => {
    const bytes = Buffer.alloc(length);
    return bytes.subarray(0, (await handle.read(bytes, 0, length, offset)).bytesRead);
  }, size));
}

/** How a document is locked, for the app to offer the right way in. Null for one that is not, or is no document. */
export async function documentLock(path: string): Promise<Lock | null> {
  if (extensionOf(path) === "pdf") return assertPlainPdf(path).then(() => null, error => error.message === ENCRYPTED_MESSAGE() ? "label" : null);
  const handle = await open(path, "r");
  try {
    const head = Buffer.alloc(4);
    await handle.read(head, 0, 4, 0);
    return head.readUInt32BE(0) === 0xd0cf11e0 ? await readLock(handle).catch(() => null) : null;
  } finally {
    await handle.close();
  }
}

/**
 * Refuses anything but an Office document that is not locked. New ones are zip files, so an OLE container under
 * their name is encrypted: by a sensitivity label or with a password. Old ones always are such containers. Locked
 * ones are let through only where `locks` says that the caller can deal with them.
 */
async function withOfficeFile<T>(
  path: string, extensions: string[], kind: string, use: (handle: FileHandle, lock: Lock | null) => Promise<T>, locks: readonly Lock[] = [],
) {
  if (!extensions.includes(extensionOf(path))) {
    throw new Error(t("Only {0} files ({1}) can be opened.", kind, extensions.join(", ")));
  }
  const handle = await open(path, "r");
  try {
    const head = Buffer.alloc(4);
    await handle.read(head, 0, 4, 0);
    let lock: Lock | null = null;
    if (head[0] === 0xd0 && head[1] === 0xcf) {
      lock = await readLock(handle).catch(() => { throw new Error(DAMAGED_LOCK()); });
      if (lock && !locks.includes(lock)) throw new Error(lock === "label" ? ENCRYPTED_MESSAGE() : t("This document is password-protected and can't be opened here."));
      if (!lock && !OLD_OFFICE_EXTENSIONS.includes(extensionOf(path))) throw new Error(t("Not a valid {0} file.", kind));
    } else {
      // Word also writes rich text under .doc. A web page named .xls stays out: Office would fetch what it points to.
      const text = head.toString("latin1") === "{\\rt" && ["rtf", "doc"].includes(extensionOf(path));
      if (!text && (head[0] !== 0x50 || head[1] !== 0x4b)) throw new Error(t("Not a valid {0} file.", kind));
    }
    return await use(handle, lock);
  } finally {
    await handle.close();
  }
}

/** Tells how the file is locked, if that is one of `locks`. */
export function assertPlainOfficeFile(path: string, extensions: string[], kind: string, version?: FileVersion, locks: readonly Lock[] = []) {
  return withOfficeFile(path, extensions, kind, async (handle, lock) => {
    if (version) checkVersion(await handle.stat(), version);
    return lock;
  }, locks);
}

export type FileVersion = { size: number; mtimeMs: number };

export const CHANGED_MEANWHILE = () => t("File changed while reading. Try again.");
export function checkVersion(current: FileVersion, expected: FileVersion) {
  if (current.mtimeMs !== expected.mtimeMs || current.size !== expected.size) throw new Error(CHANGED_MEANWHILE());
}

/** The header and payload must come from the same version, even after waiting in the import queue. May be locked. */
export function readOfficeFile(path: string, extensions: string[], kind: string, version: FileVersion) {
  return withOfficeFile(path, extensions, kind, async handle => {
    checkVersion(await handle.stat(), version);
    const bytes = await handle.readFile();
    checkVersion(await handle.stat(), version);
    if (bytes.length !== version.size) throw new Error(t("Couldn't read the full file."));
    return bytes;
  }, ANY_LOCK);
}

/** Refuses a file that is not a PDF, or that a sensitivity label encrypted. */
export async function assertPlainPdf(path: string) {
  const handle = await open(path, "r");
  try {
    // Some programs put something in front of it, which every reader of PDFs puts up with.
    const head = Buffer.alloc(1024);
    await handle.read(head, 0, head.length, 0);
    if (!head.includes("%PDF-")) throw new Error(t("Not a valid PDF file."));
    const { size } = await handle.stat();
    // The encryption dictionary, which names the RMS filter, sits in the trailer near the end.
    const length = Math.min(size, 256 * 1024);
    const tail = Buffer.alloc(length);
    await handle.read(tail, 0, length, size - length);
    if (/MicrosoftIRMServices|MSIP_Label.*Encrypt/i.test(tail.toString("latin1"))) throw new Error(ENCRYPTED_MESSAGE());
  } finally {
    await handle.close();
  }
}
