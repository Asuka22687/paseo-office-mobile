import { execFile, spawn, type SpawnOptions } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { RpcInput } from "../../../host/contract";
import type { Handler } from "../reads";
import { type FolderEntry, isServerPath, type Listing, type listDirectoryRpc, type openLocalRpc, THIS_PC } from "../../shared/folders";
import { DOCUMENT_EXTENSIONS, EXCEL_EXTENSIONS, extensionOf } from "../../shared/file-types";
import type { documentShowRpc } from "../../shared/office";
import { hostPath, knownFolder, toClient, WINDOWS } from "../paths";
import { starting } from "../program";
import { listFolder, PROBLEMS, running, shares } from "./search";
import { t } from "../../shared/words";

const FRESH_MS = 60_000;

/** What a Windows program prints, or null. Windows sometimes refuses to start any, which must not take a listing along. */
const output = (exe: string, args: string[], timeout: number) => new Promise<string | null>(done => {
  try { execFile(exe, args, { windowsHide: true, timeout, encoding: "utf8" }, (error, stdout) => done(error ? null : stdout)); }
  catch { done(null); }
});

const place = (name: string, path: string, modifiedAt = 0): FolderEntry => ({ name, path, kind: "directory", size: 0, modifiedAt });

/** Windows may ask each server first. The drives do not wait long for that. */
const NETWORK_PLACES_WAIT_MS = 4_000;
let places: { at: number; loading: Promise<FolderEntry[]>; known?: FolderEntry[] } | undefined;
const NETWORK_PLACES = [
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
  "$sh = New-Object -ComObject Shell.Application",
  "$out = @()",
  "$quick = $sh.Namespace('shell:::{679f85cb-0220-4080-b29b-5540cc05aab6}')",
  "if ($quick) { foreach ($i in $quick.Items()) { if ($i.IsFolder -and $i.Path -like '\\\\*' -and $i.ExtendedProperty('System.Home.IsPinned')) { $out += [pscustomobject]@{ name = $i.Name; path = $i.Path } } } }",
  "$net = $sh.Namespace((Join-Path $env:APPDATA 'Microsoft\\Windows\\Network Shortcuts'))",
  "if ($net) { foreach ($i in $net.Items()) { if ($i.IsLink) { $t = $i.GetLink.Target.Path; if ($t -like '\\\\*') { $out += [pscustomobject]@{ name = $i.Name; path = $t } } } } }",
  "ConvertTo-Json -InputObject @($out) -Compress",
].join("; ");

/**
 * Network folders the user keeps in File Explorer: folders pinned to Quick access that
 * live on a share, plus Network locations shortcuts. Mapped network drives already list as drives.
 * After the first time the known ones answer at once, while new ones load for the next look.
 */
function networkPlaces(): Promise<FolderEntry[]> {
  if (!places || Date.now() - places.at > FRESH_MS) {
    const known = places?.known, mine = places = { at: Date.now(), known, loading: Promise.resolve(known ?? []) };
    mine.loading = output("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", NETWORK_PLACES], 15_000).then(text => {
      const found = new Map<string, FolderEntry>();
      for (const { name, path } of JSON.parse(text!.trim() || "[]") as { name?: unknown; path?: unknown }[]) {
        if (typeof name !== "string" || typeof path !== "string") continue;
        const at = toClient(path);
        if (!found.has(at.toLowerCase())) found.set(at.toLowerCase(), place(name, at));
      }
      return mine.known = [...found.values()];
    }).catch(() => { mine.at = 0; return known ?? []; });
  }
  const { known, loading } = places;
  return known ? Promise.resolve(known) : Promise.race([loading, new Promise<FolderEntry[]>(done => setTimeout(done, NETWORK_PLACES_WAIT_MS, []))]);
}

let desktopCache: Promise<string | null> | undefined;
function desktopPath(): Promise<string | null> {
  return desktopCache ??= (async () => {
    const usual = join(homedir(), "Desktop");
    for (const path of [await knownFolder("Desktop"), usual])
      if (await stat(path).then(info => info.isDirectory(), () => false)) {
        // Windows may have been too busy to say where it really is. This place is on the disk and quick to look at again.
        if (path === usual) desktopCache = undefined;
        return toClient(path);
      }
    return null;
  })().catch(() => { desktopCache = undefined; return null; });
}

/** Looks at this many entries of a folder at once; more only queues up behind Node's file threads. */
const STAT_PARALLEL = 32;
/** Longer folders are read by the search program, which gets sizes and times together with the names. Starting it takes as long as these. */
const LONG_FOLDER = 2000, LONG_WHILE_RUNNING = 500;

/** Runs `task` over `items`, at most `limit` at a time, keeping their order. */
export async function mapLimited<T, R>(items: T[], limit: number, task: (item: T) => R | Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      const result = task(items[index]);
      results[index] = result instanceof Promise ? await result : result;
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

let mapped: { at: number; letters: Promise<Set<string>> } | undefined;
/** Letters of network drives. Windows remembers them, so a server that is away need not be asked. */
function mappedDrives() {
  const before = mapped?.letters;
  // Where it could not be asked, what it said before still holds.
  const letters = output("reg.exe", ["query", "HKCU\\Network"], 3000).then(text => text === null && before || new Set([...(text ?? "").matchAll(/\\Network\\([a-z])\s*$/gim)].map(match => match[1].toUpperCase())));
  mapped = { at: Date.now(), letters };
  return letters;
}
async function onServer(path: string) {
  if (path.startsWith("\\\\")) return true;
  const letter = path[0]?.toUpperCase();
  if (path[1] !== ":" || letter === process.env.SystemDrive?.[0]?.toUpperCase()) return false;
  const known = mapped;
  // Starting a program takes fifty times as long as reading a folder. It is asked again behind the answer.
  if (known && Date.now() - known.at > FRESH_MS) { known.at = Date.now(); setTimeout(mappedDrives, 100); }
  return (await (known?.letters ?? mappedDrives())).has(letter);
}

/** What the first folder and the first look at This PC would wait for, as Windows tells it through programs. */
export const placesAhead = () => { void desktopPath(); void mappedDrives(); void networkPlaces(); };

async function listDrives(): Promise<FolderEntry[]> {
  // As in `onServer`. The next look knows of a drive that was taken away since.
  const known = mapped?.letters, remote = await (known ?? mappedDrives());
  if (known) setTimeout(mappedDrives, 100);
  const drives = await Promise.all(Array.from({ length: 26 }, async (_, index) => {
    const letter = String.fromCharCode(65 + index);
    // Looking at a drive whose server is away takes 20 seconds. Explorer lists it without looking, too.
    const info = remote.has(letter) ? { mtimeMs: 0 } : await stat(`${letter}:\\`).catch(() => null);
    return info && place(`${letter}:`, `${letter}:/`, info.mtimeMs);
  }));
  return drives.filter(drive => drive !== null);
}

function explain(error: NodeJS.ErrnoException) {
  if (error.code === "EPERM" || error.code === "EACCES") return Error(t("No permission to view this folder."));
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return Error(t("Folder not found. Check the path and PC network."));
  return error;
}

/** So long the names wait for what each folder holds. Where the disk has to look for that, the rest is left out. */
const COUNT_MS = 120;
/** Two at a time, less those that have not answered lists before: such a one, as in a cloud, holds a thread that all files are read with. */
let silent = 0;
async function count(folders: FolderEntry[], parent: string, shown: (name: string) => boolean) {
  let late = false, open = 0;
  const all = mapLimited(folders, 2 - silent, async folder => {
    if (late) return;
    open++;
    const names = await readdir(parent + folder.name).catch(() => undefined);
    open--;
    if (late) silent--; else if (names) folder.count = names.filter(shown).length;
  });
  await new Promise<void>(done => { const timer = setTimeout(done, COUNT_MS); void all.then(() => { clearTimeout(timer); done(); }); });
  late = true;
  silent += open;
}

export const listDirectory = async ({ path, showHidden, details = true }: RpcInput<typeof listDirectoryRpc>): Promise<Listing> => {
  const desktop = desktopPath(), shared = { home: toClient(homedir()), platform: process.platform };
  if (path === THIS_PC) {
    if (WINDOWS) {
      const [drives, network] = await Promise.all([listDrives(), networkPlaces()]);
      return { ...shared, desktop: await desktop, path: THIS_PC, parent: null, entries: [...drives, ...network] };
    }
    path = "/";
  }
  const absolute = hostPath(path), base = toClient(absolute);
  if (WINDOWS && isServerPath(base)) {
    const entries = (await shares(absolute)).map(name => place(name, base + "/" + name));
    return { ...shared, desktop: await desktop, path: base, parent: THIS_PC, entries };
  }
  // Dirent names are single components. Normalize each prefix once, including drive roots.
  const prefix = base.endsWith("/") ? base : base + "/", native = join(absolute, "./"), parent = dirname(absolute);
  let parentPath: string | null = toClient(parent);
  // A share's parent is its server and a drive's is This PC; the filesystem root has none elsewhere.
  if (parent === absolute) parentPath = !WINDOWS ? null : base.startsWith("//") ? base.slice(0, base.indexOf("/", 2)) : THIS_PC;
  async function inspect(entry: FolderEntry) {
    const path = native + entry.name;
    // Broken links keep their own metadata, and what Windows keeps closed its name. Skip entries removed after readdir.
    const info = await stat(path).catch(() => lstat(path)).catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? null : undefined);
    // A name with half an emoji cannot be passed on, and only seems to be gone.
    if (!info) return info === null && !entry.name.includes("\ufffd") ? null : entry;
    entry.kind = info.isDirectory() ? "directory" : "file";
    if (details) {
      entry.size = info.size;
      entry.modifiedAt = info.mtimeMs;
    }
    return entry;
  }
  const shown = (name: string) => showHidden || !name.startsWith(".") || /\.ini$/i.test(name);
  const answer = async (items: (FolderEntry & { look: boolean })[], links: Set<string>) => {
    const entries = (await mapLimited(items.filter(({ name }) => shown(name)), STAT_PARALLEL, ({ look, ...entry }) => look ? inspect(entry) : entry)).filter(entry => entry !== null);
    // A link may lead to a server that is away.
    if (details && !far) await count(entries.filter(({ kind, name }) => kind === "directory" && !links.has(name)), native, shown);
    return { ...shared, path: base, parent: parentPath, desktop: await desktop, entries };
  };
  const read = () => readdir(absolute, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { throw explain(error); });
  const far = WINDOWS && details && await onServer(absolute);
  let dirents = far ? undefined : await read();
  if (WINDOWS && details && (!dirents || dirents.length > LONG_WHILE_RUNNING && (dirents.length > LONG_FOLDER || running()))) {
    const found = await listFolder(absolute).catch((error: Error) => {
      // Asking a server that is away once more would only double the wait.
      if (Object.values(PROBLEMS()).includes(error.message)) throw error;
    });
    if (found) {
      const { folders, sizes, times } = found, links = new Set(found.links), names = found.names ? found.names.split("/") : [];
      return answer(names.map((name, i) => (
        { name, path: prefix + name, kind: i < folders ? "directory" : "file", size: sizes[i], modifiedAt: times[i], look: links.has(i) })), new Set(found.links.map(i => names[i])));
    }
  }
  dirents ??= await read();
  return answer(dirents.map(dirent => ({ name: dirent.name, path: prefix + dirent.name, kind: dirent.isDirectory() ? "directory" : "file",
    size: 0, modifiedAt: 0, look: details || dirent.isSymbolicLink() })), new Set(dirents.filter(dirent => dirent.isSymbolicLink()).map(({ name }) => name)));
};

// The same editor IDs Paseo's "Open in" menu stores, with the commands its desktop app starts.
const EDITORS: Record<string, string[]> = {
  vscode: ["code"], "vscode-insiders": ["code-insiders"], vscodium: ["codium"], cursor: ["cursor"], zed: ["zed", "zeditor"],
  antigravity: ["antigravity-ide", "antigravity"],
};
const FILE_MANAGERS = ["finder", "file-manager", "explorer"];

function findCommand(names: string[]) {
  // Windows CLIs are .exe or .cmd launchers; the extensionless files beside them are shell scripts.
  const files = names.flatMap(name => WINDOWS ? [name + ".exe", name + ".cmd"] : [name]);
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  return files.flatMap(file => dirs.map(dir => join(dir, file))).find(existsSync);
}

/** explorer.exe and cmd.exe parse their own command lines, so `args` come quoted for them. */
function launch(command: string, args: string[], options: SpawnOptions = { windowsVerbatimArguments: true }): Promise<void> {
  return starting(() => new Promise((done, fail) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore", ...options });
    child.once("error", fail);
    child.once("spawn", () => {
      child.unref();
      done();
    });
  }));
}

/** Documents only: this starts whatever program Windows has for the file. */
export const showDocument: Handler<typeof documentShowRpc> = async ({ path }) => {
  if (!WINDOWS) throw new Error(t("Can only be opened on a Windows PC."));
  if (![...EXCEL_EXTENSIONS, ...DOCUMENT_EXTENSIONS].includes(extensionOf(path))) throw new Error(t("Only documents can be opened."));
  const target = hostPath(path);
  await stat(target);
  await launch("explorer.exe", [`"${target}"`]);
  return {};
};

export const openLocal: Handler<typeof openLocalRpc> = async ({ editorId, path }) => {
  const target = hostPath(path);
  if (FILE_MANAGERS.includes(editorId)) {
    if (!WINDOWS) throw new Error(t("Can only be opened on a Windows PC."));
    await launch("explorer.exe", [((await stat(target)).isDirectory() ? "" : "/select,") + `"${target}"`]);
    return { opened: true };
  }
  if (!Object.hasOwn(EDITORS, editorId)) throw new Error(t("Unsupported editor: {0}", editorId));
  const command = findCommand(EDITORS[editorId]);
  if (!command) throw new Error(t("{0} isn't installed on this PC", editorId));
  // .cmd launchers need cmd.exe; /s keeps the quoted command and path intact. The backslash of a drive would escape the quote after it.
  if (/\.cmd$/i.test(command)) await launch(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `""${command}" "${target.replace(/\\$/, "\\\\")}""`], { windowsVerbatimArguments: true, windowsHide: true });
  else await launch(command, [target], {});
  return { opened: true };
};
