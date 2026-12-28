import type { FolderEntry, Listing } from "../../core/shared/folders";
import { compareNames, isServerPath, THIS_PC } from "../../core/shared/folders";
import { ROW } from "../design/tokens";
import { monthDay, yearDay } from "../../core/shared/dates";
import { t } from "../../core/shared/words";

export type { Listing };
export const SORTS = ["name", "modified", "type", "size"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_LABELS: Record<Sort, string> = { name: t("Name"), modified: t("Modified"), type: t("Type"), size: t("Size") };
export const VIEWS = ["list", "details", "small", "medium", "large"] as const;
export type FolderView = (typeof VIEWS)[number];
export const VIEW_NAMES: Record<FolderView, string> = {
  list: t("List"), details: t("Details"), small: t("Small icons"), medium: t("Medium icons"), large: t("Large icons"),
};
export const VIEW_ICONS: Record<FolderView, string> = {
  list: "List", details: "LayoutList", small: "Grid3X3", medium: "LayoutGrid", large: "Image",
};
export const isGrid = (view: FolderView) => view === "small" || view === "medium" || view === "large";

export const columnCount = (view: FolderView, width: number) =>
  isGrid(view) ? Math.max(1, Math.floor(width / (view === "small" ? 72 : view === "medium" ? 104 : 148))) : 1;
export const photoSize = (cell: number) => Math.max(24, Math.min(256, cell - 12));
/**
 * How high one line of a view is. Every row has the same height, so that the list knows where each of
 * them is before drawing it: otherwise a fling ends at the last row drawn so far. `font` is the
 * phone's text size, `where` a third line with the folder a match is in. A phone's rows are the usual
 * `TOUCH` and `ROW` of common/look.tsx.
 */
export function rowHeight(view: FolderView, cell: number, font: number, compact = false, where = false) {
  if (isGrid(view)) return photoSize(cell) + 20 + Math.ceil(34 * font);
  return compact ? ROW - 40 + Math.ceil((where ? 58 : 40) * font) : 12 + Math.ceil((where ? 35 : 20) * font);
}

/** How much more a row needs that has its name in two lines. */
export const secondLine = (font: number) => Math.ceil(20 * font);
/** Whether a name needs more than `room`, which is told in letters as wide as they are high. Every row has to be measured before any is drawn, so it is a guess: one that is wrong is cut, or has some air. */
export function isLong(name: string, room: number) {
  if (name.length <= room || name.length * 0.5 > room) return name.length > room;
  let wide = 0;
  for (let i = 0; i < name.length; i++) wide += name.charCodeAt(i) > 0x10ff ? 0.94 : 0.56;
  return wide > room;
}

export interface FolderRow {
  entry: FolderEntry;
  /** A This PC row: a drive or a network folder, drawn with its own icon. */
  place?: "drive" | "network";
  /** Set for a search match: its folder, relative to the searched one. */
  where?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** With the time only where the year goes without saying. */
export function modified(ms: number, now = new Date()) {
  const d = new Date(ms), ago = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).toDateString() === d.toDateString();
  const time = ` ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return ago(0) ? t("Today{0}", time) : ago(1) ? t("Yesterday{0}", time) : d.getFullYear() === now.getFullYear() ? monthDay(d) + time : yearDay(d);
}


/** What is after the last dot, or nothing. */
export const typeOf = ({ name, kind }: FolderEntry) => kind === "file" && name.lastIndexOf(".") > 0 ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
const byType = (a: FolderEntry, b: FolderEntry) => { const [one, other] = [typeOf(a), typeOf(b)]; return one < other ? -1 : one > other ? 1 : 0; };
/** Folders are first, but where the newest is wanted: that is a file somebody has just made. */
const kindsIn = (sort: Sort, descending: boolean) => sort === "modified" && descending ? ["file", "directory"] as const : ["directory", "file"] as const;
export const compareEntries = (sort: Sort, descending: boolean) => (a: FolderEntry, b: FolderEntry) => {
  if (a.kind !== b.kind) return a.kind === kindsIn(sort, descending)[0] ? -1 : 1;
  const order = sort === "modified" ? a.modifiedAt - b.modifiedAt : sort === "size" ? a.size - b.size : sort === "type" ? byType(a, b) : compareNames(a.name, b.name);
  return (descending ? -order : order) || compareNames(a.name, b.name);
};

/** Sorted entries per listing and sort order; listings are immutable query results. */
const sortCache = new WeakMap<Listing, Record<string, FolderEntry[]>>();
/** The PC sends the folders first and each kind by name. So a phone never compares two names, which is by far the slowest part. */
export function sortedEntries(listing: Listing, sort: Sort, descending = sort !== "name"): FolderEntry[] {
  if (sort === "name" && !descending) return listing.entries;
  const orders = sortCache.get(listing) ?? {}, field = sort === "size" ? "size" : "modifiedAt", way = descending ? -1 : 1;
  sortCache.set(listing, orders);
  return orders[sort + descending] ??= kindsIn(sort, descending).flatMap(kind => {
    const entries = listing.entries.filter(entry => entry.kind === kind);
    if (sort === "type") {
      // Each name is taken apart once, and not at every step of a sort.
      const types = new Map<string, FolderEntry[]>();
      for (const entry of entries) { const type = typeOf(entry), alike = types.get(type); if (alike) alike.push(entry); else types.set(type, [entry]); }
      return [...types].sort(([a], [b]) => a < b ? -way : way).flatMap(([, alike]) => alike);
    }
    return sort === "name" ? entries.reverse() : entries.sort((a, b) => way * (a[field] - b[field]));
  });
}
/** Leaves the listing as it was when nothing in the folder has changed. React Query would find that out by making a copy of ten thousand files. */
export function keptListing(before: Listing | undefined, after: Listing): Listing {
  if (!before || before.entries.length !== after.entries.length || (["path", "parent", "home", "desktop", "platform"] as const).some(key => before[key] !== after[key])) return after;
  // Where a file is follows from its name. Only drives are called something else.
  const placed = after.path === THIS_PC;
  return after.entries.every((now, i) => {
    const was = before.entries[i];
    return now.name === was.name && now.size === was.size && now.modifiedAt === was.modifiedAt && now.kind === was.kind && now.count === was.count && (!placed || now.path === was.path);
  }) ? before : after;
}

/** What was typed or pasted. Windows copies a path with quotes around it. */
export const typedText = (text: string) => text.trim().replace(/^"(.+)"$/, "$1");
/** Paseo reports Windows paths with `\`; the panel works on `/` paths like the daemon returns. */
export const normalizePath = (path: string) => path.replace(/\\/g, "/");
/** The path as the host's own apps expect it: `C:\Users\...` on Windows. */
export const nativePath = (path: string, windows: boolean) => windows ? path.replace(/\//g, "\\") : path;
export const isAbsolutePath = (path: string) => /^(?:[A-Za-z]:)?\//.test(path);

export function parentOf(path: string): string {
  const head = path.replace(/([^:])\/$/, "$1").replace(/\/?[^/]*$/, "");
  return /^[A-Za-z]:$/.test(head) ? head + "/" : head || "/";
}
export const isWithin = (path: string, root: string) => path === root || path.startsWith(root.endsWith("/") ? root : root + "/");
/** Tells whether a path is one of `roots` or in one. A thousand picked items make a million pairs, so it looks up the few folders above each. */
export function withinAny(roots: string[]) {
  const known = new Set(roots);
  return (path: string) => {
    for (let at = path; ; at = parentOf(at)) {
      if (known.has(at)) return true;
      if (at === parentOf(at)) return false;
    }
  };
}

/** `path` relative to `root`, with `..` for the parts of `root` it is not inside. */
export function relativeTo(path: string, root: string): string {
  const from = root.split("/").filter(Boolean), to = path.split("/").filter(Boolean);
  let common = 0;
  while (common < from.length && from[common] === to[common]) common++;
  return [...from.slice(common).map(() => ".."), ...to.slice(common)].join("/") || ".";
}

export const THIS_PC_LABEL = t("This PC##2");
export const FILE_MANAGER_NAMES: Record<string, string> = { darwin: "Finder", win32: t("File Explorer") };

/** A folder for lists and menus: This PC, `C:\...` on Windows, `~/...` elsewhere. */
export function displayPath(path: string, home: string | undefined, windows: boolean): string {
  if (path === THIS_PC) return THIS_PC_LABEL;
  if (windows) return nativePath(path, true);
  return home && isWithin(path, home) ? "~" + path.slice(home.length) : path;
}

/**
 * The root's ancestors. On Windows: This PC, the drive or the server and its share, then each folder.
 * Elsewhere they start at `~` when the root is inside the home folder, else at `/`.
 */
export function breadcrumbSegments(root: string, home: string | undefined, windows: boolean) {
  const segments = windows ? [{ label: THIS_PC_LABEL, path: THIS_PC }] : [];
  if (root === THIS_PC) return segments;
  const [share, server] = windows && /^(\/\/[^/]+)(?:\/[^/]+)?/.exec(root) || [];
  if (server) segments.push({ label: server.slice(2), path: server });
  if (isServerPath(root)) return segments;
  const drive = /^[A-Za-z]:\//.exec(root)?.[0], inHome = !windows && home !== undefined && isWithin(root, home);
  const base = inHome ? home : share ?? drive ?? "/";
  segments.push({ label: inHome ? "~" : share ? share.slice(server.length + 1) : drive ? drive.slice(0, 2) : "/", path: base });
  let path = base.replace(/\/$/, "");
  for (const label of root.slice(base.length).split("/").filter(Boolean)) segments.push({ label, path: path += "/" + label });
  return segments;
}
