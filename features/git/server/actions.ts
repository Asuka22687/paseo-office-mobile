import { randomUUID } from "node:crypto";
import { copyFile, cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { cloneName, hubNameOf, type GitAction, type gitActionRpc, type gitCancelRpc, type GitChange, type gitJobRpc, type GitResult, namesOf, titleOf } from "../shared";
import { pruneOlderThan } from "../../../core/server/cache";
import { hostPath, toClient } from "../../../core/server/paths";
import { type Handler, within } from "../../../core/server/reads";
import { remember, setCloneTo } from "./places";
import { doingIn, readChanges, refOf, repositoryOf, spot, type Spot } from "./read";
import { BLOCKED } from "../../../core/server/program";
import { explain, git, HELD, inUse, look, lookText, naming, NOTHING, patient, type RunOptions, TAKEN } from "./run";
import { t } from "../../../core/shared/words";

const NETWORK = 30 * 60_000;
type Of<T extends GitAction["type"]> = Extract<GitAction, { type: T }>;

// What each finished action needs to be taken back. Kept while the plugin runs.
type Undo = { root: string; run(): Promise<string> };
const undos = new Map<string, Undo>();
/** `at` is where the action ended. Without a hash later commits do not matter. */
function undoable(root: string, at: Pick<Spot, "branch"> & Partial<Spot>, run: Undo["run"]): string {
  const token = randomUUID();
  undos.set(token, { root, async run() {
    const now = await spot(root);
    if (now.branch !== at.branch) throw Error(t("Switch back to the branch you were working on and try again."));
    if (now.hash !== (at.hash ?? now.hash)) throw Error(t("Can't undo because another commit or checkout happened since then."));
    return run();
  } });
  const [oldest] = undos.keys();
  if (undos.size > 30) undos.delete(oldest);
  return token;
}

/** Runs a command on files whose names may be too many for a command line. */
const gitOn = (root: string, args: string[], paths: string[]) => git(root, [...args, "--pathspec-from-file=-", "--pathspec-file-nul"], { input: paths.join("\0") });
/** What a command that changes something prints. */
const printed = async (root: string, args: string[], options?: RunOptions) => (await git(root, args, options)).out.toString("utf8").trim();
/** The names a command prints with -z. */
const names = async (root: string, [command, ...args]: string[]) => (await look(root, [command, "-z", ...args])).out.toString("utf8").split("\0").filter(Boolean);
const NAMES = ["--name-only", "--no-renames", "--ignore-submodules=all"], LETTERS = ["--name-status", ...NAMES.slice(1)];
const short = (hash: string) => hash.slice(0, 7);
const conflictsIn = async (root: string) => (await readChanges(root)).changes.filter(change => change.conflict).length;
const conflictMessage = (count: number) => t("{0} {0|file has|files have} conflicts. Resolve each in Changes, then commit.", count);

// Both read-tree and reset --keep would silently remove a later staged snapshot.
async function expectCleanIndex(root: string) {
  if ((await look(root, ["diff", "--cached", "--quiet", "HEAD", "--"], { accept: [1] })).code)
    throw Error(t("Can't undo because later commits include these files."));
}

const fileInfo = (path: string) => lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
  throw error;
});
const stateOf = async (path: string) => {
  const info = await fileInfo(path);
  return info ? [info.dev, info.ino, info.size, info.mtimeNs].join("-") : "";
};
/** What is on the disk where `path` should come: the same name, or a file in place of one of its folders. */
async function inPlaceOf(root: string, path: string) {
  for (let at = path; at !== "."; at = dirname(at)) {
    const info = await fileInfo(join(root, at));
    if (info) return at === path || !info.isDirectory() ? { at, folder: info.isDirectory() } : null;
  }
  return null;
}

/** Another program that holds a file lets nobody move it, not even to where it is. Git would find out midway, with other files replaced already. */
async function guardHeld(root: string, paths: string[]) {
  // A folder may stand where a file was. That one and what is in it would be in each other's way.
  const free = await Promise.all(paths.map(path => join(root, path)).map(async at => !!(await fileInfo(at))?.isDirectory() || rename(at, at).then(() => true, ({ code }) => !BUSY.test(code))));
  if (free.includes(false)) throw Error(naming(HELD(), paths.filter((_, i) => !free[i])));
}
/**
 * Git replaces ignored files without a word, and a hard reset any file it does not know. Nothing could bring those back, so this stops
 * first. `writing` is a git command that names the files to be written after a letter each, and those with one of `fresh` must not be
 * there yet. `whole` also stops for a file in use, where git would leave the work half done.
 */
async function guard(root: string, writing: string[], { fresh = /A/, whole = false, but = (_path: string): boolean => false } = {}) {
  const told = await names(root, writing), made = told.filter((path, i) => i % 2 && fresh.test(told[i - 1]) && !but(path));
  if (whole) await guardHeld(root, told.filter((_, i) => i % 2));
  const found = (await Promise.all(made.map(path => inPlaceOf(root, path)))).filter(item => !!item);
  if (!found.length) return;
  const tracked = new Set((await names(root, ["ls-files"])).map(path => path.toLowerCase()));
  // A folder may have the name of a file that git still knows, and new files in it.
  for (const { at, folder } of found) if (folder ? (await names(root, ["ls-files", "--others", "--", at])).length : !tracked.has(at.toLowerCase()))
    throw Error(naming(TAKEN(), [at]));
}
/** A hard reset, and what works by one, also writes files again that were removed, over whatever stands in their place since. */
const guardRemoved = (root: string) => guard(root, ["diff", "-R", ...LETTERS, "--"]);
/** From the index: what `target` has and it does not. */
const fromIndex = (target: string) => ["diff", "--cached", "-R", ...LETTERS, target, "--"];
/** Going to another commit only adds the files HEAD does not have. Before the first commit there is only the index to tell from. */
async function guardMove(root: string, target: string, whole?: boolean) {
  const from = await spot(root);
  await guard(root, from.hash ? ["diff", ...LETTERS, "HEAD", target, "--"] : fromIndex(target), { whole });
  return from;
}

/** What was changed in files git is told to overlook is in no stash, while both a hard reset and stashing replace those files. */
async function guardOverlooked(root: string) {
  const marked = (await names(root, ["ls-files", "-v", "-s"])).flatMap(line => { const [, hash, path] = /^[a-z] \d+ (\w+) \d\t([^]+)$/.exec(line) ?? []; return path ? [{ hash, path }] : []; });
  const found = await Promise.all(marked.map(({ path }) => fileInfo(join(root, path)))), there = marked.filter((_, i) => found[i]);
  if (!there.length) return;
  // One that is as git has it, or that is gone, has nothing to lose, and would keep a rebase from ever being left.
  const now = found.some(info => info && !info.isFile()) ? [] : (await lookText(root, ["hash-object", "--stdin-paths"], { input: there.map(({ path }) => path + "\n").join("") })).split(/\r?\n/);
  const one = there.find(({ hash }, i) => hash !== now[i]);
  if (one) throw Error(t("Stopped to avoid losing edits in an assume-unchanged file ({0})", one.path));
}

/** Moves the branch and its files back, keeping files changed since. */
async function goBack(root: string, before: string) {
  await expectCleanIndex(root);
  await guardMove(root, before, true);
  await git(root, ["reset", "--keep", before]);
}
const undoMove = (root: string, before: string, after: Spot, message: string) => undoable(root, after, async () => {
  await goBack(root, before);
  return message;
});

/** Of an error that ends once the other program lets go of the file. */
const BUSY = /EBUSY|EPERM|EACCES/;
type Move = [from: string, to: string];
async function move([from, to]: Move) {
  await mkdir(dirname(to), { recursive: true });
  // A folder emptied before may stand where the file was. One with anything in it stays.
  await rmdir(to).catch(() => {});
  try { await rename(from, to); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await copyFile(from, to);
    await rm(from);
  }
}
const reversed = (moves: Move[]) => moves.map(([from, to]): Move => [to, from]).reverse();
/** As many as can be: one file in use must not keep the others away. */
async function putBack(moves: Move[]) {
  for (const back of reversed(moves)) await move(back).catch(() => {});
}
/** Moves all the files or none. */
async function moveAll(moves: Move[]) {
  const done: Move[] = [];
  try { for (const one of moves) { await move(one); done.push(one); } }
  catch (error) {
    await putBack(done);
    throw BUSY.test((error as Error).message) ? Error(t("Couldn't modify the file because another program is using it.")) : error;
  }
}

const OTHERS = () => t("Can't discard nested repositories · ");
/**
 * Moves files out of the way inside the .git folder, byte for byte, and lets `replace` put others
 * there. If that fails they come straight back. Otherwise they stay 30 days, for the undo.
 */
async function replacing(root: string, dir: string, paths: string[], replace: () => Promise<unknown>,
  undoIndex?: () => Promise<void>): Promise<string> {
  const store = join(dir, "paseo-discarded"), box = join(store, randomUUID()), seen = new Set<string>();
  // Two names that differ only in case are one file.
  const files = paths.filter(path => !seen.has(path.toLowerCase()) && !!seen.add(path.toLowerCase())).map(path => join(root, path));
  /** The files there are now, each with a place in the box. */
  const toBox = async (name: string) => (await Promise.all(files.map(fileInfo))).flatMap((info, i): Move[] => info ? [[files[i], join(box, name + i)]] : []);
  for (const path of paths) {
    const found = await inPlaceOf(root, path);
    if (found?.folder) throw Error(OTHERS() + path);
    if (found && found.at !== path && !paths.includes(found.at)) throw Error(naming(TAKEN(), [found.at]));
  }
  const kept = await toBox("");
  await mkdir(box, { recursive: true });
  void pruneOlderThan(store, 30, true);
  await moveAll(kept);
  try { await replace(); }
  catch (error) { await putBack(kept); throw error; }
  const [after, at] = await Promise.all([Promise.all(files.map(stateOf)), spot(root)]);
  return undoable(root, undoIndex ? at : { branch: at.branch }, async () => {
    const now = await Promise.all(files.map(stateOf));
    if (now.some((state, i) => state !== after[i])) throw Error(t("Can't undo because the file changed again. Discarded files are kept in .git\\paseo-discarded for 30 days."));
    // A cleanup may have expired a whole box. Check every backup before touching any live file.
    if ((await Promise.all(kept.map(([, saved]) => fileInfo(saved)))).some(info => !info || info.isDirectory()))
      throw Error(t("Can't undo because the backup expired or was removed."));
    // The files of now go first: one that is in use stops the undo before anything has changed.
    const live = await toBox("now");
    await moveAll(live);
    try {
      await undoIndex?.();
      await moveAll(reversed(kept));
    } catch (error) { await putBack(live); throw error; }
    return t("Restored");
  });
}

async function discard(root: string, dir: string, paths: string[]): Promise<GitResult> {
  const asked = new Set(paths), { changes } = await readChanges(root);
  const listed = changes.filter(change => asked.has(change.path));
  if (!listed.length) throw Error(t("The file list changed and was refreshed. Try again."));
  // A repository inside this one stays, and does not keep the rest from being discarded.
  // An empty folder where a file was is nothing to keep, and goes for the file.
  const folders = await Promise.all(listed.map(async ({ path, index, work }) => (await fileInfo(join(root, path)))?.isDirectory() &&
    !((index + work).includes("D") && await rmdir(join(root, path)).then(() => true, () => false)))), found = listed.filter((_, i) => !folders[i]), left = listed.length - found.length;
  if (!found.length) throw Error(OTHERS() + listed[0].path);
  if (found.some(change => change.conflict)) throw Error(t("Can't discard conflicted files. Choose which version to keep."));
  // Git for Windows looks into a linked folder as if it were one of here. What is new in it belongs to where the link leads.
  const real = (path: string) => realpath(path).catch(() => path), home = await real(root);
  for (const folder of new Set(found.filter(change => change.work === "?").map(change => dirname(change.path))))
    if ((await real(join(root, folder))).toLowerCase() !== join(home, folder).toLowerCase()) throw Error(t("Won't discard files in a linked folder · {0}", folder));
  // A staged rename frees its old name. A new file there was not selected with the rename.
  for (const { path, from } of found)
    if (from && from.toLowerCase() !== path.toLowerCase() && !asked.has(from) && await fileInfo(join(root, from)))
      throw Error(naming(TAKEN(), [from]));
  // The committed copy comes back, except for files no commit has.
  const committed = (change: GitChange) => change.from ?? (change.index === "A" || change.work === "?" || change.work === "A" ? undefined : change.path);
  const back = found.flatMap(change => committed(change) ?? []);
  const tracked = found.filter(change => change.work !== "?").flatMap(change => change.from ? [change.path, change.from] : [change.path]);
  // The staged version may be different from both HEAD and the file on disk.
  // Keep these entries and no other file's. A tree of the whole index cannot be written while there are conflicts.
  const ours = new Set(tracked), staged = found.some(change => change.index !== ".") &&
    [...tracked.map(path => `0 ${"0".repeat(40)}\t${path}`), ...(await names(root, ["ls-files", "-s"])).filter(line => ours.has(line.slice(line.indexOf("\t") + 1)))].join("\0") + "\0";
  const restoreIndex = () => git(root, ["update-index", "-z", "--index-info"], { input: staged || "" });
  const undoIndex = staged ? async () => {
    if ((await names(root, ["diff", "--cached", ...NAMES])).some(path => ours.has(path))) throw Error(t("Can't undo because this file was staged again."));
    await restoreIndex();
  } : undefined;
  const undo = await replacing(root, dir, [...new Set(found.flatMap(change => change.from ? [change.path, change.from] : [change.path]))], async () => {
    if (tracked.length) await gitOn(root, ["reset", "-q"], tracked);
    try { if (back.length) await gitOn(root, ["restore", "--worktree"], back); }
    catch (error) {
      if (staged) await restoreIndex();
      throw error;
    }
  }, undoIndex);
  return { message: t("Discarded changes in {0} {0|file|files}{1}", found.length, left ? t(". Left {0} nested {0|repository|repositories} unchanged", left) : ""), undo };
}

interface Step { signal: AbortSignal; progress(text: string): void }

async function remoteOf(root: string) {
  const [at, { out }] = await Promise.all([spot(root), look(root, ["config", "-z", "--get-regexp", "^(branch|remote)\\."], { accept: [1] })]), branch = at.branch.replace("refs/heads/", "");
  const settings = new Map(out.toString("utf8").split("\0").map(line => line.split("\n") as [string, string]));
  const remotes = [...settings.keys()].flatMap(key => /^remote\.(.+)\.url$/.exec(key)?.[1] ?? []);
  if (!remotes.length) throw Error(t("No remote repository connected. Run git remote add origin <url> on this PC."));
  const remote = settings.get(`branch.${branch}.remote`) ?? "", merge = settings.get(`branch.${branch}.merge`);
  const alone = remotes.length === 1;
  return merge && remotes.includes(remote) ? { branch, remote, merge, alone } : { branch, remote: remotes.includes("origin") ? "origin" : remotes[0], merge: "", alone };
}

async function push(root: string, { signal, progress }: Step, replace?: string): Promise<GitResult> {
  const { branch, remote, merge } = await remoteOf(root);
  if (!branch) throw Error(t("Can't push while viewing a detached commit. Create a branch first."));
  if (replace && !merge) throw Error(t("No remote branch to overwrite."));
  const { err } = await git(root, ["push", "--progress", ...(replace ? [`--force-with-lease=${merge}:${replace}`] : []),
    ...(merge ? [remote, `HEAD:${merge}`] : ["-u", remote, `HEAD:refs/heads/${branch}`])], { signal, progress, timeout: NETWORK });
  return { message: /Everything up-to-date/.test(err) ? t("Already up to date") : replace ? t("Updated remote to match") : t("Pushed") };
}

const fetch = (root: string, { signal, progress }: Step, remote = "--all") => git(root, ["fetch", "--progress", remote], { signal, progress, timeout: NETWORK });
/** Of every remote. One that is gone for good must not stand in the way of the branch's own. */
const fetchAll = (root: string, step: Step): Promise<GitResult> => fetch(root, step).then(() => ({ message: "" }), async error => {
  const { remote, alone } = await remoteOf(root);
  if (alone) throw error;
  await fetch(root, step, remote);
  return { message: t("Fetched only from {0}. Other remote: {1}", remote, error.message) };
});

/** Merging and reverting stop on a conflict, which is a state to go on from and not a failure. */
async function mayConflict(root: string, work: Promise<unknown>): Promise<number> {
  try { await work; }
  catch (error) {
    const count = await conflictsIn(root);
    if (!count) throw error;
    return count;
  }
  return 0;
}

async function pull(root: string, step: Step, alsoPush: boolean): Promise<GitResult> {
  const { branch, remote, merge } = await remoteOf(root);
  if (!branch) throw Error(t("Can't pull while viewing a detached commit. Switch to a branch first."));
  // Another remote may be gone for good.
  await fetch(root, step, remote);
  if (!merge) throw Error(t("This branch isn't on the remote yet. Push to connect it."));
  step.progress(t("Merging"));
  const { hash: before, branch: now } = await spot(root);
  // An agent may have gone elsewhere while that was fetched, and this would come into its branch.
  if (now !== "refs/heads/" + branch) throw Error(t("The branch changed while pulling. Try again."));
  // Also what they changed since: a file no longer followed here comes back then.
  if (before) await guard(root, ["diff", ...LETTERS, "HEAD...@{upstream}", "--"], { fresh: /[^D]/, whole: true });
  else await guardMove(root, "@{upstream}", true);
  const count = await mayConflict(root, git(root, ["merge", "--no-edit", "--no-stat", "@{upstream}"]));
  if (count) return { message: conflictMessage(count) };
  const after = await spot(root);
  const undo = () => before && before !== after.hash && after.branch === "refs/heads/" + branch
    ? { undo: undoMove(root, before, after, t("Reverted to before pull")) } : {};
  if (alsoPush) {
    try {
      if (after.branch !== "refs/heads/" + branch) throw Error(t("The branch changed meanwhile."));
      step.progress(t("Pushing"));
      await push(root, step);
      return { message: t("Synced") };
    } catch (error) {
      return { failed: true, message: t("Pulled, but couldn't push. {0}", (error as Error).message), ...undo() };
    }
  }
  if (before === after.hash) return { message: t("Already up to date##2") };
  const added = before ? await lookText(root, ["rev-list", "--count", `${before}..@{upstream}`]) : "";
  return { message: added ? t("Pulled {0} {0|commit|commits}", added) : t("Pulled"), ...undo() };
}

/** As the message was written: git's settings for an editor may have it leave out lines. */
const RECORD = ["commit", "-q", "--cleanup=whitespace"];
/** Goes on with the commits that were to be taken with the one that is settled now, past any that brings nothing new. */
const goOn = async (root: string, dir: string, doing: string, step = "--continue"): Promise<number> => {
  const left = () => readFile(join(dir, "sequencer", "todo"), "utf8").catch(() => ""), at = await left();
  // A skip that the PC refused midway may have come to the next one already, which a second skip would leave out.
  const skip = async () => git(root, [doing, await left() === at ? "--skip" : "--continue"]);
  return mayConflict(root, step === "--skip" ? patient(skip) : git(root, [doing, step])).catch(error => {
    if ((error as Error).message !== NOTHING()) throw error;
    return goOn(root, dir, doing, "--skip");
  });
};

/** What others may have by now stays as it is. */
async function guardSent(root: string, hash: string) {
  if (await lookText(root, ["branch", "-r", "--contains", hash])) throw Error(t("This commit is already pushed. Use 'Revert this commit' in History."));
}
/** What the last commit changed is picked for a commit again, and its message comes along. */
async function uncommit(root: string, hash: string): Promise<GitResult> {
  const { branch, hash: last } = await spot(root);
  if (last !== hash) throw Error(t("Another commit was added since then. Check History."));
  const [told] = await Promise.all([lookText(root, ["log", "-1", "--format=%H %P%n%B", hash]), guardSent(root, hash)]);
  const [first, ...lines] = told.split("\n"), [, parent, other] = first.trim().split(" ");
  if (!parent || other) throw Error(t("Can't undo the initial commit or a merge commit."));
  await git(root, ["reset", "--soft", parent]);
  return { message: t("Undid commit. Your changes are still here"), draft: lines.join("\n").trim(), undo: undoable(root, { branch, hash: parent }, async () => {
    await git(root, ["reset", "--soft", hash]);
    return t("Reapplied commit");
  }) };
}
async function commit(root: string, dir: string, { message, all, push: also }: Of<"commit">, step: Step): Promise<GitResult> {
  const [{ hash: before }, doing, index, { changes, owned }] = await Promise.all([spot(root), doingIn(dir), lookText(root, ["write-tree"]).catch(async error => {
    const count = await conflictsIn(root);
    throw count ? Error(conflictMessage(count)) : error;
  }), all || !message.trim() ? readChanges(root) : { changes: [], owned: false }]);
  const own = all ? changes : changes.filter(change => change.index !== "."), title = message.trim() || !doing && titleOf(own, own.length);
  if (!title) throw Error(t("Enter a commit message."));
  // Without --reset git forgets which files it knows to be unchanged, and every look after it reads all of them again.
  const pickAgain = () => git(root, ["read-tree", "--reset", index]);
  if (all) {
    const files = namesOf(changes, true);
    if (!owned) await git(root, ["add", "-A"]);
    // With no name at all git would take everything, also what Office keeps beside its documents.
    else if (files.length) await gitOn(root, ["add", "-A"], files);
  }
  try { await git(root, [...RECORD, "-F", "-"], { input: title + "\n", signal: step.signal }); }
  catch (error) {
    // Stopped in a hook that comes after it, the commit is there.
    if ((await spot(root)).hash === before) {
      // A hook refused it: what was picked for the commit is picked again, and no more.
      if (all) await pickAgain();
      // Its conflicts were settled with what was here already: no commit can end it then.
      if ((error as Error).message !== NOTHING() || doing !== "revert" && doing !== "cherry-pick") throw error;
      const count = await goOn(root, dir, doing, "--skip");
      return { message: count ? conflictMessage(count) : t("No changes, so completed without committing") };
    }
  }
  // Git leaves the others where they are, and nothing would tell of them any more.
  if ((doing === "revert" || doing === "cherry-pick") && await fileInfo(join(dir, "sequencer", "todo"))) {
    const count = await goOn(root, dir, doing);
    if (count) return { message: t("Committed. Next: {0}", conflictMessage(count)) };
  }
  const after = await spot(root);
  let failed = "";
  if (also) {
    try { await push(root, step); return { message: t("Committed and pushed") }; }
    catch (error) { failed = t("Committed, but couldn't push. {0}", (error as Error).message); }
  }
  return { ...(failed ? { message: failed, failed: true } : { message: t("Committed") }), ...(before && !doing ? { undo: undoable(root, after, async () => {
    await guardSent(root, after.hash);
    if (all) await expectCleanIndex(root);
    await git(root, ["reset", "--soft", before]);
    if (all) await pickAgain();
    return t("Undid commit. Your changes are still here##2");
  }) } : {}) };
}

/**
 * Going on with a rebase, git takes lines like `#12 fix` for its own remarks: it leaves them out of the message, or gives up. So such a commit
 * is made here first, but for one that is put together with others or changed.
 */
async function settle(root: string, dir: string) {
  const [picked, ...other] = await Promise.all(["message", "amend", "current-fixups"].map(name => fileInfo(join(dir, "rebase-merge", name))));
  if (!picked || other.some(Boolean) || !/^#/m.test(await lookText(root, ["log", "-1", "--format=%B", "REBASE_HEAD"]))) return;
  await git(root, [...RECORD, "-C", "REBASE_HEAD"]).catch(error => { if ((error as Error).message !== NOTHING()) throw error; });
}

/** Switches to `target`, and says what git leaves as it was or behind. */
async function go(root: string, target: string, args: string[], message: string): Promise<GitResult> {
  const from = await guardMove(root, target), { err } = await git(root, ["switch", ...args]);
  // Git calls it done also when it had to leave files in use as they were.
  if (inUse(err).length) message += ". " + explain(err);
  // Commits made while no branch was checked out. The history does not show them any more, but still finds them by their number.
  const left = /leaving (\d+) commits? behind/.exec(err)?.[1];
  return !left ? { message } : { failed: true, message: t("{0}. To keep {1} detached {1|commit|commits}, create a branch at {2} in History.", message, left, short(from.hash)),
    undo: undoable(root, await spot(root), async () => (await go(root, from.hash, ["--detach", from.hash], t("Returned to previous commit"))).message) };
}

async function checkout(root: string, { kind, name }: Of<"checkout">): Promise<GitResult> {
  if (kind === "commit") {
    if (!/^[0-9a-f]{7,64}$/.test(name)) throw Error(t("Commit not found. It may have been deleted."));
    return go(root, name, ["--detach", name], t("Switched to {0}", short(name)));
  }
  const ref = `refs/${kind === "branch" ? "heads" : "remotes"}/${name}`;
  if (!await refOf(root, ref)) throw Error(t("Branch not found. It may have been deleted."));
  let local = name;
  if (kind === "remote") {
    const remotes = (await lookText(root, ["remote"])).split(/\r?\n/).filter(remote => name.startsWith(remote + "/"));
    local = name.slice(Math.max(...remotes.map(remote => remote.length), name.indexOf("/")) + 1);
    if (!await refOf(root, "refs/heads/" + local)) return go(root, ref, ["-c", local, "--track", name], t("Switched to {0}##2", local));
  }
  return go(root, "refs/heads/" + local, [local], t("Switched to {0}##2", local));
}

async function revert(root: string, hash: string): Promise<GitResult> {
  const { hash: before } = await spot(root);
  const parents = (await lookText(root, ["rev-list", "--parents", "-n1", hash])).split(" ").length - 1;
  if (parents) await guard(root, ["diff", ...LETTERS, hash, hash + "^", "--"], { fresh: /[^D]/, whole: true });
  const count = await mayConflict(root, git(root, ["revert", "--no-edit", ...(parents > 1 ? ["-m", "1"] : []), hash])).catch(async error => {
    if ((error as Error).message !== NOTHING()) throw error;
    await git(root, ["revert", "--abort"]).catch(() => {});
    throw Error(t("This commit is already reverted, so there's nothing to change."));
  });
  if (count) return { message: conflictMessage(count) };
  return { message: t("Created a commit to revert {0}", short(hash)), undo: undoMove(root, before, await spot(root), t("Returned to before revert")) };
}

async function reset(root: string, { hash, keep }: Of<"reset">): Promise<GitResult> {
  const [{ hash: before }, conflicts] = await Promise.all([spot(root), conflictsIn(root)]);
  if (conflicts) throw Error(t("Resolve conflicts first."));
  if (keep) {
    await git(root, ["reset", "--soft", hash]);
    return { message: t("Rolled back to {0}. Later changes are kept", short(hash)), undo: undoable(root, await spot(root), async () => {
      await git(root, ["reset", "--soft", before]);
      return t("Undid roll back");
    }) };
  }
  await Promise.all([guard(root, fromIndex(hash)), guardRemoved(root), guardOverlooked(root)]);
  const saved = await printed(root, ["stash", "create"]);
  const bringBack = async () => {
    if (saved) await partsOf(root, saved).then(parts => unpack(root, saved, parts)).catch(async () => {
      await git(root, ["stash", "store", "-m", t("Paseo: Changes before roll back"), saved]);
      throw Error(t("Uncommitted changes couldn't be restored. Pop them from 'Stashed changes' in Changes."));
    });
  };
  // What is not committed in a submodule is in no stash.
  const hard = (to: string) => git(root, ["reset", "--hard", "-q", "--no-recurse-submodules", to]);
  try { await hard(hash); }
  catch (error) {
    // It stops midway at a file in use, with others already replaced.
    await hard(before).catch(() => {});
    await bringBack();
    throw error;
  }
  return { message: t("Rolled back to {0}", short(hash)), undo: undoable(root, await spot(root), async () => {
    await goBack(root, before);
    await bringBack();
    return t("Undid roll back");
  }) };
}

async function restore(root: string, dir: string, { hash, path }: Of<"restore">): Promise<GitResult> {
  /** By what name git knows the content of the file there. A file in conflict has none in the index (`:0`). */
  const blob = (at: string) => lookText(root, ["rev-parse", "-q", "--verify", `${at}:${path}`], { accept: [1] });
  const [found, picked, now] = await Promise.all([blob(hash), blob(":0"), lookText(root, ["hash-object", "--path", path, "--", path], { accept: [128] })]);
  if (!found) throw Error(t("This commit has no file. It was deleted."));
  if (found === now) return { message: t("Already matches that version") };
  // Only from the index does git note the size of what it writes. By another one, as with other line ends, it would call the file changed.
  const undo = await replacing(root, dir, [path], () => git(root, ["restore", ...(found === picked ? [] : [`--source=${hash}`]), "--worktree", "--", path]));
  return { message: t("Restored {0} to {1}", basename(path), short(hash)), undo };
}

/**
 * Git takes all that is staged for the work it puts an end to. So what the user changed beside that, and ticked since or before, leaves
 * the index first and stays as it is. Only git before 2.34 does not write down what it had made itself.
 */
async function abort(root: string, dir: string): Promise<GitResult> {
  const doing = await doingIn(dir);
  if (!doing) throw Error(t("No operation in progress."));
  const [wrote, { changes }, began] = await Promise.all([names(root, ["diff", ...NAMES, "HEAD", "AUTO_MERGE", "--"]).then(paths => new Set(paths), () => null), readChanges(root),
    // Git's own note of it: a reset since then has moved ORIG_HEAD.
    Promise.all(["rebase-merge/orig-head", "rebase-apply/orig-head", "sequencer/head"].map(name => readFile(join(dir, name), "utf8").catch(() => ""))).then(notes => notes.find(Boolean)?.trim() ?? "HEAD"), guardRemoved(root)]);
  // A rebase that waits with nothing half merged has nothing of its own among the changes.
  const made = wrote ?? (doing === "rebase" && !changes.some(({ conflict }) => conflict) ? new Set<string>() : null);
  const [known, its] = [false, true].map(is => changes.filter(({ path, conflict, work }) => work !== "?" && (!made || conflict || made.has(path)) === is));
  if (doing === "rebase") {
    // It ends with a hard reset, which takes more than what is in the index.
    const lost = known.filter(({ index, work }) => index !== "A" && work !== "A").map(({ path }) => path);
    if (lost.length) throw Error(naming(t("Aborting will revert other edited files too. Save or discard those changes first."), lost));
    await guardOverlooked(root);
  } else await guardHeld(root, its.map(({ path }) => path));
  // What it had taken out comes back, over what was made in its place since. What the user took out leaves the index before.
  const mine = new Set(known.map(({ path }) => path));
  await guard(root, fromIndex(began), { whole: doing === "rebase", but: path => mine.has(path) });
  const staged = known.flatMap(({ path, from }) => from && !made!.has(from) ? [path, from] : [path]), later = namesOf(its.filter(({ conflict }) => !conflict), true);
  // What was written into the files of the work since, to solve a conflict or beside it, is in no commit.
  // The setting has git compare what is in a file that only has another time.
  const other = new Set(wrote && (await look(root, ["-c", "diff.autoRefreshIndex=true", "diff", "-z", ...NAMES, "AUTO_MERGE", "--"])).out.toString("utf8").split("\0")), store = join(dir, "paseo-discarded"), box = join(store, randomUUID());
  // A second working folder has its own beside those of the first.
  const stays = relative(root, store);
  let copies = 0;
  void pruneOlderThan(store, 30, true);
  for (const { path } of its) if ((!wrote || other.has(path)) && (await fileInfo(join(root, path)))?.isFile()) {
    copies++;
    await mkdir(dirname(join(box, path)), { recursive: true });
    await copyFile(join(root, path), join(box, path));
  }
  if (staged.length) await gitOn(root, ["reset", "-q"], staged);
  // Git gives up at a file of its own that was changed once more.
  if (later.length) await gitOn(root, ["add", "-A"], later);
  await git(root, [doing, "--abort"]);
  return { message: t("Aborted and returned to the previous state{0}", (copies ? t(". A copy of {0} modified {0|file|files} is kept in {1} for 30 days", copies, stays.startsWith("..") ? store : stays) : "")) };
}

async function resolve(root: string, dir: string, { path, side }: Of<"resolve">): Promise<GitResult> {
  const found = (await readChanges(root)).changes.find(change => change.conflict && change.path === path);
  if (!found) throw Error(t("Already resolved."));
  let undo: string | undefined, gone = false;
  if (side === "done") {
    const text = await readFile(join(root, path), "latin1").catch(() => "");
    if (/^(?:<{7}|>{7}) /m.test(text)) throw Error(t("Conflict markers (<<<<<<<) remain in this file. Fix them, then try again."));
  } else {
    // These letters mean that the side has no such file.
    gone = (side === "ours" ? ["DU", "UA", "DD"] : ["UD", "AU", "DD"]).includes(found.index + found.work);
    // The file may have been put together by hand, and then both that and the conflict come back.
    const sides = (await names(root, ["ls-files", "-u"])).filter(line => line.slice(line.indexOf("\t") + 1) === path);
    undo = await replacing(root, dir, [path], async () => {
      if (gone) return git(root, ["rm", "-q", "--", path]);
      await git(root, ["checkout", `--${side}`, "--", path]);
      await git(root, ["add", "-A", "--", path]);
    }, async () => { await git(root, ["update-index", "-z", "--index-info"], { input: [`0 ${"0".repeat(40)}\t${path}`, ...sides].join("\0") + "\0" }); });
  }
  if (side === "done") await git(root, ["add", "-A", "--", path]);
  // Outside a merge it was what had been put aside that did not fit, and git keeps that. It is left over only where all of it came back.
  const left = cameBack.get(root), aside = left && !await doingIn(dir) && !await conflictsIn(root) && await asideIn(root) === left ? left : undefined;
  return { message: (gone ? t("Resolved by deleting the file") : t("Resolved")) + (aside ? t(". You can now drop the stashed changes") : ""), undo, aside };
}

/** The commit that holds what was put aside last. */
const asideIn = (root: string) => refOf(root, "refs/stash"), NONE_ASIDE = () => t("No stashed changes.");
async function drop(root: string, meant?: string): Promise<GitResult> {
  const hash = await asideIn(root), { branch } = await spot(root);
  if (!hash) throw Error(NONE_ASIDE());
  if (meant && meant !== hash) throw Error(t("Other changes were stashed meanwhile. Check the list before dropping."));
  const name = await lookText(root, ["log", "-g", "-1", "--format=%gs", "refs/stash"]);
  await git(root, ["stash", "drop", "-q"]);
  return { message: t("Dropped stashed changes"), undo: undoable(root, { branch }, async () => {
    await git(root, ["stash", "store", "-m", name, hash]);
    return t("Restored stashed changes");
  }) };
}

/** Puts changes aside, runs, and brings them back whether it worked or not. */
async function carrying(root: string, run: () => Promise<GitResult>): Promise<GitResult> {
  await Promise.all([guardOverlooked(root), guardRemoved(root), names(root, ["diff", ...NAMES, "HEAD", "--"]).then(paths => guardHeld(root, paths))]);
  const name = t("Paseo: Stashed changes"), saved = await printed(root, ["stash", "create", name]);
  if (!saved) return run();
  const [parts] = await Promise.all([partsOf(root, saved), git(root, ["stash", "store", "-m", name, saved])]);
  // A file in use stops it midway.
  await git(root, ["reset", "--hard", "-q", "--no-recurse-submodules"]).catch(error => { throw Error(t("{0} All your changes are in 'Stashed changes'.", (error as Error).message)); });
  let result: GitResult | undefined, failed: unknown;
  try { result = await run(); } catch (error) { failed = error; }
  let kept = "";
  if (await conflictsIn(root)) kept = t(" Pop stashed changes after resolving conflicts and committing.");
  else if (!await unstash(root, saved, parts).then(() => true, () => false)) kept = t(" Stashed changes overlap with the new content. Check Changes.");
  if (failed) throw kept ? Error((failed as Error).message + kept) : failed;
  // Files are changed again, so going back would have to put them aside once more.
  return { message: result!.message + (kept && "." + kept), failed: result!.failed };
}
/** What a stash is made of: the commit it was made on, the index of then and, after `git stash -u`, new files. `chosen` where that index was not as the commit. */
async function partsOf(root: string, aside: string) {
  const [[base, was], [index, then], [added] = []] = (await lookText(root, ["log", "--no-walk=unsorted", "--format=%H %T", aside + "^@"])).split(/\r?\n/).map(line => line.split(" "));
  return { base, index, added, was, chosen: was !== then && then };
}
type Parts = Awaited<ReturnType<typeof partsOf>>;
/** What was put aside in a repository and came back whole, though beside a conflict. Nothing on the disk tells that later. */
const cameBack = new Map<string, string>();
/** Another stash may have come before `aside` meanwhile. */
async function unstash(root: string, aside: string, parts: Parts) {
  const last = async () => await asideIn(root) === aside, plain = !parts.added && !parts.chosen && await last();
  cameBack.delete(root);
  try { await (plain ? git(root, ["stash", "pop", "-q"]) : unpack(root, aside, parts)); }
  catch (error) { if (plain ? await conflictsIn(root) : (error as { whole?: boolean }).whole) cameBack.set(root, aside); throw error; }
  if (!plain && await last()) await git(root, ["stash", "drop", "-q"]);
}
/**
 * Brings back the files of a stash, what of them was in the index, and new ones. `git stash apply --index` starts five more programs for that, and where
 * this PC refuses one of them the files are left half done. Here each step is one program, and all that can be is ready before a file changes: the new
 * files lie ready too, and are only copied then. The error of a conflict beside which all of it came is `whole`.
 */
async function unpack(root: string, aside: string, { base, index, added, was, chosen }: Parts) {
  const { dir } = (await repositoryOf(root))!, [merged, fresh, patch] = ["merged", "fresh", "patch"].map(name => join(dir, "paseo-" + name)), ready = await mkdtemp(join(dir, "paseo-new-"));
  const mergeIndex = async () => {
    // Most often the index is as it was when the stash was made.
    if (await printed(root, ["write-tree"]).catch(() => "") === was) return chosen;
    await Promise.all([look(root, ["diff-tree", "--binary", "--output=" + patch, was, chosen as string]), copyFile(join(dir, "index"), merged)]);
    // Where it does not fit what is in the index now, the files come back without it.
    const fits = await git(root, ["apply", "--cached", "--whitespace=nowarn", patch], { index: merged }).then(() => true, error => { if (error.message === BLOCKED()) throw error; return false; });
    return fits && printed(root, ["write-tree"], { index: merged });
  };
  /** Whether a file was staged and then written on: what was staged is in this stash alone. */
  const onlyThere = async () => {
    if (!chosen) return false;
    const [staged, since] = await Promise.all([[was, index], [index, aside]].map(two => names(root, ["diff-tree", "-r", ...NAMES, ...two])));
    return staged.some(path => since.includes(path));
  };
  try {
    const [next, files] = await Promise.all([chosen && mergeIndex(),
      added ? printed(root, ["-c", "user.name=Paseo", "-c", "user.email=paseo@localhost", "commit-tree", aside + "^{tree}", "-p", base, "-p", index, "-m", "-"]) : aside,
      added && git(root, ["read-tree", added], { index: fresh })]);
    if (added) await git(root, ["checkout-index", "--all", `--prefix=${ready}/`], { index: fresh });
    const stuck = await git(root, ["stash", "apply", "-q", files]).then(() => null, async error => { if (!await conflictsIn(root)) throw error; return error; });
    // Of the index alone (`-i`), which the files are ahead of. New files come beside a conflict too: once that is solved nobody looks into what is still aside.
    if (next && !stuck) await git(root, ["read-tree", "-i", "-m", next]);
    for (const entry of await readdir(ready, { recursive: true, withFileTypes: true })) if (!entry.isDirectory()) {
      const file = join(entry.parentPath, entry.name);
      await cp(file, join(root, relative(ready, file)), { force: false, errorOnExist: true, verbatimSymlinks: true });
    }
    if (stuck) throw Object.assign(stuck, { whole: !await onlyThere() });
    if (!next && await onlyThere()) throw Error(t("All files were popped. Staged changes didn't match and remain in stashed changes."));
  } finally { await Promise.all([merged, fresh, patch, ready].map(path => rm(path, { recursive: true, force: true }))); }
}

const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
async function clone(folder: string, address: string, { signal, progress }: Step): Promise<GitResult> {
  const name = hubNameOf(address), url = name ? `https://github.com/${name}.git` : address.trim();
  // git also takes addresses that run programs ("ext::"), so only the ordinary kinds go through.
  if (!/^(?:https?:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:|[a-z]:[\\/]|\\\\|\/)/i.test(url)) throw Error(t("Check the repository URL. Example: https://github.com/name/repo"));
  const label = cloneName(url);
  if (!label || /[<>"|?*\x00-\x1f]|^\.+$|[. ]$/.test(label) || RESERVED.test(label)) throw Error(t("Can't determine a folder name from that URL."));
  const target = join(folder, label);
  if (await lstat(target).catch(() => null)) throw Error(t("A folder with that name already exists · {0}", target));
  await mkdir(folder, { recursive: true });
  // Two downloads may choose the same name. A failed one must never remove the winner.
  const stage = await mkdtemp(join(folder, ".paseo-clone-"));
  try {
    await git(folder, ["clone", "--progress", "-c", "core.longpaths=true", "--", url, stage], { signal, progress, timeout: 2 * 3600_000 });
    if (await lstat(target).catch(() => null)) throw Error(t("A folder with that name already exists · {0}", target));
    // A virus scanner or a synced folder reads the new files for a moment, and Windows moves no folder meanwhile.
    await patient(() => rename(stage, target), 15_000, ({ message }) => BUSY.test(message));
  } catch (error) {
    await rm(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    throw error;
  }
  setCloneTo(folder);
  remember(target, true);
  return { message: t("Cloned {0}", label), path: toClient(target) };
}

async function perform(folder: string, action: GitAction, step: Step, carry?: boolean): Promise<GitResult> {
  if (action.type === "clone") return clone(folder, action.url, step);
  if (action.type === "init") {
    if (await repositoryOf(folder)) throw Error(t("This folder is already inside a Git repository."));
    await git(folder, ["init", "-q"]);
    return { message: t("Initialized Git in this folder"), path: toClient(folder) };
  }
  const repository = await repositoryOf(folder);
  if (!repository) throw Error(t("Not a Git repository."));
  const { root, dir } = repository;
  remember(root, true);
  // Putting changes aside would take the merge along, and git forgets what was being merged.
  if ((carry || /^(?:checkout|branch|pull|sync|revert|reset|uncommit)$/.test(action.type)) && await doingIn(dir)) throw Error(t("Finish or abort the merge in progress first."));
  const run = async (): Promise<GitResult> => {
    switch (action.type) {
      case "stage": await gitOn(root, ["add", "-A"], action.paths); return { message: "" };
      case "unstage": await gitOn(root, ["reset", "-q"], action.paths); return { message: "" };
      case "discard": return discard(root, dir, action.paths);
      case "commit": return commit(root, dir, action, step);
      case "push": return push(root, step, action.replace);
      case "pull": case "sync": return pull(root, step, action.type === "sync");
      case "fetch": return fetchAll(root, step);
      case "checkout": return checkout(root, action);
      case "branch": {
        await git(root, ["check-ref-format", "--branch", action.name]).catch(() => { throw Error(t("Branch name has invalid characters. Use - instead of spaces.")); });
        const args = ["-c", action.name], message = t("Created and switched to branch {0}", action.name);
        if (action.from) return go(root, action.from, [...args, action.from], message);
        await git(root, ["switch", ...args]);
        return { message };
      }
      case "revert": return revert(root, action.hash);
      case "reset": return reset(root, action);
      case "uncommit": return uncommit(root, action.hash);
      case "restore": return restore(root, dir, action);
      case "resolve": return resolve(root, dir, action);
      case "abort": return abort(root, dir);
      case "continue": {
        const count = await mayConflict(root, settle(root, dir).then(() => git(root, ["rebase", "--continue"])));
        return { message: count ? conflictMessage(count) : t("Continued") };
      }
      case "unstash": {
        const aside = await asideIn(root);
        if (!aside) throw Error(NONE_ASIDE());
        // What was put aside: of the files, of the index, and of new files.
        const [parts] = await Promise.all([partsOf(root, aside), guard(root, ["log", "--format=", "--diff-merges=first-parent", ...LETTERS, aside, "--not", aside + "^", "--"], { whole: true })]);
        const count = await mayConflict(root, unstash(root, aside, parts));
        return { message: count ? t("{0} Stashed changes were kept.", conflictMessage(count)) : t("Popped stashed changes") };
      }
      case "drop": return drop(root, action.hash);
      case "undo": {
        const undo = undos.get(action.token);
        if (!undo || undo.root !== root) throw Error(t("Time to undo has expired."));
        const message = await undo.run();
        undos.delete(action.token);
        return { message };
      }
    }
  };
  return carry ? carrying(root, run) : run();
}

// The relay drops requests after 30 seconds, so slow actions go on here and the app asks about them.
interface Job { over?: Promise<void>; key: string; folder: string; stop: AbortController; progress: string; result: GitResult | null; error?: unknown; finished?: number }
const jobs = new Map<string, Job>();
const answer = (id: string, job: Job) => {
  if (job.error) throw job.error;
  return { id, result: job.result, progress: job.progress };
};

export const gitAction: Handler<typeof gitActionRpc> = async ({ root, action, carry, request }) => {
  const asked = request && jobs.get(request);
  if (asked) return answer(request, asked);
  const folder = hostPath(root), key = JSON.stringify([folder, action, carry]);
  let id = request ?? randomUUID(), job: Job | undefined;
  for (const [old, item] of jobs) {
    if (item.finished) { if (Date.now() - item.finished > 300_000) jobs.delete(old); }
    else if (item.key === key) jobs.set(id, job = item);
    else if (item.folder === folder.toLowerCase() && action.type !== "clone") throw Error(t("Another task is running in this repo. Try again when it finishes."));
  }
  if (!job) {
    const next: Job = job = { key, folder: action.type === "clone" ? "" : folder.toLowerCase(), stop: new AbortController(), progress: "", result: null };
    jobs.set(id, next);
    next.over = perform(folder, action, { signal: next.stop.signal, progress: text => { next.progress = text; } }, carry)
      .then(result => { next.result = result; }, error => { next.error = error; }).finally(() => { next.finished = Date.now(); });
  }
  await within(job.over, 2500);
  return answer(id, job);
};

export const gitJob: Handler<typeof gitJobRpc> = async ({ id }) => {
  const job = jobs.get(id);
  if (!job) throw Error(t("Didn't receive the result. Check History and Changes."));
  await within(job.over, 1000);
  return answer(id, job);
};

/** Only downloads, uploads and a commit stop, whose hooks may go on for ever. Other local steps are short and must not be cut in half. */
export const gitCancel: Handler<typeof gitCancelRpc> = async ({ id }) => {
  jobs.get(id)?.stop.abort();
  return true;
};

export function closeGit() {
  for (const job of jobs.values()) job.stop.abort();
  jobs.clear();
  undos.clear();
  cameBack.clear();
}
