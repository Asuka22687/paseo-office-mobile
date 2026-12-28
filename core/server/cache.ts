import { readdir, rm, lstat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** How long backups, picture copies and page images stay on disk after their last use. */
const CACHE_DAYS = 30;
/** The most bytes of what is made again from the file it is of, however lately it was used. A model takes up to 60 MB, and a day of work opens many. */
export const CACHE_BYTES = 1024 ** 3;

/** A folder for this plugin's files on the host: `%LOCALAPPDATA%\paseo-office\<name>`. */
export function officeCacheDir(name: string): string {
  return join(process.env.LOCALAPPDATA ?? tmpdir(), "paseo-office", name);
}

/** Refresh the retention clock without blocking the reader. */
export function touchCache(path: string) {
  const now = new Date();
  return utimes(path, now, now).catch(() => undefined);
}

// Only plugin cache roots use this map. A burst of conversions needs one scan.
const lastSweep = new Map<string, number>();
export async function pruneOlderThan(directory: string, days = CACHE_DAYS, directoriesOnly = false, room = Infinity): Promise<void> {
  const now = Date.now();
  const last = lastSweep.get(directory);
  if (last !== undefined && now >= last && now - last < 3_600_000) return;
  lastSweep.set(directory, now);
  const cutoff = now - days * 86_400_000, kept: { path: string; used: number }[] = [];
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    const path = join(directory, name);
    const info = await lstat(path).catch(() => null);
    if (!info || info.isSymbolicLink() || (directoriesOnly && !info.isDirectory())) continue;
    if (info.mtimeMs < cutoff) await rm(path, { recursive: true, force: true }).catch(() => undefined);
    else kept.push({ path, used: info.mtimeMs });
  }
  if (room === Infinity) return;
  for (const { path } of kept.sort((a, b) => b.used - a.used)) {
    for (const file of await readdir(path, { recursive: true, withFileTypes: true }).catch(() => [])) if (file.isFile()) room -= (await lstat(join(file.parentPath, file.name)).catch(() => null))?.size ?? 0;
    if (room < 0) await rm(path, { recursive: true, force: true }).catch(() => undefined);
  }
}
