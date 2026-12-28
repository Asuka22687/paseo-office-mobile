import { type Job, type Line, newest, SHOWN, type Space, variant, works } from "./model";

// An AI can have others work for it. Paseo tells which had another one made, and leaves it to whoever draws the list how these stand
// together. That is all decided here: once Paseo gathers them itself, what it does goes from this file, and from no other.

const byName = variant<"state" | "by">(), resting = variant<"state", Job>();
/**
 * One that an AI had made for a job, with a workspace of its own, stands by itself as any other and says who asked for it. That it is done is told to
 * the one that asked, and it bears no mark for that, unless the user wrote in it or has it pinned.
 */
export function named(spaces: Space[]): Space[] {
  const known = new Map(spaces.map(space => [space.key, space]));
  return spaces.map(space => {
    const by = space.asker && !space.pinned && known.get(space.asker);
    return by ? byName(space, { by: by.title, state: space.state === "attention" && !space.spoken ? "done" : space.state }) : space;
  });
}
/** Paseo counts what works in a workspace in with it. Where that rests, or its PC is lost, nothing is known to go on in here either. */
export function settled(jobs: readonly Job[], spaces: readonly Space[]): Job[] {
  const rest = new Set(spaces.filter(({ state }) => state === "done" || state === "attention").map(({ key }) => key));
  return jobs.map(job => works(job) && rest.has(job.at.key) ? resting(job, { state: "done" }) : job);
}

/**
 * What of those under one stands in the list, and what waits behind Show more: first what asks something, then what is at work, what has failed, and at last
 * what is done. All that goes on is there, and what is over only until there are `SHOWN`.
 */
export function branches(jobs: readonly Job[], open: boolean): { shown: Job[]; rest: Job[] } {
  const level = (job: Line) => job.state === "needs_input" ? 0 : works(job) ? 1 : job.state === "failed" ? 2 : 3, all = [...jobs].sort((a, b) => level(a) - level(b) || newest(a, b));
  const at = open ? all.length : Math.max(SHOWN, all.filter(job => level(job) < 2).length);
  return { shown: all.slice(0, at), rest: all.slice(at) };
}
/**
 * What one is remembered by to be opened to those under it, and with `all` to every one of them. While something goes on in it, it stands at the top as
 * well, and is opened in each place by itself. There it stays open as one of them begins to ask something, which takes it from what is at work to what waits.
 */
export const treeOf = (block: string, { key }: Space, all = false) => [all ? "all" : "some", "under", block === "wants" ? "busy" : block, key].join(" ");
