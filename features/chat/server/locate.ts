import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isDrivePath, isGap, isSharePath, type Place, slashed, withoutMark } from "../shared/paths";
import { extensionOf } from "../../../core/shared/file-types";
import type { locateRpc } from "../shared";
import { hostPath, toClient } from "../../../core/server/paths";
import { type Handler, within } from "../../../core/server/reads";

/**
 * Finds what an AI meant by the paths in its messages. It only looks at names; no file is opened.
 * All reads go one after the other, as the daemon's own work shares the few threads Node has for them.
 */
const FRESH_MS = 60_000, SLOW_MS = 2_000, WALK_MS = 1_500, WALK_FOLDERS = 3_000, WALK_ITEMS = 40_000, WALK_DEPTH = 8;
const ILLEGAL = /[<>:"|?*\0-\x1f]/, DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
/** Folders nobody means, with more in them than all others together. */
const SKIPPED = new Set(["node_modules", ".git", ".svn", "__pycache__", ".venv", "venv", "$recycle.bin", "system volume information", "@recently-snapshot", "@recycle"]);

/** Drives that did not answer in time, such as a mapped folder of a server that is away. */
const slow = new Map<string, number>();
const driveOf = (path: string) => path.slice(0, isSharePath(path) ? path.indexOf("/", 2) + 1 || undefined : 2).toLowerCase();
/** Whether the text of a chat alone may lead there. Windows tells a server who the user is, so only the one that the folder of the chat is on is asked. */
const near = (path: string, base: string) => !isSharePath(path) || driveOf(path) === driveOf(base);

async function look(path: string, pressed: boolean): Promise<Place | null> {
  const names = path.split("/").slice(isSharePath(path) ? 2 : 1), drive = driveOf(path);
  if (names.some(name => ILLEGAL.test(name) || DEVICE.test(name))) return null;
  if (!pressed && (slow.get(drive) ?? 0) > Date.now()) return null;
  try {
    const real = hostPath(path), found = await within(stat(real), pressed ? 10_000 : SLOW_MS);
    if (!found) { slow.set(drive, Date.now() + FRESH_MS); return null; }
    return found.isDirectory() || found.isFile() ? { path: toClient(real), directory: found.isDirectory() } : null;
  } catch { return null; }
}

/** What was found lately for each chat, newest first. A shortened path mostly means one of these. */
const lately = new Map<string, string[]>();
function remember(chat: string, { path }: Place) {
  const known = lately.get(chat) ?? [];
  lately.delete(chat);
  lately.set(chat, [path, ...known.filter(one => one !== path)].slice(0, 60));
  if (lately.size > 50) lately.delete(lately.keys().next().value!);
}

type Item = { names: string[]; directory: boolean };
/** By what of a name has to be the same: a message may ask for a hundred names, and comparing each with tens of thousands took a second. */
type Tree = Map<string, Item[]>;
const trees = new Map<string, { at: number; items: Promise<Tree> }>();
/** Everything below a folder, the nearest first, as far as a short look gets. */
function tree(root: string): Promise<Tree> {
  const kept = trees.get(root);
  if (kept && Date.now() - kept.at < FRESH_MS) return kept.items;
  const items = walk(root);
  trees.delete(root);
  trees.set(root, { at: Date.now(), items });
  if (trees.size > 4) trees.delete(trees.keys().next().value!);
  return items;
}
async function walk(root: string): Promise<Tree> {
  const items: Tree = new Map(), folders: string[][] = [[]], end = Date.now() + WALK_MS;
  for (let i = 0, count = 0; i < folders.length && i < WALK_FOLDERS && count < WALK_ITEMS && Date.now() < end; i++) {
    const names = folders[i];
    const inside = await within(readdir(hostPath([root.replace(/\/$/, ""), ...names].join("/") + "/"), { withFileTypes: true }), SLOW_MS).catch(() => []);
    if (!inside) break;
    for (const entry of inside) {
      const directory = entry.isDirectory();
      if (!directory && !entry.isFile() || directory && SKIPPED.has(entry.name.toLowerCase())) continue;
      const item = { names: [...names, entry.name], directory }, key = bare(entry.name).rest, same = items.get(key);
      count++;
      if (same) same.push(item); else items.set(key, [item]);
      if (directory && item.names.length < WALK_DEPTH) folders.push(item.names);
    }
  }
  return items;
}

const FRONT = /^[\d\s._()[\]-]+(?=[^\d\s._()[\]-])/;
/** A name without the number or date in front, that number, and its small letters. */
function bare(name: string) {
  const all = name.normalize("NFC").toLowerCase(), front = FRONT.exec(all)?.[0] ?? "";
  // A date may be written with or without what divides it, but `1-2` is not `12`.
  const digits = front.match(/\d+/g) ?? [];
  return { all, number: digits.join(digits.join("").length < 6 ? "-" : ""), rest: all.slice(front.length) };
}
/**
 * How well a name fits a wanted one: 0 as written, 1 but for the number or date in front that people leave out (`2_대본` is meant by
 * `대본`), null not at all. An explicit number must match. A name like `04.png` must match in full.
 */
function alike(name: string, wanted: string): 0 | 1 | null {
  const a = bare(name), b = bare(wanted);
  if (a.all === b.all) return 0;
  if (a.rest !== b.rest || [extensionOf(a.all), extensionOf(b.all)].includes(a.rest)) return null;
  return b.number && a.number !== b.number ? null : 1;
}
/** How well names end with the wanted ones, others between them allowed: 0 as written, 1 loosely, null not at all. */
function fits(names: string[], wanted: string[]): 0 | 1 | null {
  let at = names.length - 1, loose: 0 | 1 = 0;
  for (let i = wanted.length - 1; i >= 0; i--, at--) {
    for (;; at--) {
      if (at < 0) return null;
      const like = alike(names[at], wanted[i]);
      if (like !== 0) loose = 1;
      if (like !== null) break;
      // The last name must be there. Folders before it may have been left out.
      if (i === wanted.length - 1) return null;
    }
  }
  return loose;
}

function common(all: string[][]): string[] {
  const [first, ...rest] = all;
  let same = 0;
  while (same < first.length - 1 && rest.every(names => names[same] === first[same])) same++;
  return first.slice(0, same);
}

/** The place below `root` that a shortened path means, from the names given. Unclear ones lead to the folder that holds them all, or nowhere. */
async function below(root: string, wanted: string[], hints: string[]): Promise<Place | null> {
  const start = root.replace(/\/$/, "");
  const hinted = async (how: 0 | 1) => {
    for (const hint of hints) {
      if (!hint.toLowerCase().startsWith(start.toLowerCase() + "/")) continue;
      const names = hint.slice(start.length + 1).split("/");
      for (let count = names.length; count > 0; count--) {
        if (fits(names.slice(0, count), wanted) !== how) continue;
        const place = await look([start, ...names.slice(0, count)].join("/"), false);
        if (place) return place;
      }
    }
    return null;
  };
  const named = await hinted(0) ?? (isSharePath(root) ? await hinted(1) : null);
  if (named || isSharePath(root)) return named;
  const last = wanted[wanted.length - 1], file = !!extensionOf(last), found: { item: Item; loose: 0 | 1 }[] = [];
  for (const item of (await tree(root)).get(bare(last).rest) ?? []) {
    const loose = fits(item.names, wanted);
    if (loose !== null) found.push({ item, loose });
  }
  const exact = found.filter(one => !one.loose), best = exact.length ? exact : found;
  // What the chat was about only means something else where nothing has the name as it is written.
  const meant = exact.length ? null : await hinted(1);
  if (meant) return meant;
  if (best.length === 1) return { path: [start, ...best[0].item.names].join("/"), directory: best[0].item.directory };
  const shared = best.length && !file ? common(best.map(one => one.item.names)) : [];
  return shared.length ? { path: [start, ...shared].join("/"), directory: true } : null;
}

/** The user's own folder holds everything, and a file right in it is hardly meant. */
const HOME = slashed(homedir()).toLowerCase();
/**
 * The file of this name where the AI has worked, by the paths it used, the newest first: that very file, else one in those folders
 * or the ones above them. For a pressed link their repositories are searched through as well.
 */
async function worked(names: string[], used: string[], pressed: boolean): Promise<Place | null> {
  for (const path of used) {
    const place = fits(path.split("/"), names) === 0 && await look(path, false);
    if (place) return place;
  }
  const seen = new Map<string, string>();
  for (const path of used) for (let folder = path; folder.length > 2 && seen.size < 300; folder = folder.slice(0, folder.lastIndexOf("/"))) {
    const key = folder.toLowerCase();
    if (seen.has(key) || key === HOME) break;
    seen.set(key, folder);
    const place = await look(folder + "/" + names.join("/"), false);
    if (place) return place;
  }
  let left = pressed ? 2 : 0;
  for (const folder of left ? seen.values() : []) if (await look(folder + "/.git", false)) {
    const place = await below(folder, names, used);
    if (place || !--left) return place;
  }
  return null;
}

async function find(path: string, base: string, hints: string[], pressed: boolean, said: () => Promise<string[]>): Promise<Place | null> {
  const whole = isDrivePath(path) || isSharePath(path);
  if (whole) {
    const names = path.split("/"), gap = names.findIndex(isGap);
    if (!pressed && !near(path, base)) return null;
    if (gap < 0) {
      const place = await look(path, pressed), start = base.replace(/\/$/, "") + "/";
      // `[할 일](TODO.md)` comes with the folder of the chat before it, whether it is there or not.
      const named = !place && pressed && base && path.toLowerCase().startsWith(start.toLowerCase());
      return named ? find(path.slice(start.length), base, hints, pressed, said) : place;
    }
    const start = names.slice(0, gap).join("/"), wanted = names.slice(gap).filter(name => name && !isGap(name));
    const folder = wanted.length ? await look(start + (gap === 1 ? "/" : ""), pressed) : null;
    return folder?.directory ? below(folder.path, wanted, hints) : null;
  }
  const marked = /^~\//.test(path), names = (marked ? withoutMark(path) : path).split("/").filter(name => name && name !== ".");
  if (!names.length) return null;
  const rest = names.join("/");
  if (names.some(isGap) || !base) {
    const wanted = names.filter(name => !isGap(name));
    return base && wanted.length && !wanted.includes("..") ? below(base, wanted, hints) : null;
  }
  // As written: from the folder itself, and from those around it, whose name may be given as well.
  for (let folder = base, up = 0; up < 5; up++) {
    const place = await look(folder.replace(/\/$/, "") + "/" + rest, pressed);
    if (place) return place;
    const cut = folder.replace(/\/$/, "").lastIndexOf("/");
    if (cut < 2 || isSharePath(folder) && folder.indexOf("/", 2) === cut) break;
    folder = folder.slice(0, cut) + (cut === 2 ? "/" : "");
  }
  const home = marked ? await look(slashed(homedir()) + "/" + rest, pressed) : null;
  if (home) return home;
  // English names without an extension are as often code as a path, and not worth a search.
  const file = !!extensionOf(rest);
  if (names.includes("..") || !(marked || /[가-힣]/.test(rest) || file)) return null;
  // What was pressed before, and what the AI worked with, may be on any server.
  return file && await worked(names, [...await said(), ...hints].filter(one => pressed || near(one, base)), pressed) || below(base, names, hints);
}

/** `said` tells the paths the AI's tools were given in this chat, the newest first. It is only asked for a file that is not in the folder of the chat. */
export const locate = async ({ base, chat = "", paths, pressed = false }: Parameters<Handler<typeof locateRpc>>[0], said: () => Promise<string[]> = async () => []) => {
  let from = "";
  try { from = base ? toClient(hostPath(base)) : ""; } catch { /* Only whole paths can be found. */ }
  // Several chats may go on in one folder, each about something else.
  const key = chat + "\n" + from.toLowerCase(), all = paths.map(slashed), found = new Map<string, Place | null>();
  // Whole paths first: the shortened ones beside them mostly mean the same place.
  const whole = (path: string) => isDrivePath(path) || isSharePath(path);
  for (const path of [...all.filter(whole), ...all.filter(path => !whole(path))]) {
    if (found.has(path)) continue;
    const place = await find(path, from, lately.get(key) ?? [], pressed, said);
    found.set(path, place);
    if (place) remember(key, place);
  }
  return all.map(path => found.get(path) ?? null);
};
