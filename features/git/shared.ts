import { defineRpc } from "../../host/contract";
import { z } from "zod";
import { t } from "../../core/shared/words";

const text = z.string();
const path = text.min(1);
const hash = text.regex(/^[0-9a-f]{7,64}$/);
const paths = z.array(path).min(1).max(5000);

export const gitPanelParams = z.object({
  /** Any folder inside the repository to show. */
  path: text.optional(),
  /** With `path`: what of it, where that is not what was shown last. */
  show: z.literal("changes").optional(),
});

/** One changed file. `index` and `work` are git's letters against HEAD and against the index; "." is unchanged. */
const change = z.object({
  path: text, from: text.optional(), index: text, work: text, conflict: z.boolean(),
  /** When the file was last written, which tells of a second change to it. */
  at: z.number().optional(),
});
export type GitChange = z.infer<typeof change>;
/** The part of the list a change is in, and their order: conflicts, files that were there before, and what is new or has a new name. Ticking a file does not move it. */
export const rankOf = ({ conflict, from, index, work }: GitChange) => conflict ? 0 : from || work === "?" || work === "A" || index === "A" ? 2 : 1;
/** What to name to git for staging or for the way back. It refuses names it finds nowhere, such as a file whose removal is staged already. */
export const namesOf = (changes: GitChange[], staging: boolean) => changes.flatMap(({ path, from, index, work }) =>
  (staging ? work : index) === "." ? [] : from && (staging ? work : index) === "R" ? [path, from] : [path]);
/** What a commit is called when nothing was written: the first of its files, and how many more there are. */
export const titleOf = ([first]: GitChange[], count: number) => !first ? "" : first.path.replace(/\/$/, "").split("/").at(-1)! + (count > 1 ? t(" and {0} more", count - 1) : "");

const branch = z.object({ name: text, remote: z.boolean(), current: z.boolean(), hash: text, at: z.number() });

const status = z.object({
  root: text, name: text,
  /** Null while a commit instead of a branch is checked out. */
  branch: text.nullable(),
  /** Null before the first commit. */
  head: text.nullable(),
  upstream: z.object({ name: text, hash: text, ahead: z.number(), behind: z.number() }).nullable(),
  remotes: z.array(text),
  /** The project page, when the remote is on GitHub. */
  web: text.nullable(),
  /** An operation that stopped for conflicts. */
  doing: z.enum(["merge", "revert", "cherry-pick", "rebase"]).nullable(),
  message: text,
  changes: z.array(change), total: z.number(), stashes: z.number(),
  /** Null where the app has them already. A repository may have hundreds, and other things change more often. */
  branches: z.array(branch).nullable(),
  /** Stands for the branches. */
  names: text,
  /** Stands for all of the above. */
  tag: text,
});
export type GitStatus = z.infer<typeof status> & { branches: z.infer<typeof branch>[] };

export const gitStatusRpc = defineRpc({
  name: "git.status",
  /** `have` and `names` are of the answer the app still has. */
  input: z.object({ path, have: text.optional(), names: text.optional() }),
  /** Null when the folder is in no repository. */
  output: z.union([status, z.object({ same: z.literal(true) })]).nullable(),
});

const ref = z.object({ name: text, kind: z.enum(["branch", "remote", "tag", "head"]), current: z.boolean() });
export type GitRef = z.infer<typeof ref>;
const commit = z.object({ hash: text, parents: z.array(text), author: text, at: z.number(), refs: z.array(ref), subject: text });
export type GitCommit = z.infer<typeof commit>;

export const gitLogRpc = defineRpc({
  name: "git.log",
  input: z.object({ root: path, skip: z.number().int().nonnegative(), limit: z.number().int().min(1).max(200), all: z.boolean(), search: text.optional() }),
  output: z.object({ commits: z.array(commit), more: z.boolean() }),
});

const diffFile = z.object({
  path: text, from: text.optional(), status: z.enum(["added", "deleted", "renamed", "modified"]),
  additions: z.number(), deletions: z.number(), binary: z.boolean(),
  /** Hunks as git prints them, from the first "@@". */
  patch: text, truncated: z.boolean(),
});
export type GitDiffFile = z.infer<typeof diffFile>;
/** Above this many files a diff starts closed. */
export const OPEN_FILES = 12;

export const gitDiffRpc = defineRpc({
  name: "git.diff",
  /** Without a hash: everything not committed yet. `all` sends every patch, also of more files than start open. */
  input: z.object({ root: path, hash: hash.optional(), all: z.boolean().optional(),
    /** One file only. `from` is its name before, when it was renamed. */
    path: path.optional(), from: path.optional() }),
  output: z.object({
    message: text,
    files: z.array(diffFile), total: z.number(),
  }),
});

const action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("stage"), paths }),
  z.object({ type: z.literal("unstage"), paths }),
  z.object({ type: z.literal("discard"), paths }),
  /** `all` takes every change, not only the staged ones. */
  z.object({ type: z.literal("commit"), message: text, all: z.boolean(), push: z.boolean() }),
  /** `replace` is the remote commit the user agreed to overwrite. */
  z.object({ type: z.literal("push"), replace: hash.optional() }),
  z.object({ type: z.literal("pull") }),
  z.object({ type: z.literal("sync") }),
  z.object({ type: z.literal("fetch") }),
  z.object({ type: z.literal("checkout"), kind: z.enum(["branch", "remote", "commit"]), name: path }),
  z.object({ type: z.literal("branch"), name: path, from: hash.optional() }),
  z.object({ type: z.literal("revert"), hash }),
  /** Takes the last commit apart, to be written anew. `hash` is the one the user saw as the last. */
  z.object({ type: z.literal("uncommit"), hash }),
  /** `keep` leaves what the removed commits changed as staged changes. */
  z.object({ type: z.literal("reset"), hash, keep: z.boolean() }),
  /** One file as it was in a commit. */
  z.object({ type: z.literal("restore"), hash, path }),
  z.object({ type: z.literal("resolve"), path, side: z.enum(["ours", "theirs", "done"]) }),
  z.object({ type: z.literal("abort") }),
  z.object({ type: z.literal("continue") }),
  z.object({ type: z.literal("unstash") }),
  /** Throws away what was put aside last. */
  /** Only if it is still the last that was put aside. */
  z.object({ type: z.literal("drop"), hash: hash.optional() }),
  z.object({ type: z.literal("undo"), token: path }),
  z.object({ type: z.literal("init") }),
  /** Here `root` is the folder the repository goes in. */
  z.object({ type: z.literal("clone"), url: path }),
]);
export type GitAction = z.infer<typeof action>;

const result = z.object({
  message: text,
  /** Takes the action back, passed to `undo`. */
  undo: text.optional(),
  /** The repository a clone or init made. */
  path: text.optional(),
  /** The message of a commit that was taken apart. */
  draft: text.optional(),
  /** The hash of what was put aside, once all of it is in the files and it is only left over. */
  aside: text.optional(),
  /** Only a part was done. The message says what was not. */
  failed: z.boolean().optional(),
});
export type GitResult = z.infer<typeof result>;
const progress = z.object({ id: text, result: result.nullable(), progress: text });

/** Quick actions answer at once. Others go on, and `git.job` tells when they are done. */
export const gitActionRpc = defineRpc({ name: "git.action", output: progress,
  /** `carry` puts uncommitted changes aside while the action runs, and back afterwards. */
  input: z.object({ root: path, action, carry: z.boolean().optional(),
    /** One press of a button. Asked again under this name, as where the answer was lost, it is not done twice. */
    request: path.optional() }) });
export const gitJobRpc = defineRpc({ name: "git.job", input: z.object({ id: path }), output: progress });
export const gitCancelRpc = defineRpc({ name: "git.cancel", input: z.object({ id: path }), output: z.boolean() });

/** Parts of messages the app offers a way on for. */
export const REJECTED = () => t("Remote has commits you haven't pulled");
export const IN_THE_WAY = () => t("Overlaps with uncommitted changes");

const place = z.object({ path: text, name: text, branch: text, recent: z.boolean() });
export const gitPlacesRpc = defineRpc({
  name: "git.places", input: z.object({}),
  /** `more`: the PC is still looking for others. */
  output: z.object({ repos: z.array(place), more: z.boolean(), cloneTo: text }),
});

const hubRepo = z.object({ name: text, description: text, private: z.boolean(), at: z.number(), local: text.nullable() });
export type HubRepo = z.infer<typeof hubRepo>;
export const hubListRpc = defineRpc({ name: "git.github", input: z.object({ refresh: z.boolean() }), output: z.array(hubRepo) });
const hubName = text.regex(/^[\w.-]+\/[\w.-]+$/);
export const hubViewRpc = defineRpc({
  name: "git.github-view", input: z.object({ name: hubName }),
  output: hubRepo.extend({ branch: text, readme: text }),
});
/** The commits of its branches that moved last, as GitHub has them: nothing of it has to be on this PC. */
export const hubLogRpc = defineRpc({
  name: "git.github-log",
  /** `until` is the `next` of the answer before. */
  input: z.object({ name: hubName, until: z.number().optional() }),
  /** `at` is when it was committed, not when it was written: what lies between two answers is told by that alone. */
  output: z.object({ commits: z.array(commit), next: z.number().nullable() }),
});
export const hubDiffRpc = defineRpc({ name: "git.github-diff", output: gitDiffRpc.output, input: z.object({ name: hubName, hash,
  /** One file only, however long. */
  path: path.optional() }) });

/** `owner/name` from a GitHub address or that name itself; null for anything else. */
export function hubNameOf(input: string): string | null {
  // A port only follows in an address that names its protocol: elsewhere the colon stands before the owner.
  const value = input.trim().replace(/^(?:\w+:\/\/(?:[^/@\s]+@)?(?:www\.|ssh\.)?github\.com(?::\d+)?\/|(?:[^/@\s]+@)?(?:www\.|ssh\.)?github\.com[/:])/i, "").replace(/(?:\.git)?\/?$/, "");
  return /^[\w.-]+\/[\w.-]+$/.test(value) ? value : null;
}

/** The folder a clone makes, as git itself names it. */
export const cloneName = (url: string) => (hubNameOf(url) ?? url.trim()).replace(/[\\/]+$/, "").split(/[\\/:]/).pop()!.replace(/\.git$/, "");
