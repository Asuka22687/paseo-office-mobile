import { t } from "../../../core/shared/words";
import { isBusy, type Job, type Line, newest, SHOWN, type Space, type SpaceState, variant, works } from "./model";

// An AI can have others work for it. Paseo tells which had another one made, and leaves it to whoever draws the list how these stand
// together. That is all decided here: once Paseo gathers them itself, what it does goes from this file, and from no other.

const byName = variant<"state" | "by" | "kin">(), resting = variant<"state" | "unconfirmed", Job>();
/**
 * One that an AI had made for a job, with a workspace of its own, stands by itself as any other and says who asked for it. That it is done is told to
 * the one that asked, and it bears no mark for that, unless the user wrote in it or has it pinned. All that hang together so are one family.
 */
export function named(spaces: Space[]): Space[] {
  const known = new Map(spaces.map(space => [space.key, space])), kin = new Map<Space, SpaceState>();
  const first = (space: Space, met: readonly Space[] = []): Space => { const by = known.get(space.lead ?? ""); return by && !met.includes(by) ? first(by, [...met, space]) : space; };
  const all = spaces.map(space => {
    const by = known.get(space.asker ?? ""), state = by && !space.pinned && space.state === "attention" && !space.spoken ? "done" : space.state, head = first(space), now = kin.get(head);
    if (state !== "done" && !(now && isBusy(now))) kin.set(head, state);
    return { space, head, own: { by: by?.title, state } };
  });
  return all.map(({ space, head, own }) => own.by !== undefined || own.state === "done" && kin.has(head) ? byName(space, { ...own, kin: kin.get(head) }) : space);
}
const links = new WeakMap<Space, Job>();
/** Paseo counts what works in a workspace in with it. Where that rests, or its PC is lost, nothing is known to go on in here either. */
export function settled(jobs: readonly Job[], spaces: readonly Space[]): Job[] {
  const known = new Map(spaces.map(space => [space.key, space]));
  const result = jobs.map(job => {
    const state = known.get(job.at.key)?.state;
    return works(job) && (state === "done" || state === "attention") ? resting(job, { state: "done", unconfirmed: true }) : job;
  });
  // Separate workspaces report their own state even when the parent rests.
  for (const child of spaces) {
    const parent = child.asker && known.get(child.asker);
    if (!parent || parent === child || parent.host !== child.host) continue;
    const { key, host, title, state, used, ref, project } = child;
    let link = links.get(child);
    if (!link || link.at.key !== parent.key) {
      link = { key, host, title, state, used, at: parent.ref, target: ref, note: project?.name || t("No project") };
      links.set(child, link);
    }
    result.push(link);
  }
  return result;
}

const level = (job: Line) => job.state === "needs_input" ? 0 : works(job) ? 1 : job.state === "failed" ? 2 : 3;
/** How far one is open to those under it: to all of them, to `some`, or only to those in which something goes on. */
type Unfolded = "all" | "some" | "work";
/**
 * What of those under one stands in the list, and what waits behind Show more: first what asks something, then what is at work, what has failed, and at last
 * what is done. All that goes on is there, and of what is over `some` has as many as make `SHOWN`.
 */
export function branches(jobs: readonly Job[], open: Unfolded): { shown: Job[]; rest: Job[] } {
  const all = [...jobs].sort((a, b) => level(a) - level(b) || newest(a, b));
  const at = open === "all" ? all.length : Math.max(open === "some" ? SHOWN : 0, all.filter(job => level(job) < 2).length);
  return { shown: all.slice(0, at), rest: all.slice(at) };
}
/**
 * What one is remembered by to be opened to those under it, with `all` to every one of them, and to be `shut`. While something goes on in it, it stands at
 * the top as well, and is opened in each place by itself. There it stays as it is when one of them begins to ask something, which takes it from what is at
 * work to what waits.
 */
export const treeOf = (block: string, { key }: Space, what: "some" | "all" | "shut" = "some") => [what, "under", block === "wants" ? "busy" : block, key].join(" ");
/** Those of these keys that are about one in a block. */
export const treesOf = (block: string, space: Space, open: ReadonlySet<string>) => (["some", "all", "shut"] as const).map(what => treeOf(block, space, what)).filter(key => open.has(key));
/** Whether one is open to those under it. At the top, where one looks for what goes on, it is so without a touch as long as something does in them. */
export function unfoldedAt(block: string, space: Space, open: { has(key: string): boolean }): Unfolded | null {
  const some = open.has(treeOf(block, space)), itself = (block === "wants" || block === "busy") && !open.has(treeOf(block, space, "shut")) && !!space.jobs?.some(job => level(job) < 2);
  return !some && !itself ? null : open.has(treeOf(block, space, "all")) ? "all" : some ? "some" : "work";
}
/** The keys once the arrow of one is pressed. */
export function turned(block: string, space: Space, open: ReadonlySet<string>): Set<string> {
  const known = treesOf(block, space, open), next = new Set([...open].filter(key => !known.includes(key)));
  return unfoldedAt(block, space, open) ? next.add(treeOf(block, space, "shut")) : unfoldedAt(block, space, next) ? next : next.add(treeOf(block, space));
}
