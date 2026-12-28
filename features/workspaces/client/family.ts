import { inState, newest, SHOWN, type Space, variant, wants, works } from "./model";

// An AI can have others work for it. Paseo tells which workspace had another one made, and leaves it to whoever draws the list how these stand
// together. That is all decided here: once Paseo gathers them or their states itself, what it does goes from this file, and from no other.

const underOne = variant<"state" | "under" | "by">();
/**
 * An AI can have others work for it, each in a workspace of its own. Those stand `under` the one that asked first, however deep they were asked for, but for what is
 * pinned. What is done there bears no mark, unless the user wrote in it. The one that asked waits until all are over, as Paseo has it where it was told to.
 */
export function gathered(spaces: Space[]): Space[] {
  const known = new Map(spaces.map(space => [space.key, space])), awaited = new Set<string>();
  const firstOf = (space: Space) => {
    let first = space;
    for (let deep = 0; deep < 20; deep++) {
      const next = first.asker && !first.pinned && known.get(first.asker);
      if (!next) return first;
      first = next;
    }
    // They would have asked for each other.
    return space;
  };
  return spaces.map(space => {
    const first = firstOf(space);
    if (first === space) return space;
    const own = underOne(space, { under: first.key, by: first.title, state: space.state === "attention" && !space.spoken ? "done" : space.state });
    if (works(own) || own.state === "needs_input") awaited.add(first.key);
    return own;
  }).map(space => space.state === "done" && awaited.has(space.key) ? inState(space, { state: "waiting" }) : space);
}

/** Nothing goes on in it any more, whether it is done or has failed, and nothing is left to the user. */
export const isOver = (space: Space) => !wants(space) && !works(space);
/**
 * What of those under one stands in the list, and what waits behind Show more: first what wants something of the user, then what is at work, what has failed, and at
 * last what is done. All that goes on is there, and what is over only until there are `SHOWN`.
 */
export function branches(kids: readonly Space[], open: boolean): { shown: Space[]; rest: Space[] } {
  const level = (space: Space) => wants(space) ? 0 : works(space) ? 1 : space.state === "failed" ? 2 : 3, all = [...kids].sort((a, b) => level(a) - level(b) || newest(a, b));
  const at = open ? all.length : Math.max(SHOWN, all.filter(space => !isOver(space)).length);
  return { shown: all.slice(0, at), rest: all.slice(at) };
}
/** How many of these go along with another of them that they stand under. */
export const alongIn = (spaces: readonly Space[]) => { const keys = new Set(spaces.map(({ key }) => key)); return spaces.filter(({ under }) => !!under && keys.has(under)).length; };
/** The name of what all of those under one are remembered to be shown by. */
export const allOf = (key: string) => "all of " + key;
