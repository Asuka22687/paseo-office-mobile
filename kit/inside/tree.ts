import type { Context } from "react";

// Everything in this folder does what Paseo has no way to ask for: it looks into React's tree around a part of ours, and finds Paseo's own parts
// there by what they are given. Nobody else does, so a new Paseo can break nothing outside of it. Where something is not
// found it stays as Paseo made it.

/** One set for the plugins of all PCs, each of which the app starts by itself. */
const lost: Set<string> = (globalThis as { paseoOfficeLost?: Set<string> }).paseoOfficeLost ??= new Set();
/** Notes whether a part of Paseo was found. Asked for once it should be there. */
export function looked(name: string, found: boolean) { if (found) lost.delete(name); else lost.add(name); }
/** What this Paseo has no more, or has in another way. The settings tell of it, as nothing else would. */
export const unfound = () => [...lost];

/** What is used of a part in React's tree. */
export interface Fiber {
  return: Fiber | null; child: Fiber | null; sibling: Fiber | null;
  /** React keeps two of each, and draws them in turn. */
  alternate: Fiber | null;
  tag: number; type: unknown; memoizedProps: Record<string, unknown> | null; memoizedState?: unknown; stateNode: { node?: unknown } | null;
}

/** Where a component stands in the tree. */
export const placeOf = (component: object) => (component as { _reactInternals?: Fiber })._reactInternals;

type Provided = Record<string, unknown>;
/** The nearest parent that provides something of this kind. */
export function provider(from: Fiber | null | undefined, wanted: (value: Provided) => boolean): Fiber | undefined {
  for (let fiber = from; fiber; fiber = fiber.return) {
    const value = fiber.memoizedProps?.value;
    if (value && typeof value === "object" && wanted(value as Provided)) return fiber;
  }
  return undefined;
}
/** The context that such a parent provides: since React 19 a context is its own provider. */
export const contextOf = <T>(fiber: Fiber | undefined) => fiber?.type as Context<T> | undefined;

export type Wanted = (fiber: Fiber) => boolean;

/** The sidebar may be put together after our list, and anew when its width changes. */
export const LOOKS_MS = [250, 1000, 3000];
/** How much of the tree is looked through: more than Paseo's sidebar has around the list, and far less than the app. */
const ENOUGH = 3000;

/** Goes up from here, and looks at each step through all that stands beside it. */
export function findPart(from: Fiber | null | undefined, wanted: Wanted): Fiber | undefined {
  let left = ENOUGH;
  function within(first: Fiber | null, but?: Fiber): Fiber | undefined {
    for (let fiber = first; fiber && left-- > 0; fiber = fiber.sibling) {
      if (but && (fiber === but || fiber === but.alternate)) continue;
      const found = wanted(fiber) ? fiber : within(fiber.child, but);
      if (found) return found;
    }
  }
  for (let below = from; below?.return && left > 0; below = below.return) {
    // Either of the two that React keeps of a parent may be the one with the children of now.
    const found = within(below.return.child, below) ?? within(below.return.alternate?.child ?? null, below);
    if (found) return found;
  }
}
/** The first one inside of it. */
export function partOf(fiber: Fiber, wanted: Wanted): Fiber | undefined {
  for (let next = fiber.child; next; next = next.sibling) {
    const found = wanted(next) ? next : partOf(next, wanted);
    if (found) return found;
  }
}
