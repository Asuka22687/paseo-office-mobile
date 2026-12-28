import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { hubNameOf, type gitPlacesRpc, type hubListRpc, type HubRepo, type hubViewRpc } from "../shared";
import { knownFolder, toClient } from "../../../core/server/paths";
import type { Handler } from "../../../core/server/reads";
import { jsonSetting } from "../../../core/server/settings";
import { decode, gh, scrub } from "./run";

// Repositories opened before, those found on the PC and where clones go. Not cache: nothing prunes the settings folder.
type Saved = { recent: string[]; found?: string[]; cloneTo?: string };
const store = jsonSetting<Saved>("git.json", raw => {
  const { recent, found, cloneTo } = (raw ?? {}) as Partial<Saved>;
  const paths = (list: unknown) => Array.isArray(list) ? list.filter(path => typeof path === "string" && path.trim()) : undefined;
  return {
    recent: paths(recent)?.slice(0, 30) ?? [], found: paths(found),
    cloneTo: typeof cloneTo === "string" ? cloneTo : undefined,
  };
}, { cache: true });
const settings = () => store.read().catch((): Saved => ({ recent: [] }));
const change = (edit: (value: Saved) => Saved | null) => void store.update(edit).catch(() => undefined);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Looking at a repository adds it to the list. Working in it also moves it to the top. */
export function remember(root: string, first = false) {
  change(value => {
    const index = value.recent.findIndex(item => same(item, root));
    if (index === 0 || (index > 0 && !first)) return null;
    return { ...value, recent: [root, ...value.recent.filter((_, i) => i !== index)].slice(0, 30) };
  });
}
export const setCloneTo = (path: string) => change(value => value.cloneTo === path ? null : { ...value, cloneTo: path });

// A server that is away answers after twenty seconds, and holds one of the few threads Node reads files with
// until then. So nothing waits long for a folder there, and no second look starts beside the first.
const looking = new Map<string, Promise<unknown>>();
function soon<T>(path: string, look: (path: string) => Promise<T>): Promise<T | null> {
  const key = look.name + path;
  if (!looking.has(key)) looking.set(key, look(path).finally(() => looking.delete(key)));
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([looking.get(key) as Promise<T>, new Promise<null>(done => { timer = setTimeout(done, 1500, null); })]).finally(() => clearTimeout(timer));
}
const isFolder = (path: string) => stat(path).then(info => info.isDirectory(), () => false);
/** Branch and GitHub name straight from the files: starting git for every repository would take seconds. */
async function glance(root: string) {
  try {
    let dir = join(root, ".git");
    if (!(await stat(dir)).isDirectory()) dir = resolve(root, /^gitdir: (.+)$/m.exec(await readFile(dir, "utf8"))![1].trim());
    const head = (await readFile(join(dir, "HEAD"), "utf8")).trim();
    const config = await readFile(join(dir, "config"), "utf8").catch(() => "");
    const url = /\[remote "origin"\][^[]*?^\s*url\s*=\s*(.+)$/m.exec(config)?.[1].trim() ?? "";
    return { path: root, name: basename(root) || root, branch: head.startsWith("ref: refs/heads/") ? head.slice(16) : head.slice(0, 7),
      hub: /github\.com/i.test(url) ? hubNameOf(scrub(url))?.toLowerCase() : undefined };
  } catch { return null; }
}

const SKIP = /^(?:\.|\$)|^(?:node_modules|appdata|windows|program files.*|library)$/i;
/** Repositories up to three folders below the places people keep projects in. `cut`: the time was up first. */
async function search() {
  const found: string[] = [], until = Date.now() + 15_000;
  let level = [...new Set([homedir(), await knownFolder("Desktop"), await knownFolder("Downloads"), join(homedir(), "Documents")])], cut = false;
  const seen = new Set(level.map(path => path.toLowerCase()));
  for (let depth = 0; depth < 4 && level.length; depth++) {
    const next: string[] = [];
    const visit = async (path: string) => {
      if (cut ||= Date.now() > until) return;
      const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
      if (entries.some(entry => entry.name === ".git")) return void found.push(path);
      if (depth < 3) for (const entry of entries) {
        const child = join(path, entry.name);
        if (!entry.isDirectory() || SKIP.test(entry.name) || seen.has(child.toLowerCase())) continue;
        seen.add(child.toLowerCase());
        next.push(child);
      }
    };
    for (let i = 0; i < level.length; i += 32) await Promise.all(level.slice(i, i + 32).map(visit));
    level = next.slice(0, 3000);
  }
  return { found, cut };
}
let scanning: Promise<unknown> | undefined, scannedAt = -Infinity;
/** Looks for them again, unless that was just done. It takes seconds, so what it finds is kept for the next look, and nobody waits for it. */
function scan() {
  if (!scanning && Date.now() - scannedAt > 60_000) scanning = search().then(({ found, cut }) => store.update(value => {
    const all = [...new Set([...found, ...(cut && value.found || [])])].sort();
    return all.join() === value.found?.join() ? null : { ...value, found: all };
  })).catch(() => {}).finally(() => { scanning = undefined; scannedAt = Date.now(); });
  return scanning;
}

async function places() {
  const { recent, found = [] } = await settings();
  const all = [...recent, ...found.filter(path => !recent.some(item => same(item, path)))];
  return (await Promise.all(all.map(path => soon(path, glance)))).flatMap((item, i) => item ? [{ ...item, recent: i < recent.length }] : []);
}

export const gitPlaces: Handler<typeof gitPlacesRpc> = async () => {
  const more = !!scan(), [repos, { cloneTo }] = await Promise.all([places(), settings()]), used = repos.find(repo => repo.recent);
  const folder = cloneTo && await soon(cloneTo, isFolder) ? cloneTo : used && dirname(used.path);
  return { repos: repos.map(({ hub, path, ...repo }) => ({ ...repo, path: toClient(path) })), more, cloneTo: toClient(folder || await knownFolder("Desktop")) };
};

const FIELDS = "{name:.full_name,description:(.description//\"\"),private,at:(.pushed_at//.created_at),branch:.default_branch}";
type Found = Omit<HubRepo, "at" | "local"> & { at: string; branch: string };
let listed: { at: number; repos: Promise<Found[]> } | undefined;
export const json = async <T>(args: string[]) => JSON.parse((await gh(["api", ...args])).toString("utf8")) as T;

const withLocal = async (repos: Found[]) => {
  // Before the first look around the PC is done, one that is here would be offered for download again.
  if (!(await settings()).found) await scan();
  const local = await places();
  return repos.map(repo => ({ ...repo, at: Date.parse(repo.at), local: toClient(local.find(item => item.hub === repo.name.toLowerCase())?.path ?? "") || null }));
};

export const hubList: Handler<typeof hubListRpc> = async ({ refresh }) => {
  const known = listed;
  if (refresh || !known || Date.now() - known.at > 300_000) {
    const repos = json<Found[]>(["user/repos?per_page=100&sort=pushed", "--jq", `[.[]|${FIELDS}]`]);
    const current = listed = { at: Date.now(), repos };
    repos.catch(() => { if (listed === current) listed = undefined; });
  }
  // An older list answers at once while the new one loads for the next look.
  return (await withLocal(await (refresh ? listed! : known ?? listed!).repos)).map(({ name, description, private: hidden, at, local }) => ({ name, description, private: hidden, at, local }));
};

export const hubView: Handler<typeof hubViewRpc> = async ({ name }) => {
  const [repo, readme] = await Promise.all([
    json<Found>([`repos/${name}`, "--jq", FIELDS]),
    gh(["api", `repos/${name}/readme`, "-H", "Accept: application/vnd.github.raw"]).then(bytes => decode(bytes).slice(0, 60_000), () => ""),
  ]);
  const [found] = await withLocal([repo]);
  return { ...found, readme };
};
