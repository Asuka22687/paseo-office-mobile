import { isUtf8 } from "node:buffer";
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { TextDecoder } from "node:util";
import { IN_THE_WAY, REJECTED } from "../shared";
import { CANCELLED, MIB } from "../../../core/server/memory";
import { BLOCKED, patient as again, starting } from "../../../core/server/program";
import { killTree } from "../../../core/server/workers";
import { t } from "../../../core/shared/words";

export interface RunOptions {
  input?: string;
  signal?: AbortSignal;
  timeout?: number;
  /** Told how far a download or upload is. */
  progress?(text: string): void;
  /** The most bytes worth waiting for. The answer ends there, with a `code` below zero. */
  limit?: number;
  /** Exit codes that are an answer, not a failure. */
  accept?: number[];
  /** Runs hooks. What one leaves running holds the output open, and nobody waits for that. */
  hooks?: boolean;
  /** A file to be used in place of the repository's index. */
  index?: string;
}
export interface Ran { out: Buffer; code: number; err: string }

// No window may open on a PC nobody sits at: a missing login has to fail instead of asking. An empty name also stands before the program that
// git's settings, or the editor Paseo was started from, have for that.
const QUIET = {
  GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", GCM_INTERACTIVE: "never", SSH_ASKPASS_REQUIRE: "never", GH_PROMPT_DISABLED: "1", NO_COLOR: "1",
  GIT_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no", LC_ALL: "C.UTF-8", LANGUAGE: "en",
};
/** What names files means those very names. Hooks get this too, whose own patterns would match nothing, but a commit names none. */
const LITERAL = { GIT_LITERAL_PATHSPECS: "1" };
const INHERITED = /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|PREFIX|OBJECT_DIRECTORY|COMMON_DIR|NAMESPACE)$/i;

function run(program: string, args: string[], options: RunOptions, env: NodeJS.ProcessEnv = {}): Promise<Ran> {
  const { input, signal, timeout = 20_000, progress, accept = [], limit, hooks, index } = options;
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !INHERITED.test(name)));
  return starting(() => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error(CANCELLED()));
    let late = false;
    const child = execFile(program, args, {
      env: { ...inherited, ...QUIET, ...(args.some(arg => /^--$|^--pathspec/.test(arg)) ? LITERAL : {}), ...(index ? { GIT_INDEX_FILE: index } : {}), ...env }, windowsHide: true, maxBuffer: limit ?? 48 * MIB, encoding: "buffer",
    }, (error, out, stderr) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return reject(Error(CANCELLED()));
      const err = stderr.toString("utf8");
      const code = error ? error.code as unknown : 0;
      if (typeof code === "number" && (code === 0 || accept.includes(code))) return resolve({ out, code, err });
      if (late) return reject(Error(t("Timed out. Check your connection and repo size.")));
      if (code === "ENOENT") return reject(Error(program === "gh" ? NO_GH() : t("Git isn't installed on this PC.")));
      if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return limit ? resolve({ out, code: -1, err }) : reject(Error(t("Content is too large to display.")));
      reject(Error(explain(err, out.toString("utf8"))));
    });
    const stop = () => killTree(child);
    const timer = setTimeout(() => { late = true; stop(); }, timeout);
    signal?.addEventListener("abort", stop, { once: true });
    child.stderr?.on("data", chunk => {
      const step = progress && progressOf(String(chunk));
      if (step) progress(step);
    });
    if (hooks) child.once("exit", () => setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); }, 1000));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  }));
}

const NO_GH = () => t("GitHub CLI (gh) isn't installed. Enter the repo URL to clone instead.");

const IN_USE = () => t("Couldn't update files in use by another app. Close it and check Changes.");
/** Said before anything was changed. */
export const HELD = () => t("Stopped because another app is using the files. Close it and try again.");
const BLOCKED_FILE = /unable to (?:unlink old|create file) '?(.+?)'?: (?:Invalid argument|Permission denied)/;
/** Of a file to be read, for a commit or to be put aside. */
const UNREADABLE = () => t("Couldn't read a file held by another app. Close it and try again."), UNREADABLE_FILE = /open\("(.+?)"\): (?:Permission denied|Invalid argument)/;
export const TAKEN = () => t("Stopped due to conflict with an untracked file. Move or commit it, then try again.");
export const NOTHING = () => t("No changes to commit.");
/** The files in the way: a line for each, or one that git is only told of. */
const NAMED = /^(?:\t|error: Entry ')(.+?)(?:' (?:not uptodate|would be over).*)?$/;

/** This PC refuses every program git's own helpers now and then, mostly for ten seconds, sometimes for over fifteen. */
const CHANGING_MS = 40_000, LOOKING_MS = 15_000;
/** Runs again what git gave up because of it. */
export const patient = <T>(run: () => Promise<T>, ms = CHANGING_MS, passes = (error: Error) => error.message === BLOCKED()) => again(run, ms, passes);

// Settings of the PC or of a repository that would change how answers read, or in which code page messages are.
const SETTINGS = ["core.quotepath=false", "core.fsmonitor=false", "color.ui=false", "color.diff=false", "i18n.commitEncoding=UTF-8", "i18n.logOutputEncoding=UTF-8",
  "log.showSignature=false", "log.showRoot=true", "status.renames=true", "diff.renames=true", "diff.relative=false", "diff.submodule=short",
  // Without it git says nothing of new files with a long path, leaves them out of a commit, and stops a pull that brings one halfway.
  "core.longpaths=true",
  // Or a diff writes the index whatever GIT_OPTIONAL_LOCKS says, once a file has another time and the same content.
  "diff.autoRefreshIndex=false"].flatMap(value => ["-c", value]);
/** Where Git for Windows has the real one: beside the `cmd` folder in the PATH, or wherever that one says. */
async function home() {
  const there = (path: string) => access(path).then(() => true, () => false);
  for (const folder of (process.env.PATH ?? "").split(delimiter)) if (/[\\/]cmd[\\/]?$/i.test(folder) && await there(join(folder, "git.exe")))
    for (const kind of ["mingw64", "ucrt64", "clangarm64"]) if (await there(join(folder, "..", kind, "bin", "git.exe"))) return join(folder, "..", kind);
  return join((await run("git", ["--exec-path"], {})).out.toString("utf8").trim(), "../..");
}
/**
 * The git in the PATH of Windows only puts its own folders before the PATH and starts the real one, which
 * takes a third of the time of a short command. This finds the real one and its folders.
 */
let real: Promise<{ program: string; env: NodeJS.ProcessEnv }> | undefined;
const direct = () => real ??= home().then(async home => {
  const program = join(home, "bin", "git.exe");
  await access(program);
  return { program, env: { PATH: [join(home, "bin"), join(home, "../usr/bin"), process.env.PATH].join(delimiter) } };
}).catch(() => ({ program: "git", env: {} }));
/** Changes the repository. Those that refuse to run twice or lose nothing by it start over when they were blocked. */
export const git = (root: string, args: string[], options: RunOptions = {}) => {
  const start = async () => {
    const { program, env } = await direct();
    return run(program, [...SETTINGS, "-C", root, ...args], { timeout: 600_000, hooks: true, ...options }, env);
  };
  return /^(?:push|fetch|clone|add|merge|(?:revert|cherry-pick)(?! --skip)|stash (?:create|apply)|read-tree|checkout-index)\b/.test(args.slice(0, 2).join(" ")) ? patient(start) : start();
};
/** Only looks, and takes no lock an agent working in the same folder could trip over. */
export const look = async (root: string, args: string[], options: RunOptions = {}) => {
  const { program, env } = await direct();
  return patient(() => run(program, [...SETTINGS, "-C", root, ...args], options, { ...env, GIT_OPTIONAL_LOCKS: "0" }), LOOKING_MS);
};
export const lookText = async (root: string, args: string[], options?: RunOptions) =>
  (await look(root, args, options)).out.toString("utf8").trim();
export const gh = async (args: string[]) => (await run("gh", args, {})).out;

const STEPS = (): [RegExp, string][] => [
  [/Receiving objects/, t("Downloading")], [/Resolving deltas/, t("Resolving")], [/Updating files/, t("Updating files")],
  [/Writing objects/, t("Uploading")], [/(?:Counting|Compressing|Enumerating) objects/, t("Preparing")],
];
export function progressOf(chunk: string): string | null {
  const last = chunk.split(/[\r\n]+/).filter(line => /\d%/.test(line)).pop();
  const step = last && STEPS().find(([pattern]) => pattern.test(last));
  return step ? `${step[1]} ${/(\d+)%/.exec(last)![1]}%` : null;
}

/**
 * Source files here are UTF-8 or, in older projects, CP949. Where one becomes the other a patch has lines of both: Korean takes three
 * bytes in UTF-8, which nothing in CP949 looks like.
 */
export function decode(bytes: Buffer): string {
  if (isUtf8(bytes)) return bytes.toString("utf8");
  const cp949 = new TextDecoder("euc-kr");
  let text = "", from = 0, utf8 = false;
  const read = (to: number) => { text += utf8 ? bytes.toString("utf8", from, to) : cp949.decode(bytes.subarray(from, to)); from = to; };
  for (let at = 0, end; at < bytes.length; at = end) {
    end = bytes.indexOf("\n", at) + 1 || bytes.length;
    const line = bytes.subarray(at, end), is = isUtf8(line) && /[\u0800-\uffff]/.test(line.toString("utf8"));
    if (is !== utf8) { read(at); utf8 = is; }
  }
  read(bytes.length);
  return text;
}

/** What git says, what that means, and where in it the names of files are. */
const WRONG = (): [RegExp, string, RegExp?][] => [
  [/cannot (?:spawn|run) .*Permission denied/, BLOCKED()],
  [/stale info/, t("Remote changed again. Check incoming commits.")],
  [/GH001|exceeds GitHub's file size limit/, t("GitHub rejects files over 100 MB. Remove it from the commit.")],
  [/GH006|protected branch/i, t("GitHub rejected pushing to a protected branch. Push to a new branch instead.")],
  [/\[rejected\]|non-fast-forward|fetch first/, t("{0}. Pull before you push.", REJECTED())],
  [/untracked working tree files would be (?:overwritten|removed)|already exists, no checkout/, TAKEN(), NAMED],
  [/would be overwritten by|commit your changes or stash|not uptodate|cannot (?:revert|pull|merge|rebase).*(?:uncommitted|unstaged)/i, IN_THE_WAY(), NAMED],
  [/pathspec .* did not match any file/, t("The file list changed and was refreshed. Try again.")],
  [/Filename too long/, t("Path is too long to create files. Clone to a shorter path.")],
  [BLOCKED_FILE, IN_USE(), BLOCKED_FILE],
  [UNREADABLE_FILE, UNREADABLE(), UNREADABLE_FILE],
  [/Repository not found|does not appear to be a git repository|Not Found \(HTTP 404/, t("Remote repository not found. Check the URL and access permissions.")],
  [/gh auth login|not logged in|Authentication failed|could not read (?:Username|Password)|Permission denied \(|terminal prompts disabled|error: 40[13]|HTTP 401/i,
    t("Sign-in or permission required. Run gh auth login on the PC.")],
  [/smudge filter lfs failed|external filter 'git-lfs/, t("Couldn't fetch large files (Git LFS). Check internet and LFS storage on the PC.")],
  [/Host key verification failed/, t("Unverified server. Run git fetch once in a terminal on the PC.")],
  [/Could not resolve host|error connecting|unable to access|Connection (?:timed out|refused|reset|closed)|Failed to connect/, t("Couldn't connect to remote. Check internet connection on the PC.")],
  [/no such branch: 'HEAD/, t("Branch not found on remote. If it was deleted, push to recreate it.")],
  [/a branch named .* already exists/, t("A branch with that name already exists. Use another name or switch to it.")],
  [/already used by worktree/, t("Can't switch to a branch open in another worktree.")],
  [/index\.lock|another git process/i, t("Another Git process is using this repo. Try again when it finishes.")],
  [/tell me who you are|empty ident|unable to auto-detect email/i, t("Git user name and email are missing. Set user.name and user.email in git config on the PC.")],
  [/dubious ownership/, t("Git blocked this folder due to different owner. Add it to safe.directory on the PC if you trust it.")],
  [/cannot change to/, t("Folder not found.")],
  [/reset in the middle of a merge|cannot switch branch while/, t("Finish or abort the merge in progress first.")],
  [/bad revision 'HEAD'/, t("Can't do this before the first commit. Commit first.")],
  [/nothing (?:added )?to commit|no changes added/, NOTHING()],
];

const filesOf = (pattern: RegExp, text: string) => [...text.matchAll(RegExp(pattern, "gm"))].map(match => match[1]);
/** With the first of the files it is about. */
export const naming = (said: string, files: string[]) => said + (files.length ? ` (${files.slice(0, 5).join(", ")}${files.length > 5 ? t(" and {0} more", files.length - 5) : ""})` : "");
/** What went wrong in the language of the app, or git's own words without its progress lines and any password in an address. */
export function explain(err: string, out = ""): string {
  const text = `${err}\n${out}`, [, known, names] = WRONG().find(([pattern]) => pattern.test(text)) ?? [];
  if (known) return naming(known, names ? filesOf(names, text) : []);
  const lines = (err.trim() || out).split(/[\r\n]+/).filter(line => line.trim() && !/\d%|^hint:|^Cloning into|^warning: in the working copy/.test(line));
  return scrub(lines.slice(-8).join("\n").replace(/^(?:fatal|error): /gm, "")).slice(-600) || t("Git operation failed.");
}
/** Files git had to leave as they were. */
export const inUse = (text: string) => filesOf(BLOCKED_FILE, text);

export const scrub = (text: string) => text.replace(/(\w+:\/\/)[^/@\s]+@/g, "$1");
