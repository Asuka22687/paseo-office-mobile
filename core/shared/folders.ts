import { defineRpc } from "../../host/contract";
import { z } from "zod";
import { DOCUMENT_EXTENSIONS, EXCEL_EXTENSIONS, MEDIA_TYPES, extensionOf } from "./file-types";
import { repeatable } from "./repeat";

const text = z.string();
const flag = z.boolean();
export const folderPanelParams = z.object({ path: text.optional(), /** What to go to in it. */ show: text.optional() });

/** A virtual folder that lists the host's drives on Windows (This PC). */
export const THIS_PC = "::this-pc";
/** A whole file server such as `//192.168.0.2`, which lists its shares. */
export const isServerPath = (path: string) => /^\/\/[^/]+$/.test(path);

export const downloadsRpc = defineRpc({
  name: "folders.downloads",
  input: z.object({}),
  output: text,
});

const entrySchema = z.object({
  name: text,
  path: text,
  kind: z.enum(["directory", "file"]),
  size: z.number(),
  /** Milliseconds since the epoch. */
  modifiedAt: z.number(),
  /** How much a folder holds, where that was quick to see. */
  count: z.number().optional(),
});

export type FolderEntry = z.infer<typeof entrySchema>;

export const shortcutRpc = defineRpc({
  name: "folders.shortcut",
  input: z.object({ path: text.min(1) }),
  output: z.object({ path: text, directory: flag }),
});

export const PHOTO_EXTENSIONS = ["jpg", "jpeg", "jfif", "png", "gif", "bmp", "tif", "tiff", "webp", "heic", "heif", "avif"];
export const photo = { test: (path: string) => PHOTO_EXTENSIONS.includes(extensionOf(path)) };
export const thumbBatchSize = 12;
const previews = new Set([...DOCUMENT_EXTENSIONS, ...EXCEL_EXTENSIONS, ...MEDIA_TYPES.keys(), "dwg", "psd", "ico", "jxr", "dng", "cr2", "nef", "arw"]);
export function canPreview(path: string) {
  return photo.test(path) || previews.has(extensionOf(path));
}
export const thumbnailsRpc = defineRpc({
  name: "folders.thumbnails",
  input: z.object({ paths: z.array(text.min(1)).min(1).max(thumbBatchSize), size: z.enum(["row", "large", "full"]).optional() }),
  output: z.array(text.nullable()),
});

const target = z.object({ path: text.min(1) });
export const iniRpc = defineRpc({
  name: "folders.ini", input: target, output: z.object({ content: text, encoding: text, truncated: flag }),
});
export const propertiesRpc = defineRpc({
  name: "folders.properties", input: target,
  output: z.object({ size: z.number(), files: z.number(), directories: z.number(), partial: flag,
    modifiedAt: z.number(), createdAt: z.number(), directory: flag, version: text }),
});
const versioned = target.extend({ version: text.min(1) });
/** A file piece by piece in base64, for a phone that hands a copy to another of its apps. All of them are of the `version` that came with the first. */
export const pieceRpc = repeatable(defineRpc({
  name: "folders.piece", input: target.extend({ version: text.optional(), index: z.number().int().min(0) }),
  output: z.object({ version: text, pieces: z.number(), data: text }),
}));

/** The most items one copy, move or deletion accepts. */
export const batchLimit = 1000;
const paths = z.array(text.min(1)).min(1).max(batchLimit);
/** The versions the user is about to confirm; recycling refuses anything that changed since. */
export const inspectRpc = defineRpc({
  name: "folders.inspect", input: z.object({ paths }),
  output: z.array(z.object({ path: text, version: text, directory: flag, size: z.number() })),
});
export const recycleRpc = defineRpc({
  name: "folders.recycle", input: z.object({ items: z.array(versioned).min(1).max(batchLimit) }), output: flag,
});
/** Starts a copy or move and returns a job for `folders.job`. Never overwrites. `name` is for a single item. */
export const transferRpc = defineRpc({
  name: "folders.transfer", input: z.object({ mode: z.enum(["copy", "move"]), paths, to: text.min(1), name: text.max(255).optional() }), output: text,
});
const job = z.object({ id: text.min(1) });
/** `result` is null while the work goes on, then the folder that was filled or made, or the files made, one a line. */
export const jobRpc = defineRpc({
  name: "folders.job", input: job, output: z.object({ result: text.nullable(), percent: z.number().nullable() }),
});
export const jobStopRpc = defineRpc({ name: "folders.job-stop", input: job, output: flag });
/** Puts what a finished move took back where it was. Returns a new job. */
export const jobUndoRpc = defineRpc({ name: "folders.job-undo", input: job, output: text });

/** What was used last of each kind, newest first: folders files were put into, searches, and what else a feature keeps. Adds what is given. */
export const recentRpc = defineRpc({ name: "folders.recent", input: z.record(text.regex(/^[a-zA-Z]{1,30}$/), text.max(4096).optional()), output: z.record(text, z.array(text)) });
const named = target.extend({ name: text.min(1).max(255) });
export const renameRpc = defineRpc({ name: "folders.rename", input: named, output: text });
export const createRpc = defineRpc({ name: "folders.create", input: named, output: text });

/** Registers a folder as a Paseo project and returns that project. */
export const projectRpc = defineRpc({ name: "folders.project", input: target, output: z.object({ id: text, name: text }) });

/** The id of this plugin's source in the composer's attachment menu. */
export const ATTACHMENTS = "pc-files";
const attachment = z.object({ id: text, identifier: text, title: text, subtitle: text, url: text, text, resourceType: text });
/** Files as Paseo composer attachments: the agent on this PC gets the path, never the bytes. */
export const attachRpc = defineRpc({
  name: "folders.attach", input: z.object({ paths }),
  output: z.object({ items: z.array(attachment), skipped: z.array(text) }),
});
export const attachSearchRpc = defineRpc({
  name: "folders.attach-search", input: z.object({ query: text }), output: z.object({ items: z.array(attachment) }),
});
export const archiveRpc = defineRpc({
  name: "folders.archive", input: target,
  /** `left`: how many links and names without a place in a folder of Windows are left out. */
  output: z.object({ version: text, left: z.number().optional(), entries: z.array(z.object({ path: text, size: z.number(), directory: flag })) }),
});
export const extractRpc = defineRpc({
  name: "folders.extract", input: versioned.extend({ to: text.optional() }), output: text,
});

/** What a folder holds: folders first, names set apart by the one sign no name may contain. */
const packed = z.object({ folders: z.number(), names: text, sizes: z.array(z.number()), times: z.array(z.number()), paths: z.array(text).optional(),
  /** Of each folder, -1 where it is not known. */ counts: z.array(z.number()).optional() });

/**
 * Lists one directory on the daemon host. `~` and `~/...` expand to the daemon user's home.
 * Paths always use `/` separators (`C:/Users/...` on Windows); `THIS_PC` lists the drives.
 */
export const listDirectoryRpc = defineRpc({
  name: "folders.list",
  input: z.object({
    path: text.min(1),
    showHidden: flag,
    /**
     * False skips reading each entry's size and modified time, which a name-sorted tree does not
     * use and which is slow on network folders; both are then 0. Defaults to true.
     */
    details: flag.optional(),
  }),
  output: z.object({
    path: text,
    parent: text.nullable(),
    /** The daemon user's home, so the client can show `~` paths. */
    home: text,
    /** The daemon user's Desktop folder, when it exists. */
    desktop: text.nullable().optional(),
    /** The daemon's `process.platform`, to name its file manager. */
    platform: text,
    ...packed.shape,
  }),
});
export interface Listing extends Omit<z.infer<typeof listDirectoryRpc.output>, keyof z.infer<typeof packed>> {
  /** Folders first, each by name. The panel sorts by the chosen column. */
  entries: FolderEntry[];
}

// Names in File Explorer's order: "보고서 2" before "보고서 10", upper and lower case together.
// Always that of English: a Korean one puts Hangul before the Latin letters, and Windows behind them, also in Korean.
// One shared collator is also much quicker than localeCompare, which sets one up for every pair.
const collator = typeof Intl !== "undefined" && typeof Intl.Collator === "function" ? new Intl.Collator("en", { numeric: true, sensitivity: "base" }) : null;
export const compareNames = (a: string, b: string) => collator ? collator.compare(a, b) : a.localeCompare(b);

/** A phone gets a third of the text this way, checks a few lists instead of every entry and finds the names in order. */
export function packListing({ entries, ...listing }: Listing) {
  // This PC keeps its drives before the network folders.
  const inOrder = (kind: FolderEntry["kind"]) => entries.filter(entry => entry.kind === kind).sort((a, b) => listing.path === THIS_PC ? 0 : compareNames(a.name, b.name));
  const folders = inOrder("directory"), all = [...folders, ...inOrder("file")];
  const plain = all.every(entry => !entry.size && !entry.modifiedAt), prefix = listing.path.endsWith("/") ? listing.path : listing.path + "/";
  return { ...listing, folders: folders.length, names: all.map(entry => entry.name).join("/"),
    sizes: plain ? [] : all.map(entry => entry.size), times: plain ? [] : all.map(entry => Math.floor(entry.modifiedAt)),
    // Drives and network folders are not named after the place that lists them.
    paths: all.some(entry => entry.path !== prefix + entry.name) ? all.map(entry => entry.path) : undefined,
    counts: folders.some(({ count }) => count !== undefined) ? folders.map(({ count = -1 }) => count) : undefined };
}
export function openListing({ folders, names, sizes, times, paths, counts, ...listing }: z.infer<typeof listDirectoryRpc.output>): Listing {
  const prefix = listing.path.endsWith("/") ? listing.path : listing.path + "/";
  return { ...listing, entries: names ? names.split("/").map((name, i) => ({ name, path: paths?.[i] ?? prefix + name,
    kind: i < folders ? "directory" : "file", size: sizes[i] ?? 0, modifiedAt: times[i] ?? 0, ...(counts?.[i] ?? -1) >= 0 && { count: counts![i] } })) : [] };
}

/** Opens a path with an app on the daemon host. Only used when the daemon runs on this computer. */
export const openLocalRpc = defineRpc({
  name: "folders.open-local",
  input: z.object({ editorId: text.min(1), path: text.min(1) }),
  output: z.object({ opened: flag }),
});

/** What a search box holds: several things to find, set apart by commas. */
export function searchTerms(query: string): string[] {
  const seen = new Set<string>();
  return query.split(/[,，、\n]/).map(term => term.trim().replace(/\s+/g, " "))
    .filter(term => term && !seen.has(term.toLowerCase()) && seen.add(term.toLowerCase())).slice(0, 500);
}

export type SearchMatch = FolderEntry & { directory: string };
/** An answer with whole paths. While a search goes on, unchanged matches stay the very same list. */
export function openSearch({ matches, base, ...reply }: z.infer<typeof searchRpc.output>, before: SearchMatch[] = []) {
  return { ...reply, matches: matches?.map((match): SearchMatch => ({ ...match, path: [base, match.directory, match.name].filter(Boolean).join("/") })) ?? before };
}

/** The most matches one search shows. */
export const searchLimit = 2000;
/**
 * Finds files and folders under `root` by part of their names. Words of one term must all be there, and
 * one with a slash looks at the path. The answer comes at once from what is known. While `done` is
 * false the PC is still looking, and asking again brings more.
 */
export const searchRpc = defineRpc({
  name: "folders.search",
  input: z.object({
    root: text.min(1),
    query: text.min(1).max(20_000),
    showHidden: flag,
    sort: z.enum(["name", "modified", "size"]).optional(),
    descending: flag.optional(),
    /** Only matches of this term, by its place in the query. */
    only: z.number().int().optional(),
    limit: z.number().int().min(1).max(searchLimit).optional(),
    /** `stop` ends the looking, `again` checks everything anew. */
    mode: z.enum(["stop", "again"]).optional(),
    /** The `tag` of the matches already here. The same ones are then not sent again. */
    have: text.optional(),
  }),
  output: z.object({
    /** `directory` is the match's folder relative to `root`, empty at the root. Null when they are those of `have`. */
    matches: z.array(entrySchema.omit({ path: true }).extend({ directory: text })).nullable(),
    tag: text,
    /** Where `root` is, for the paths of the matches. */
    base: text,
    terms: z.array(z.object({ text, count: z.number() })),
    total: z.number(),
    /** Names searched so far, and folders this round has looked into or has left. */
    files: z.number(), looked: z.number(), left: z.number(),
    /** Everything was seen before; only changes are being looked for. */
    refreshing: flag,
    done: flag,
    /** The server is away and the answer comes from what was kept of it. */
    offline: flag,
  }),
});
