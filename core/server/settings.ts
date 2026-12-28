import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { officeCacheDir } from "./cache";

/**
 * What the `text` of a settings file says. One that is damaged is begun anew, or it could never be changed again, and stays beside it as
 * `.broken`. A power cut may leave nothing in it, or only zeros.
 */
function meant<T>(file: string, text: string, parse: (raw: unknown) => T): T {
  try { return parse(JSON.parse(text.replace(/^\uFEFF|\0/g, "").trim() || "{}")); }
  catch {
    writeFileSync(file + ".broken", text);
    return parse({});
  }
}

/**
 * One JSON file of settings in `%LOCALAPPDATA%\paseo-office\settings`. One after the other looks at it or changes it, each through a
 * temporary file. One that cannot be read just now is not an empty one, and fails instead of being written over.
 */
export function jsonSetting<T>(name: string, parse: (raw: unknown) => T, { cache = false } = {}) {
  let last: Promise<unknown> = Promise.resolve(), kept: { value: T } | undefined, unsaved = false;
  const turn = (run: () => Promise<T>) => {
    const next = last.then(run);
    last = next.catch(() => {});
    return next;
  };
  async function read(): Promise<T> {
    if (kept) return kept.value;
    const file = join(officeCacheDir("settings"), name), text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "{}";
      throw error;
    });
    const value = meant(file, text, parse);
    if (cache) kept = { value };
    return value;
  }
  async function write(value: T) {
    const dir = officeCacheDir("settings"), file = join(dir, name), draft = file + ".tmp";
    await mkdir(dir, { recursive: true });
    // Windows does not replace a file that a security program is just looking at.
    for (let pause = 25; ; pause *= 2) try { await writeFile(draft, JSON.stringify(value)); return await rename(draft, file); } catch (error) {
      if (pause < 1000 && /^E(PERM|BUSY|ACCES)$/.test((error as NodeJS.ErrnoException).code ?? "")) { await wait(pause); continue; }
      await rm(draft, { force: true }).catch(() => {});
      throw error;
    }
  }
  return {
    read: () => turn(read),
    /** `merge` gives null for no change. With `cache`, one that could not be written goes along with the next. */
    update: (merge: (current: T) => T | null) => turn(async () => {
      const current = await read(), next = merge(current);
      if (next === null && !unsaved) return current;
      const value = next === null ? current : next;
      if (!cache) await write(value);
      else {
        kept = { value };
        try { await write(value); unsaved = false; } catch { unsaved = true; }
      }
      return value;
    }),
  };
}

/** The same at once, of any file. Nothing where there is none. One that is only busy throws. */
export function readJsonSync<T extends object>(file: string): Partial<T> {
  let text = "";
  try { text = readFileSync(file, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return meant(file, text, raw => (raw ?? {}) as Partial<T>);
}

/** Writes `text` atomically via a sibling `.new` file, removing the staging file on failure. */
export function writeAtomicSync(file: string, text: string) {
  const next = file + ".new";
  mkdirSync(dirname(next), { recursive: true });
  try { writeFileSync(next, text); renameSync(next, file); } finally { rmSync(next, { force: true }); }
}
