import type { GitCommit, GitDiffFile, GitRef, hubDiffRpc, hubLogRpc } from "../shared";
import type { Handler } from "../../../core/server/reads";
import { json } from "./places";
import { remembering, SENT, SENT_ONE, shorten } from "./read";

/** So many branches have their lines drawn, those that moved last, and so many commits of each are asked for at once. The others only have their names at a commit that is there. */
const TIPS = 12, EACH = 50, MOST = 100, MORE = 5;

interface Tip { oid: string; committedDate?: string }
interface Refs { repository: { defaultBranchRef: { name: string; target: Tip } | null; heads: { nodes: { name: string; target: Tip }[] }; tags: { nodes: { name: string; target: Tip & { target?: Tip } }[] } } }
interface Known { tips: string[]; names: Map<string, GitRef[]> }
type Walked = Record<string, { history?: { pageInfo: { hasNextPage: boolean }; nodes: { oid: string; committedDate: string; messageHeadline: string; author: { name: string | null } | null; parents: { nodes: Required<Tip>[] } }[] } } | null>;

/** Asks for all of it at once: a call for each branch would take seconds. */
const ask = async <T>(name: string, declared: string, fields: string, values: Record<string, string> = {}) => {
  const [owner, repo] = name.split("/");
  return (await json<{ data: T }>(["graphql", "-f", `query=query($owner:String!,$repo:String!${declared}){repository(owner:$owner,name:$repo){${fields}}}`,
    ...Object.entries({ owner, repo, ...values }).flatMap(([key, value]) => ["-f", `${key}=${value}`])])).data;
};

async function readRefs(name: string): Promise<Known> {
  const { repository: { defaultBranchRef: main, heads, tags } } = await ask<Refs>(name, "", `defaultBranchRef{name target{oid}}
    heads:refs(refPrefix:"refs/heads/",first:100){nodes{name target{oid ...on Commit{committedDate}}}}
    tags:refs(refPrefix:"refs/tags/",first:50,orderBy:{field:TAG_COMMIT_DATE,direction:DESC}){nodes{name target{oid ...on Tag{target{oid}}}}}`);
  const names = new Map<string, GitRef[]>(), add = (hash: string, ref: GitRef) => names.set(hash, [...names.get(hash) ?? [], ref]);
  const last = heads.nodes.filter(({ name }) => name !== main?.name).sort((a, b) => Date.parse(b.target.committedDate ?? "") - Date.parse(a.target.committedDate ?? ""));
  if (main) add(main.target.oid, { name: main.name, kind: "branch", current: true });
  for (const { name, target } of last) add(target.oid, { name, kind: "branch", current: false });
  // A tag with a message is an object of its own, which leads to the commit.
  for (const { name, target } of tags.nodes) add(target.target?.oid ?? target.oid, { name, kind: "tag", current: false });
  return { names, tips: [...new Set([...main ? [main.target.oid] : [], ...last.map(({ target }) => target.oid)])].slice(0, TIPS) };
}

/** What was looked at last: the commits further down are of the same branches as those above them, also when somebody pushes meanwhile. */
const known = new Map<string, Known>();
export const hubLog: Handler<typeof hubLogRpc> = async ({ name, until }) => {
  const refs = until !== undefined && known.get(name) || await readRefs(name);
  known.delete(name);
  known.set(name, refs);
  if (known.size > 20) known.delete(known.keys().next().value!);
  if (!refs.tips.length) return { commits: [], next: null };
  /** When those were committed that others are made on. */
  const below = new Map<string, number>();
  /** `cut`: below where one branch was cut off its commits would be missing between those of the others. */
  const walk = async (tips: string[], each: number, until?: number) => {
    const { repository } = await ask<{ repository: Walked }>(name, ",$until:GitTimestamp", tips.map((tip, i) => `t${i}:object(oid:"${tip}"){...on Commit{history(first:${each},until:$until){
      pageInfo{hasNextPage} nodes{oid committedDate messageHeadline author{name} parents(first:8){nodes{oid committedDate}}}}}}`).join(" "), until === undefined ? {} : { until: new Date(until).toISOString() });
    const all = new Map<string, GitCommit>();
    let cut = -Infinity;
    for (const history of Object.values(repository).flatMap(tip => tip?.history ?? [])) {
      for (const { parents } of history.nodes) for (const { oid, committedDate } of parents.nodes) below.set(oid, Date.parse(committedDate));
      for (const { oid, committedDate, messageHeadline, author, parents } of history.nodes) all.set(oid, { hash: oid, parents: parents.nodes.map(parent => parent.oid), author: author?.name ?? "", at: Date.parse(committedDate),
        refs: refs.names.get(oid) ?? [], subject: messageHeadline });
      if (history.pageInfo.hasNextPage) cut = Math.max(cut, Math.min(...history.nodes.map(({ committedDate }) => Date.parse(committedDate))));
    }
    return { all, cut };
  };
  // The next answer begins with that very second, which more commits may be of. After a rebase they are all of one: then as many as GitHub gives are asked for, and it goes on below.
  let { all, cut } = await walk(refs.tips, EACH, until);
  if (cut === until) ({ all, cut } = await walk(refs.tips, MOST, until));
  // A PC whose clock is behind makes a commit older than what it is made on. That is too new for the answers that follow, so it is asked for by its name.
  for (let turn = 0; turn < MORE; turn++) {
    const newer = [...below].filter(([oid, at]) => at > cut && !all.has(oid)).slice(0, TIPS).map(([oid]) => oid);
    if (!newer.length) break;
    for (const [oid, commit] of (await walk(newer, EACH)).all) if (commit.at > cut) all.set(oid, commit);
  }
  return { commits: [...all.values()].filter(({ at }) => at >= cut), next: cut === -Infinity ? null : cut === until ? cut - 1000 : cut };
};

interface Changed { message: string; files: { path: string; from: string | null; blob: string; status: string; additions: number; deletions: number; patch: string | null }[] }
const STATUS: Record<string, GitDiffFile["status"]> = { added: "added", copied: "added", removed: "deleted", renamed: "renamed" };
/** GitHub gives the files of a commit in parts of so many. */
const PART = 300, PARTS = 4;
/** What git calls a file with nothing in it. */
const EMPTY = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
const changed = remembering(20);
export const hubDiff: Handler<typeof hubDiffRpc> = async ({ name, hash, path }) => {
  const { message, files } = await changed([name, hash], async () => {
    let message = "", more = true;
    const files: Changed["files"] = [];
    for (let page = 1; more && page <= PARTS; page++) {
      const part = await json<Changed>([`repos/${name}/commits/${hash}?per_page=${PART}&page=${page}`, "--jq",
        "{message:.commit.message,files:[(.files//[])[]|{path:.filename,from:.previous_filename,blob:.sha,status,additions,deletions,patch}]}"]);
      message = part.message;
      files.push(...part.files);
      more = part.files.length === PART;
    }
    return { message, files };
  }, () => true);
  const shown = path ? files.filter(file => file.path === path) : files;
  let sent = 0;
  return { message: message.trim(), total: shown.length, files: shown.map(({ path: name, from, blob, status, additions, deletions, patch }): GitDiffFile => {
    // GitHub leaves out the lines of a picture, which counts none, and those of a file that is too long.
    const text = shorten(patch ?? ""), fits = (sent += text.length) <= (path ? SENT_ONE : SENT), lines = additions + deletions > 0;
    return { path: name, ...(from ? { from } : {}), status: STATUS[status] ?? "modified", additions, deletions, binary: patch === null && !lines && status !== "renamed" && blob !== EMPTY, patch: fits ? text : "", truncated: !fits || patch === null && lines };
  }) };
};
