import { createHash, randomUUID } from "node:crypto";
import { constants, copyFile, mkdir, open, stat, utimes } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { Handler } from "../../../core/server/reads";
import { EXCEL_EXTENSIONS } from "../../../core/shared/file-types";
import type { excelSaveRpc } from "../shared";
import { officeCacheDir, pruneOlderThan } from "../../../core/server/cache";
import { forgetBook, passwordOf, rememberPassword } from "./book";
import { whyNot } from "./refused";
import { ANY_LOCK, assertPlainOfficeFile, CHANGED_MEANWHILE, checkVersion } from "../../../core/server/office/files";
import { runOffice } from "../../../core/server/office/runner";
import { hostPath } from "../../../core/server/paths";
import { t } from "../../../core/shared/words";

// Saving goes through Excel itself, so formulas recalculate and what the plugin does not read (charts, macros,
// conditional formats) stays as it was.

const IN_USE = () => t("Can't save because the file is open elsewhere. Close it and save again.");
const CHANGED = () => t("File changed elsewhere, so it wasn't saved. Your edits are still here.");
const NO_WRITING = () => t("This file is read-only or you don't have permission to edit it. Turn off read-only or open a copy.");

const saves = new Map<string, { signature: string; running: ReturnType<typeof save> }>();
/** Excel can take longer than the phone's connection waits, so the phone asks again for the same save. */
export const excelSave: Handler<typeof excelSaveRpc> = (input) => {
  const { request } = input;
  if (!request) return save(input);
  // Retain only a fingerprint, not the workbook's edited text, while waiting for relay retries.
  const signature = createHash("sha256").update(JSON.stringify([input.path, input.mtime, input.edits, input.changes])).digest("hex");
  const known = saves.get(request);
  if (known) {
    if (known.signature !== signature) return Promise.reject(new Error(t("This save request doesn't match the previous one. Try saving again.")));
    return known.running;
  }
  const running = save(input);
  saves.set(request, { signature, running });
  const forget = () => void (setTimeout(() => saves.delete(request), 10 * 60_000) as unknown as { unref?(): void }).unref?.();
  running.then(forget, forget);
  return running;
};

const save = async ({ path, mtime, edits, changes }: Parameters<Handler<typeof excelSaveRpc>>[0]) => {
  if (process.platform !== "win32") throw new Error(t("Saving requires Excel on a Windows PC."));
  const absolute = hostPath(path);
  const original = await stat(absolute), password = passwordOf(absolute, original);
  await assertPlainOfficeFile(absolute, EXCEL_EXTENSIONS, t("Excel"), undefined, ANY_LOCK);
  const current = original.mtimeMs;
  if (!edits.length && !changes?.length) return { mtime: current, backup: "" };
  // Edits name cells by position. On a version the app has not seen, rows may have moved.
  if (mtime !== undefined && mtime !== current) {
    throw new Error(CHANGED());
  }
  forgetBook(absolute);

  const directory = officeCacheDir("backups");
  await mkdir(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const extension = extname(absolute);
  const backup = join(directory, `${basename(absolute, extension)}.${stamp}-${randomUUID().slice(0, 8)}${extension}`);
  // A save can wait behind charts or another save, so all this is for when its turn has come.
  const before = async () => {
    await assertPlainOfficeFile(absolute, EXCEL_EXTENSIONS, t("Excel"), original, ANY_LOCK);
    // Excel keeps a write lock on files it has open; a second Excel could only open a read-only copy.
    await open(absolute, "r+").then(file => file.close(), (error: NodeJS.ErrnoException) => {
      throw error.code === "EBUSY" ? new Error(IN_USE()) : /^(EPERM|EACCES)$/.test(error.code ?? "") ? new Error(NO_WRITING()) : error;
    });
    await copyFile(absolute, backup, constants.COPYFILE_EXCL);
    // A copied file can inherit an old modification time on Windows.
    const now = new Date();
    await utimes(backup, now, now);
    void pruneOlderThan(directory);
    checkVersion(await stat(absolute), original);
  };

  try {
    await runOffice("save", { path: absolute, password, edits, changes, mtime: current, size: original.size }, { lane: "excel", before }).done;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === IN_USE() || message === NO_WRITING()) throw error;
    if (message === "READ_ONLY") {
      throw new Error(t("Couldn't save. The file may be in use or missing a sensitivity label. Your edits are still here."));
    }
    const why = whyNot(message);
    if (why) throw new Error(t("{0} Nothing was saved.", why));
    if (message === "CHANGED" || message === CHANGED_MEANWHILE()) throw new Error(CHANGED());
    if (message === "NOT_SAVED") throw new Error(t("Excel couldn't save the file. Your edits are still here, so try saving again."));
    throw new Error(t("Couldn't save: {0}", message));
  } finally {
    // Saved or not, the file may have changed; the next read looks at the disk again.
    forgetBook(absolute);
  }
  const after = await stat(absolute);
  if (password) rememberPassword(absolute, after, password);
  return { mtime: after.mtimeMs, backup };
};
