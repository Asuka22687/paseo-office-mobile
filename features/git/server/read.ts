import { createHash } from "node:crypto";
import { lstat, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { hubNameOf, OPEN_FILES, rankOf, type GitChange, type GitCommit, type GitDiffFile, type gitDiffRpc, type gitLogRpc, type GitRef, type GitStatus,
  type gitStatusRpc } from "../shared";
import { MIB } from "../../../core/server/memory";
import { hostPath, toClient } from "../../../core/server/paths";
import type { Handler } from "../../../core/server/reads";
import { remember } from "./places";
import { decode, git, look, lookText, scrub, type Ran, type RunOptions } from "./run";
import { t } from "../../../core/shared/words";

const exists = (path: string) => stat(path).then(() => true, () => false);
/** A small file of git's own, "" where there is none. */
const read = (path: string) => readFile(path, "utf8").then(text => text.trim(), () => "");

/** `link`: what is in a `.git` that is a file, as that of a second working folder. Another may come in the place of one that was removed. */
type Repository = { root: string; dir: string; link: string };
const roots = new Map<string, Repository>();
/** The repository a folder belongs to, or null. */
export async function repositoryOf(path: string): Promise<Repository | null> {
  const folder = hostPath(path);
  const keep = (found: Repository) => {
    if (roots.size > 100) roots.clear();
    roots.set(found.root.toLowerCase(), found);
    return found;
  };
  // The nearest folder with a .git in it is the root. Only where that is no plain one is Git itself asked, the first time.
  for (let at = folder, up = ""; at !== up; at = dirname(up)) {
    const dir = join(up = at, ".git");
    if (!await exists(dir)) continue;
    const known = roots.get(at.toLowerCase());
    if (known && known.link === await read(dir)) return known;
    const [real, config] = await Promise.all([realpath(at), readFile(join(dir, "config"), "utf8"), stat(join(dir, "HEAD"))]).catch(() => []);
    // As it is on the disk, in its letters, but not where a link or a network drive leads.
    if (real?.toLowerCase() === at.toLowerCase() && !/^\s*(?:worktree|bare\s*=\s*true|\[include)/im.test(config!)) return keep({ root: real, dir: join(real, ".git"), link: "" });
    break;
  }
  try {
    const [root, dir] = (await lookText(folder, ["rev-parse", "--show-toplevel", "--absolute-git-dir"])).split(/\r?\n/).map(hostPath);
    return keep({ root, dir, link: await read(join(root, ".git")) });
  } catch (error) {
    if (/not a git repository/i.test((error as Error).message)) return null;
    throw /must be run in a work tree/.test((error as Error).message) ? Error(t("This is a bare repository with no working files.")) : error;
  }
}

/** Where the branches are. Those of a second working folder are with the first one's. */
const sharedOf = async (dir: string) => resolve(dir, await read(join(dir, "commondir")));
/** The commit a ref such as `refs/stash` leads to, "" for none. Only where git's files do not say is it asked: starting it takes a hundred times longer. */
export async function refOf(root: string, ref: string): Promise<string> {
  const shared = await sharedOf((await repositoryOf(root))!.dir), hash = await read(join(shared, ref));
  return /^[0-9a-f]{40,}$/.test(hash) ? hash : (await read(join(shared, "packed-refs"))).split("\n").find(line => line.trimEnd().endsWith(" " + ref))?.split(" ")[0]
    ?? lookText(root, ["rev-parse", "-q", "--verify", ref], { accept: [1] });
}
export type Spot = { branch: string; hash: string };
/** The branch and the commit checked out. The branch is empty where a commit was checked out instead, and the hash before the first commit. */
export async function spot(root: string): Promise<Spot> {
  const head = await read(join((await repositoryOf(root))!.dir, "HEAD")), branch = /^ref: (.+)/.exec(head)?.[1] ?? "";
  // This name stands there where the refs are kept in tables.
  if (branch !== "refs/heads/.invalid") return { branch, hash: branch ? await refOf(root, branch) : head };
  return { branch: await lookText(root, ["symbolic-ref", "-q", "HEAD"], { accept: [1] }), hash: await refOf(root, "HEAD") };
}

/**
 * Changes whenever a branch, a tag, the checked out commit or the settings do, read from git's own
 * files: starting git to ask takes a hundred times longer. Null when they are kept some other way.
 */
async function stampOf(dir: string): Promise<string | null> {
  const common = await sharedOf(dir);
  if (await exists(join(common, "reftable"))) return null;
  const mark = (name: string) => stat(join(common, name)).then(info => `${info.ino}-${info.size}-${info.mtimeMs}`, () => "");
  // `shallow` tells how far back the history has come.
  const [head, packed, config, shallow, names] = await Promise.all([readFile(join(dir, "HEAD"), "utf8"), mark("packed-refs"), mark("config"), mark("shallow"),
    readdir(join(common, "refs"), { recursive: true, withFileTypes: true })]);
  const files = names.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
  if (files.length > 500) return null;
  return [head, packed, config, shallow, ...files, ...await Promise.all(files.map(file => readFile(file, "utf8")))].join("\n");
}

const tagOf = (value: unknown) => createHash("sha1").update(JSON.stringify(value)).digest("hex");
/** Keeps the answers asked for last, each under everything it depends on, but none that is not `sound`. */
export function remembering(most: number) {
  const kept = new Map<string, Promise<unknown>>();
  return <T>(on: unknown[], read: () => Promise<T>, sound: (answer: T) => boolean | Promise<boolean>): Promise<T> => {
    const key = tagOf(on);
    let answer = kept.get(key) as Promise<T> | undefined;
    if (!answer) {
      const forget = () => { if (kept.get(key) === answer) kept.delete(key); };
      // Finish checking the stamp before the caller can move the branch back.
      answer = read().then(async value => {
        try { if (!await sound(value)) forget(); } catch { forget(); }
        return value;
      }, error => { forget(); throw error; });
    }
    kept.delete(key);
    kept.set(key, answer);
    if (kept.size > most) kept.delete(kept.keys().next().value!);
    return answer;
  };
}
const answers = remembering(60);
async function sameUntilMoved<T>(dir: string, ask: unknown, read: () => Promise<T>): Promise<T> {
  const stamp = await stampOf(dir).catch(() => null);
  // What moved meanwhile may be in the answer, and later be taken back.
  return stamp === null ? read() : answers([dir, stamp, ask], read, async () => await stampOf(dir) === stamp);
}


/** Reads `git status --porcelain=v2 --branch --show-stash -z`. */
/** `owned`: there are files that Office keeps beside its open documents. They go with it, git often cannot read them, and nobody wants them. */
function parseStatus(text: string) {
  const info: Record<string, string> = {};
  const changes: GitChange[] = [];
  let owned = false;
  const parts = text.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (line[0] === "#") {
      const [, key, value] = /^# (\S+) (.*)$/.exec(line) ?? [];
      if (key) info[key] = value;
    } else if (line[0] === "?") {
      const path = line.slice(2);
      if (/(?:^|\/)~\$[^/]*$/.test(path)) owned = true; else changes.push({ path, index: ".", work: "?", conflict: false });
    }
    else if (/^[12u]/.test(line)) {
      // The path is what follows a fixed number of fields, and may contain spaces itself.
      const fields = { 1: 8, 2: 9, u: 10 }[line[0]]!;
      const words = line.split(" ");
      const from = line[0] === "2" ? parts[++i] : undefined;
      changes.push({ path: words.slice(fields).join(" "), ...(from ? { from } : {}), index: words[1][0], work: words[1][1], conflict: line[0] === "u" });
    }
  }
  return { info, owned, changes: changes.sort((a, b) => rankOf(a) - rankOf(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) };
}

export const readChanges = async (root: string, only: string[] = []) => parseStatus((await look(root, ["status",
  "--porcelain=v2", "--branch", "--show-stash", "--untracked-files=all", "-z", "--", ...only])).out.toString("utf8"));

const DOING = [["rebase-merge", "rebase"], ["rebase-apply", "rebase"], ["MERGE_HEAD", "merge"], ["REVERT_HEAD", "revert"],
  ["CHERRY_PICK_HEAD", "cherry-pick"]] as const;
export async function doingIn(dir: string): Promise<GitStatus["doing"]> {
  const found = await Promise.all(DOING.map(([file]) => exists(join(dir, file))));
  return DOING.find((_, i) => found[i])?.[1] ?? null;
}

/** The message git has ready for the next commit, without its remarks: a line may begin with their sign itself, as `#12 fix` does. */
async function messageIn(dir: string) {
  const text = await read(join(dir, "MERGE_MSG")), sign = /^([!-/:-@[-`{-~]+) Conflicts:$/m.exec(text)?.[1] ?? "#";
  return text.split(/\r?\n/).filter(line => !line.startsWith(sign) || !/^(?:\s|$)/.test(line.slice(sign.length))).join("\n").trim();
}

const CHANGE_LIMIT = 2000, BRANCH_LIMIT = 300;

/** Branches and remote addresses. */
async function namesIn(root: string) {
  const [refs, urls] = await Promise.all([
    lookText(root, ["for-each-ref", "--sort=-committerdate",
      "--format=%(refname)%00%(objectname)%00%(committerdate:unix)%00%(symref)", "refs/heads", "refs/remotes"]),
    look(root, ["config", "--get-regexp", "^remote\\..*\\.url$"], { accept: [1] }).then(({ out }) => out.toString("utf8")),
  ]);
  return { refs, urls };
}

export const gitStatus: Handler<typeof gitStatusRpc> = async ({ path, have, names }) => {
  // Reading the changes takes longest and works from any folder inside, so it does not wait for the root.
  const reading = readChanges(hostPath(path));
  reading.catch(() => {});
  const repository = await repositoryOf(path);
  if (!repository) return null;
  const { root, dir } = repository;
  const [{ info, changes }, { refs, urls }, doing] = await Promise.all([reading, sameUntilMoved(dir, "names", () => namesIn(root)), doingIn(dir)]);
  remember(root);
  const branch = info["branch.head"] === "(detached)" ? null : info["branch.head"] ?? null;
  const branches = refs.split(/\r?\n/).filter(Boolean).map(line => line.split("\0")).filter(([, , , symref]) => !symref)
    .map(([ref, hash, at]) => {
      const remote = ref.startsWith("refs/remotes/"), name = ref.replace(/^refs\/(?:heads|remotes)\//, "");
      return { name, remote, current: !remote && name === branch, hash, at: Number(at) * 1000 };
    });
  const upstream = info["branch.upstream"], counts = /^\+(\d+) -(\d+)$/.exec(info["branch.ab"] ?? "");
  const remotes = urls.split(/\r?\n/).filter(Boolean).map(line => /^remote\.(.+)\.url (.*)$/.exec(line)!).filter(Boolean);
  const url = (remotes.find(([, name]) => name === "origin") ?? remotes[0])?.[2];
  const web = url && /github\.com/i.test(url) ? hubNameOf(scrub(url)) : null;
  const message = doing && doing !== "rebase" ? await messageIn(dir) : "";
  const now = {
    root: toClient(root), name: basename(root) || root, branch, head: info["branch.oid"] === "(initial)" ? null : info["branch.oid"] ?? null,
    // Without counts the remote branch is gone: the next push makes it again.
    upstream: upstream && counts ? { name: upstream, ahead: Number(counts[1]), behind: Number(counts[2]),
      hash: branches.find(item => item.remote && item.name === upstream)?.hash ?? "" } : null,
    remotes: remotes.map(([, name]) => name), web: web && `https://github.com/${web}`, doing,
    message, changes: changes.slice(0, CHANGE_LIMIT), total: changes.length,
    branches: branches.filter((item, i) => i < BRANCH_LIMIT || !item.remote), names: "", stashes: Number(info.stash ?? 0),
  };
  now.names = tagOf(now.branches);
  // Git's letters stay the same when a file is changed once more, and its lines on the screen would too.
  await Promise.all(now.changes.map(async change => { change.at = (await lstat(join(root, change.path)).catch(() => null))?.mtimeMs; }));
  // The app asks every few seconds, and thousands of changes are a lot to send again for nothing.
  const tag = tagOf(now);
  return tag === have ? { same: true } : { ...now, branches: now.names === names ? null : now.branches, tag };
};

/** Reads `%D` with full names. Spaces cannot be in a ref name, so ", " only separates. */
function parseRefs(text: string): GitRef[] {
  return text.split(", ").flatMap((item): GitRef[] => {
    const current = item.startsWith("HEAD -> "), name = item.replace(/^HEAD -> |^tag: /, "");
    if (item === "HEAD") return [{ name: "HEAD", kind: "head", current: true }];
    if (name.startsWith("refs/heads/")) return [{ name: name.slice(11), kind: "branch", current }];
    if (name.startsWith("refs/remotes/") && !name.endsWith("/HEAD")) return [{ name: name.slice(13), kind: "remote", current }];
    if (name.startsWith("refs/tags/")) return [{ name: name.slice(10), kind: "tag", current }];
    return [];
  });
}

export const gitLog: Handler<typeof gitLogRpc> = async input => {
  const repository = await repositoryOf(input.root);
  if (!repository) throw Error(t("Not a Git repository."));
  return sameUntilMoved(repository.dir, { ...input, root: "" }, () => readLog(repository.root, input));
};
async function readLog(root: string, { skip, limit, all, search }: Parameters<typeof gitLog>[0]) {
  const query = search?.trim();
  const log = async (args: string[]) => {
    const { out, err, code } = await look(root, ["log", "--decorate=full", "--date-order", "-z",
      "--format=%H%x00%P%x00%an%x00%at%x00%D%x00%s", ...args, "--"], { accept: [128] });
    // A repository without a commit has no history yet.
    if (code && !/does not have any commits|bad revision|unknown revision|ambiguous argument/.test(err)) throw Error(scrub(err.trim()));
    if (code) return null;
    const fields = out.toString("utf8").split("\0"), commits: GitCommit[] = [];
    for (let i = 0; i + 5 < fields.length; i += 6) commits.push({
      hash: fields[i], parents: fields[i + 1].split(" ").filter(Boolean), author: fields[i + 2], at: Number(fields[i + 3]) * 1000,
      refs: parseRefs(fields[i + 4]), subject: fields[i + 5],
    });
    return commits;
  };
  const asked = [`--skip=${skip}`, `--max-count=${limit + 1}`, ...(query ? ["--regexp-ignore-case", "--fixed-strings", `--grep=${query}`] : [])];
  const others = ["--branches", "--remotes", "--tags"];
  // On a branch without a commit HEAD leads nowhere, and git then refuses to look at the others too.
  const found = await log([...asked, "HEAD", ...all ? others : []]) ?? (all && await log([...asked, ...others]) || []);
  // The one of that number is more than was asked for: in the place of the last, that one would be on no page.
  const commits = found.slice(0, limit), more = found.length > limit;
  if (!skip && query && /^[0-9a-f]{7,40}$/i.test(query))
    for (const commit of await log(["--max-count=1", query]).catch(() => null) ?? []) if (!commits.some(item => item.hash === commit.hash)) commits.unshift(commit);
  return { commits, more };
}

type Counted = Omit<GitDiffFile, "patch" | "truncated">;
const STATUS = { A: "added", C: "added", D: "deleted", R: "renamed" } as Record<string, GitDiffFile["status"]>;

/** Reads `--raw --numstat -z`: what happened to every file, then how many lines. One that is not `lined` only has another time. */
function parseCounts(text: string) {
  const files = new Map<string, Counted>(), lined = new Set<Counted>(), parts = text.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].replace(/^\n+/, "");
    const raw = /^:\d+ \d+ \S+ \S+ ([A-Z])/.exec(part)?.[1];
    if (raw) {
      const from = raw === "R" || raw === "C" ? parts[++i] : undefined, path = parts[++i];
      if (raw !== "U") files.set(path, { path, ...(raw === "R" ? { from } : {}), status: STATUS[raw] ?? "modified", additions: 0, deletions: 0, binary: false });
      continue;
    }
    const count = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(part);
    if (!count) continue;
    const file = files.get(count[3] || parts[i += 2]);
    if (file) lined.add(Object.assign(file, { additions: Number(count[1]) || 0, deletions: Number(count[2]) || 0, binary: count[1] === "-" }));
  }
  return { files: [...files.values()], lined };
}

const FILE_LINES = 1500, TOTAL_LINES = 6000, ONE_FILE_LINES = 20_000, LINE_LENGTH = 1000, FILE_LIMIT = 1000, ARGS_LENGTH = 20_000;
const UNTRACKED_BYTES = MIB, PATCH_BYTES = 4 * MIB;
/** How much text one answer may carry to the phone, and one file opened by itself. */
export const SENT = MIB, SENT_ONE = 4 * MIB;
/** Comparing thousands of files takes git half a minute. After this long the list of them has to do. */
const COMPARE_MS = 8000;

export const shorten = (patch: string) => patch.split("\n").map(line => {
  const text = line.endsWith("\r") ? line.slice(0, -1) : line;
  return text.length > LINE_LENGTH ? text.slice(0, LINE_LENGTH) + "…" : text;
}).join("\n").replace(/\n$/, "");

/** A file git does not know yet, shown as all added. */
async function newFile(root: string, path: string): Promise<GitDiffFile> {
  const file: GitDiffFile = { path, status: "added", additions: 0, deletions: 0, binary: false, patch: "", truncated: false };
  if (path.endsWith("/")) return { ...file, binary: true };
  let handle;
  try {
    handle = await open(join(root, path), "r");
    const { size } = await handle.stat(), bytes = Buffer.alloc(Math.min(size, UNTRACKED_BYTES));
    await handle.read(bytes);
    if (bytes.subarray(0, 8000).includes(0)) return { ...file, binary: true };
    if (size > bytes.length) return { ...file, truncated: true };
    const lines = decode(bytes).split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    return { ...file, additions: lines.length,
      patch: lines.length ? shorten(`@@ -0,0 +1,${lines.length} @@\n` + lines.map(line => "+" + line).join("\n")) : "" };
  } catch { return { ...file, binary: true }; }
  finally { await handle?.close(); }
}

/**
 * A file that has another time than in the index is read again at every look, which takes long when it is all of them, as in a folder
 * that was copied. Then the index is written once after all: `status` locks it for that alone, and not while it reads.
 */
const STALE = 300, renewing = new Set<string>();
function renew(root: string) {
  if (renewing.has(root)) return;
  renewing.add(root);
  void git(root, ["status", "--porcelain", "--untracked-files=no"]).catch(() => {}).finally(() => renewing.delete(root));
}

type Diff = Awaited<ReturnType<Handler<typeof gitDiffRpc>>>;
// A commit never changes, so neither does what it changed.
const diffs = remembering(20);
export const gitDiff: Handler<typeof gitDiffRpc> = async input =>
  input.hash ? diffs([{ ...input, root: hostPath(input.root).toLowerCase() }], () => readDiff(input), ({ late }) => !late) : readDiff(input);

/** `late`: the time was up before git had compared the files. */
async function readDiff({ root: path, hash, path: only, from, all: every }: Parameters<typeof gitDiff>[0]): Promise<Diff & { late?: boolean }> {
  const root = hostPath(path), named = only ? [...(from ? [from] : []), only] : [];
  let base = "HEAD";
  const ask = (format: string, what: string[], paths: string[], options?: RunOptions) => look(root, [
    ...(hash ? ["show", "--diff-merges=first-parent", "--format=" + format, hash] : ["diff", base]),
    "--no-ext-diff", "--no-textconv", ...what, "--", ...paths], options);
  // Counts and patches start while the list of files is still read: git starts slower than it answers.
  const stop = new AbortController();
  const compare = () => {
    const reading = ask("", ["--raw", "--numstat", "-p", "-z"], named, { limit: PATCH_BYTES, signal: stop.signal, ...(only ? {} : { timeout: COMPARE_MS }) });
    reading.catch(() => {});
    return reading;
  };
  let comparing = compare(), message = "", listed: Counted[] = [];
  /** Where a file stands in the list of changes, and the new files with their places. */
  const places = new Map<string, number>(), fresh: [number, string][] = [];
  if (!hash) {
    const { info, changes } = await readChanges(root, named);
    // Before the first commit everything is compared with an empty tree.
    if (info["branch.oid"] === "(initial)") {
      base = await lookText(root, ["hash-object", "-t", "tree", "--stdin"]);
      comparing = compare();
    }
    for (const [i, { path, from, work }] of changes.entries()) {
      if (work !== "?") {
        if (from && !places.has(from)) places.set(from, i);
        places.set(path, i);
      } else if (!only || path === only) fresh.push([i, path]);
    }
    listed = changes.filter(change => change.work !== "?").map(({ path, from, index, work }) => ({ path, ...(from ? { from } : {}),
      status: from ? "renamed" : STATUS[work] ?? STATUS[index] ?? "modified", additions: 0, deletions: 0, binary: false }));
  } else if (!only) {
    const text = (await ask("%B%x00", ["--raw", "--find-renames=100%", "-z"], [])).out.toString("utf8");
    message = text.slice(0, text.indexOf("\0"));
    listed = parseCounts(text.slice(message.length + 1)).files;
  }
  let compared: Ran | undefined;
  const many = listed.length > FILE_LIMIT && !every;
  if (many) stop.abort();
  else compared = await comparing.catch(error => { if (only || !listed.length) throw error; return undefined; });
  const split = compared?.out.indexOf("\0\0", 1) ?? -1;
  const counts = compared && parseCounts(compared.out.toString("utf8", 0, split < 0 ? undefined : split)), told = counts?.files ?? listed;
  // Pictures that only have another time do come with lines, but are not among the changes. Of an answer that was cut off some lines are missing.
  const whole = hash ? told : told.filter(file => places.has(file.path) && (!counts || split < 0 && compared!.code || counts.lined.has(file)));
  if (told.length - whole.length >= STALE) renew(root);
  // As in the list of changes, where one goes from file to file.
  const rows = [...whole.map(file => [places.get(file.path) ?? 0, file] as const), ...fresh].sort(([a], [b]) => a - b).slice(0, FILE_LIMIT).map(([, row]) => row);
  const total = whole.length + fresh.length, counted = rows.filter(row => typeof row !== "string");

  // Line counts come first, so a huge commit costs only the files that fit on a screen.
  let lines = 0, length = 0, sent = 0;
  const fits = (file: { additions: number; deletions: number }) => {
    const count = file.additions + file.deletions;
    if (count > (only ? ONE_FILE_LINES : FILE_LINES) || lines + count > (only ? ONE_FILE_LINES : TOTAL_LINES)) return false;
    lines += count;
    return true;
  };
  const closed = !only && !every && total > OPEN_FILES;
  const shown = closed || !compared ? [] : counted.filter(file => {
    const size = Buffer.byteLength(file.path + (file.from ?? "")) + 8;
    if (length + size > ARGS_LENGTH || !fits(file)) return false;
    length += size;
    return true;
  });
  const chosen = new Set(shown), patches = new Map<Counted, string>();
  // Lines of a file never start with this, and files come in the same order as their counts.
  const take = (patch: Buffer, order: Counted[]) => {
    // One that became a link, or was one, comes as two in a row: all of it taken out, then all of it new.
    const parts: string[] = [];
    let title: string | undefined;
    for (const part of patch.toString("latin1").split(/^diff --(?:git|cc|combined) /m).slice(1)) {
      const name = part.slice(0, part.indexOf("\n")), lines = part.search(/^@@ /m);
      if (name === title) parts[parts.length - 1] += lines < 0 ? "" : part.slice(lines);
      else parts.push(part);
      title = name;
    }
    if (parts.length !== order.length) return false;
    order.forEach((file, i) => {
      const start = parts[i].search(/^@@ /m);
      if (chosen.has(file)) patches.set(file, start < 0 ? "" : shorten(decode(Buffer.from(parts[i].slice(start), "latin1"))));
    });
    return true;
  };
  if (shown.length && !(compared!.code === 0 && take(compared!.out.subarray(split + 2), whole))) {
    // A rename needs both of its names to be seen as one. Git answers in its own order, which is that of `whole`.
    take((await ask("", ["-p"], shown.flatMap(file => file.from ? [file.from, file.path] : [file.path]), { limit: 48 * MIB })).out, whole.filter(file => chosen.has(file)));
  }
  const files: GitDiffFile[] = [];
  for (const row of rows) {
    if (typeof row !== "string") { files.push({ ...row, patch: patches.get(row) ?? "", truncated: !patches.has(row) }); continue; }
    const file = !closed && lines < TOTAL_LINES ? await newFile(root, row)
      : { path: row, status: "added" as const, additions: 0, deletions: 0, binary: false, patch: "", truncated: true };
    files.push(file.patch && !fits(file) ? { ...file, patch: "", truncated: true } : file);
  }
  for (const file of files) {
    if (sent + file.patch.length > (only ? SENT_ONE : SENT)) Object.assign(file, { patch: "", truncated: true });
    sent += file.patch.length;
  }
  return { message: message.trim(), files, total, ...(compared || many ? {} : { late: true }) };
}
