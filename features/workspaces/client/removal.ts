import { useEffect, useRef, useState } from "react";
import { friendlyError, isTransportError } from "../../../kit/rpc-retry";
import { UNDO_MS } from "../../../kit/design/tokens";
import type { Mark, Marks } from "../shared";
import { isBusy, type Space } from "./model";
import { useHands } from "./paseo";
import { t } from "../../../core/shared/words";

/** After how long it counts what has happened there since. */
const LATE_MS = 60_000;
/** Before one that got lost on the way is asked for again. */
const AGAIN_MS = 5000;

/** What did not go, and why. `force`: it would after all, at that price. */
export interface Kept { space: Space; why: string; force: boolean }

/**
 * Archives workspaces: the conversations stay on the PC and can be brought back there. Only the folder of a worktree is deleted.
 *
 * What is archived leaves the list at once and is only marked. The PC is told when Undo has gone, or when it is back: a mark outlives
 * the app. A PC that sees something to lose keeps the workspace, which then returns to the list with the reason. What is deleted for good is
 * gone at once, with its conversations.
 */
export function useRemoval({ spaces, online, marks, change }: {
  spaces: Space[]; online(host: string): boolean; marks: Marks; change(edit: (marks: Marks) => Marks): void;
}) {
  const hands = useHands(), latest = useRef({ online, marks });
  latest.current = { online, marks };
  /** Done by their PC, or under way there without a mark, until the list has heard of it. */
  const [gone, setGone] = useState<readonly string[]>([]), [kept, setKept] = useState<Kept[]>([]);
  const [, look] = useState(0);
  const working = useRef(new Set<string>()), lines = useRef(new Map<string, Promise<void>>()), lost = useRef(new Map<string, number>());

  const unmark = (keys: string[]) => change(marks => Object.fromEntries(Object.entries(marks).filter(([key]) => !keys.includes(key))));
  const back = (space: Space, why: string, force = false) => {
    setGone(gone => gone.filter(key => key !== space.key));
    setKept(kept => [...kept.filter(one => one.space.key !== space.key), { space, why, force }]);
    unmark([space.key]);
  };

  /** Has the PC archive one. `told` is what the user heard would be lost, and agreed to: anything else since is told first. */
  async function perform(space: Space, { at, stop }: Mark, told?: string) {
    const sure = told !== undefined;
    // Taken back, while others of its PC went first or until that had answered.
    const over = () => !sure && latest.current.marks[space.key]?.at !== at;
    if (over()) return;
    try {
      // The one that had it made may go on in its folder, which goes with it. Its conversations would come back when they are called.
      const asker = space.worktree ? spaces.find(({ key }) => key === space.lead) : undefined;
      const [now, caller] = sure ? [] : await Promise.all([space, ...asker ? [asker] : []].map(one => hands.ask(one)));
      if (over()) return;
      const late = Date.now() - at > LATE_MS;
      if (late && now && (now.used > at || !stop && isBusy(now.state))) return back(space, t("Used again after archiving"));
      // They end with it, and Paseo does not say so.
      if (now?.waking) return back(space, t("{0} {0|schedule|schedules} will be lost", now.waking), true);
      if (caller?.waking) return back(space, t("A chat that uses this folder is waiting for its schedule"), true);
      if (late && caller && isBusy(caller.state) && !latest.current.marks[asker!.key]?.stop) return back(space, t("A chat that uses this folder is still running"), true);
      let answer = await hands.archive(space);
      // An older PC knows no reasons, and no `force` either.
      if (!answer.done && answer.force && (answer.why === told || stop && answer.stops)) answer = await hands.archive(space, true);
      if (!answer.done) return back(space, answer.why, answer.force);
      setGone(gone => [...gone.filter(key => key !== space.key), space.key]);
      unmark([space.key]);
    } catch (error) {
      if (over()) return;
      // Not heard is not refused: the mark stays for the next try.
      if (!sure && (isTransportError(error) || !latest.current.online(space.host))) return void lost.current.set(space.key, Date.now() + AGAIN_MS);
      back(space, friendlyError(error));
    }
  }
  /** One after another for each PC, as each may have a folder to delete. */
  const queue = (space: Space, work: () => Promise<unknown>) => {
    working.current.add(space.key);
    const before = lines.current.get(space.host) ?? Promise.resolve();
    lines.current.set(space.host, before.then(work).then(() => {}, error => back(space, friendlyError(error))).finally(() => { working.current.delete(space.key); look(count => count + 1); }));
  };
  const send = (space: Space, mark: Mark, told?: string) => queue(space, () => perform(space, mark, told));

  // After every drawing: a PC that came back or a mark that is due is no change of its own.
  useEffect(() => {
    const now = Date.now();
    let next = Infinity;
    // Its PC tells of others and no more of this one: it was done, and the answer got lost, or somebody did it there. With its mark it would
    // be archived once more as soon as it is brought back.
    const over = Object.keys(marks).filter(key => { const { host } = marks[key]; return host && online(host) && !working.current.has(key) && spaces.some(space => space.host === host) && !spaces.some(space => space.key === key); });
    if (over.length) unmark(over);
    spaces.forEach(space => {
      const mark = marks[space.key];
      if (!mark || working.current.has(space.key) || gone.includes(space.key) || !online(space.host)) return;
      const wait = Math.max(mark.at + UNDO_MS, lost.current.get(space.key) ?? 0) - now;
      if (wait > 0) next = Math.min(next, wait); else send(space, mark);
    });
    if (next === Infinity) return;
    const timer = setTimeout(() => look(count => count + 1), next);
    return () => clearTimeout(timer);
  });
  // One that was brought back in Paseo is in the list again and has to be seen.
  useEffect(() => {
    if (gone.some(key => !working.current.has(key) && !spaces.some(space => space.key === key))) setGone(gone.filter(key => spaces.some(space => space.key === key)));
  }, [spaces, gone]);

  const waiting = spaces.filter(({ key, host }) => marks[key] && !online(host)).map(({ key }) => key);
  return {
    isGone: (key: string) => key in marks || gone.includes(key),
    kept,
    /** Archived on this device, while their PC is not connected. */
    waiting,
    /** `stop`: the user knows of those in which something runs. In another it may have begun since, or on a PC that was lost. */
    remove(chosen: Space[], stop: boolean) {
      const at = Date.now();
      change(marks => ({ ...marks, ...Object.fromEntries(chosen.map(({ key, host, state }) => [key, stop && isBusy(state) ? { at, host, stop } : { at, host }])) }));
      setKept(rest => rest.filter(item => !chosen.some(space => space.key === item.space.key)));
    },
    undo: unmark,
    /** Deletes them for good and at once: the user was asked. */
    erase(chosen: Space[]) {
      setKept(rest => rest.filter(item => !chosen.some(space => space.key === item.space.key)));
      setGone(gone => [...gone, ...chosen.map(({ key }) => key)]);
      chosen.forEach(space => queue(space, () => hands.erase(space)));
    },
    /** Archives what was kept after all. */
    force(one = kept[0]) {
      if (!one?.force || !kept.includes(one)) return;
      setKept(rest => rest.filter(item => item !== one));
      setGone(gone => [...gone, one.space.key]);
      send(one.space, { at: Date.now() }, one.why);
    },
    dismiss: () => setKept(rest => rest.slice(1)),
  };
}
