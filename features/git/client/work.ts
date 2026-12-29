import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";
import { useRpc } from "../../../host/client";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { useStable } from "../../../kit/use-stable";
import { type GitAction, gitActionRpc, gitCancelRpc, gitJobRpc, type GitResult, type GitStatus, gitStatusRpc } from "../shared";
import { t } from "../../../core/shared/words";

export const stateSchema = z.object({
  root: z.string().nullable(), tab: z.enum(["changes", "history", "github"]), all: z.boolean(), draft: z.string(),
  /** The panel `revision` whose `params.path` was applied, so a remount does not apply it again. */
  revision: z.number().optional(),
});
export type State = z.infer<typeof stateSchema>;

/** `root` is the repository it is about. Another may be open by the time an answer comes. */
export type Notice = { text: string; root: string; error?: boolean; job?: string; undo?: string; /** What was put aside is only left over now. */ aside?: string; failed?: GitAction; /** The message of the commit it is about. */ draft?: string; /** The one a commit gave back, which goes with it again. */ taken?: string };

/** Shows how a staged file will look before the PC answers. */
const restaged = (status: GitStatus, { type, paths }: Extract<GitAction, { type: "stage" | "unstage" }>): GitStatus => {
  const names = new Set(paths);
  return { ...status, tag: "", changes: status.changes.map(change => !names.has(change.path) ? change
    : type === "stage" ? { ...change, index: change.work === "." ? change.index : change.index === "A" || change.work === "?" ? "A" : change.work, work: "." }
      : { ...change, index: ".", work: change.index === "A" ? "?" : change.work === "." ? change.index : change.work }) };
};

/**
 * Of each tab, what goes on while Paseo has taken its screen away to show another: the work on the PC, what came of it, and
 * the messages begun in repositories the user has left. One of those may be opened again by a folder inside it.
 */
interface Desk {
  state: State; notice: Notice | null; busy: boolean; draw(): void; drafts: Record<string, string>; queue: Promise<unknown>; waiting: number; working: number; missed: boolean;
  /** The last answers of the PC, without the boxes it was not yet told about. */
  told: Record<string, GitStatus | null>;
}
const desks = new Map<string, Desk>();
/** The desk of a tab, which is drawn again whenever something comes of the work on it. */
export function useDesk(id: string, state: State): Desk {
  const [, draw] = useState(0), desk = desks.get(id) ?? { state, notice: null, busy: false, draw() {}, drafts: {}, queue: Promise.resolve(), waiting: 0, working: 0, missed: false, told: {} };
  desks.set(id, desk);
  desk.state = state;
  useEffect(() => {
    const own = desk.draw = () => draw(count => count + 1);
    own();
    return () => { if (desk.draw === own) desk.draw = () => {}; };
  }, [desk]);
  return desk;
}

/** What the PC says of the repository at `path`, and what is done in it. Out of sight nothing is asked, but what was begun goes on. */
export function useWork(host: string, desk: Desk, path: string | null | undefined, active: boolean) {
  const client = useQueryClient(), { told, busy } = desk;
  const setNotice = (next: Notice | null) => { desk.notice = next; desk.draw(); };
  const readStatus = useRpc(gitStatusRpc), keyOf = (path?: string | null) => ["git-status", host, path], statusKey = keyOf(path);
  const askStatus = async (path: string): Promise<GitStatus | null> => {
    const old = client.getQueryData<GitStatus | null>(keyOf(path)) ?? null, now = await withRetry(() => readStatus({ path, have: old?.tag, names: old?.names }));
    return told[path] = now && ("same" in now ? old : { ...now, branches: now.branches ?? old!.branches });
  };
  const query = useQuery({
    // Out of sight it rests, and is asked again as soon as it is back.
    queryKey: statusKey, queryFn: () => askStatus(path!), enabled: ({ state }) => !!path && (active || state.data === undefined), retry: false,
    // An agent may be changing files all the while.
    refetchInterval: busy ? false : 15_000, staleTime: 3_000, gcTime: 300_000,
  });
  const status = query.data ?? null;

  const start = useRpc(gitActionRpc), poll = useRpc(gitJobRpc), cancel = useRpc(gitCancelRpc);
  const refresh = async (files = true) => {
    await Promise.all([client.invalidateQueries({ queryKey: ["git-status", host] }),
      client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === "git-diff" && queryKey[1] === host && queryKey[3] === "work" })]);
    if (files) void client.invalidateQueries({ queryKey: ["folders", host] });
  };
  const perform = async (action: GitAction, root: string, carry?: boolean): Promise<GitResult | null> => {
    const quiet = action.type === "stage" || action.type === "unstage", before = desk.notice;
    if (!quiet) setNotice({ text: "", root });
    try {
      // Without the answer the way back would be lost, and what is done once more may take more away.
      const request = `${Date.now()}-${Math.random()}`;
      let job = await withRetry(() => start({ root, action, ...(carry ? { carry } : {}), request }), { attempts: 6, timeoutMs: 15_000, longestMs: 5000 });
      while (!job.result) {
        const { id, progress } = job;
        if (!quiet) setNotice({ text: progress || t("Working…"), root, job: ["clone", "push", "pull", "sync", "fetch", "commit"].includes(action.type) ? id : undefined });
        // It answers as soon as that is over, and else after a second. The PC goes on without the phone, also through a change from Wi-Fi to mobile data.
        job = await withRetry(() => poll({ id }), { attempts: 300, timeoutMs: 15_000, longestMs: 5000 });
      }
      const { result } = job;
      if (!quiet) setNotice(result.message ? { text: result.message, root, undo: result.undo, aside: result.aside, ...(result.failed ? { error: true, failed: action } : {}), ...(action.type === "commit" ? { draft: action.message } : {}), taken: result.draft } : null);
      return result;
    } catch (error) {
      // What was in the way may be gone at the next try, and nothing else leads back.
      setNotice({ text: friendlyError(error), root, error: true, failed: action, ...(action.type === "undo" ? { undo: action.token, draft: before?.draft } : {}) });
      return null;
    }
  };
  /** One after another: the repository itself allows no two at once. */
  const act = useStable((action: GitAction, root: string = status?.root ?? path!, carry?: boolean) => {
    const tick = action.type === "stage" || action.type === "unstage" ? action : null, shown = path!;
    if (tick) {
      // An answer on its way would turn the box back for a moment.
      void client.cancelQueries({ queryKey: statusKey });
      client.setQueryData<GitStatus | null>(statusKey, old => old && restaged(old, tick));
    } else {
      desk.working++;
      desk.busy = true;
      desk.draw();
    }
    desk.waiting++;
    const turn = desk.queue.then(async () => {
      // A box before it was not ticked on the PC: this would commit other files than the user saw.
      if (action.type === "commit" && desk.missed) return null;
      const result = await perform(action, root, carry), known = told[shown];
      if (tick && result) told[shown] = known && restaged(known, tick);
      else if (tick) {
        desk.missed = true;
        client.setQueryData(keyOf(shown), known);
      }
      return result;
    }).finally(async () => {
      // Until the list is read again its buttons are those of before: a second press would take out one more of what was put aside.
      if (!--desk.waiting) {
        desk.missed = false;
        await Promise.race([refresh(!tick).catch(() => {}), new Promise(done => setTimeout(done, 3000))]);
      }
      if (!tick && !--desk.working) {
        desk.busy = false;
        desk.draw();
      }
    });
    desk.queue = turn;
    return turn;
  });
  /** How the repository at `root` stands now, null where it does not say. */
  const latest = (root: string) => client.fetchQuery({ queryKey: keyOf(root), queryFn: () => askStatus(root), staleTime: 0 }).catch(() => null);
  return { query, status, refresh, act, cancel, latest, setNotice };
}
