import type { PluginAgentSnapshot, PluginProjectSnapshot, PluginWorkspaceSnapshot } from "../../../host/contract";
import { type AgentRef, all as app, SUBAGENT, type Subagent, type WorkspaceRef } from "../../../host/client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SidebarViewProps } from "../../../core/client/feature";
import { pcOf } from "../../../kit/pcs";
import { isBusy, type Job, type Past, pastOf, type Pc, type Project, type Space, type SpaceState, variant } from "./model";
import { routerNear } from "../../../kit/inside/router";
import { placeOf } from "../../../kit/inside/tree";
import { limitIn } from "../../../core/shared/limit";
import { t } from "../../../core/shared/words";

// The one file of this list that knows Paseo. All others are given `Board`, `Hands` and `Doors` in our own words, so that a Paseo which
// changes is met here and nowhere else. What is read may be missing: a newer Paseo shows less, not nothing.

const STATES: readonly string[] = ["needs_input", "failed", "running", "waiting", "attention", "done"] satisfies SpaceState[];
/** One without a reference cannot be opened. A state that is not known here asks for nothing. */
export function spaceOf({ ref, hostId, project, projectDisplayName, name, title, branch, indicator, lastPromptAt, createdAt, statusEnteredAt, pinnedAt, kind, archivingAt, parentWorkspace }: PluginWorkspaceSnapshot): Told | null {
  if (!ref?.key) return null;
  const state = STATES.includes(indicator) ? indicator : "done";
  return {
    key: ref.key, ref, host: hostId ?? ref.hostId, title: title || name || t("Untitled"), named: !!title, branch: branch ?? null, state, began: isBusy(state) && Date.parse(statusEnteredAt ?? "") || 0,
    used: Date.parse(lastPromptAt ?? createdAt ?? "") || 0, pinned: !!pinnedAt, worktree: kind === "worktree", leaving: !!archivingAt, asker: parentWorkspace?.key ?? null, lead: parentWorkspace?.key ?? null, spoken: !!lastPromptAt,
    project: project ? { key: project.key, ref: project, host: hostId ?? ref.hostId, name: projectDisplayName ?? "" } : null,
  };
}
/** `named` is false where it has only the name of its folder. `used` is when the user last wrote there, and `began` when it went to work, while it is. */
interface Told extends Space { named: boolean; began: number }
/** A conversation in the workspace `at`. `by` is the one that had it begun, and hears of it. While it is at work it has not `ended`: Paseo tells of each word then. */
interface Talk { ref: AgentRef; at: WorkspaceRef; title: string; since: string; ended: string; unread: boolean; by: string | null; state: SpaceState; resumes?: number; unsent?: number }
export function talkOf(one: PluginAgentSnapshot): Talk | null {
  if (!one.workspace?.key || !one.ref?.key) return null;
  const { ref, workspace: at, title, createdAt, lastActivityAt, requiresAttention, parentAgent, status, pendingPermissions, backgroundWork } = one;
  const limit = status === "error" ? limitIn(one.metadata) : undefined, resumes = limit?.at && limit.at > Date.now() ? limit.at : undefined;
  const state = pendingPermissions.length ? "needs_input" : resumes ? "waiting" : status === "error" ? "failed" : status === "running" || status === "initializing" ? "running" : backgroundWork?.count ? "waiting" : "done";
  return { ref, at, title: title ?? "", since: createdAt ?? "", ended: isBusy(state) ? "" : lastActivityAt ?? "", unread: !!requiresAttention, by: parentAgent?.key ?? null, state, ...resumes && { resumes, unsent: limit!.said } };
}
/** What a PC last said of the end of a conversation, and what it is. */
interface End { told: string; ended: string; unread: boolean }
/**
 * A PC that has put a conversation away says that it ended when somebody read it. Nothing was done there then, and it keeps the time it had. `ends` is
 * what was known of them, and is kept up to date.
 */
export function unlooked(talk: Talk, ends: Map<string, End>): Talk {
  const { ref: { key }, ended: told, unread } = talk, before = ends.get(key), ended = before && told && (told === before.told || before.unread && !unread) ? before.ended : told;
  ends.set(key, { told, ended, unread });
  return ended === told ? talk : { ...talk, ended };
}
const talkedOf = variant<"title" | "asker" | "state" | "used" | "resumes" | "unsent">();
/**
 * What only the conversations in a workspace tell. One that an AI had made has its name there, and was handed to the user where nobody else hears of what
 * is said in it. And of one that works for another in the same workspace Paseo tells that it runs, but not that it asks. `pasts` is what was known of
 * their times, and is kept up to date.
 */
export function withTalks(space: Told, talks: readonly Talk[], pasts = new Map<string, Past>()): Space {
  // Paseo counts one that the limit has stopped as failed. It goes on by itself, unless there is something else to see.
  const stopped = isBusy(space.state) ? undefined : talks.filter(({ resumes }) => resumes).sort((a, b) => a.resumes! - b.resumes!)[0], alone = stopped && !talks.some(({ unread, resumes }) => unread && !resumes) ? stopped : undefined;
  const title = space.asker && !space.named ? [...talks].sort((a, b) => a.since < b.since ? -1 : 1).find(({ title }) => title)?.title : undefined, own = { title: title ?? space.title, asker: talks.some(({ by }) => !by) ? null : space.asker, state: talks.some(({ state }) => state === "needs_input") ? "needs_input" as const : alone ? "waiting" as const : space.state };
  const past = pastOf({ asked: space.used, began: space.began, ended: Math.max(0, ...talks.map(({ ended }) => Date.parse(ended) || 0)), busy: isBusy(space.state), open: talks.some(({ ended }) => !ended) }, pasts.get(space.key)), { used } = past;
  pasts.set(space.key, past);
  return own.title === space.title && own.asker === space.asker && own.state === space.state && used === space.used && !alone ? space : talkedOf(space, { ...own, used, resumes: alone?.resumes, unsent: alone?.unsent });
}
/** What an AI runs inside of the conversations, by their PC and id. */
type Inside = ReadonlyMap<string, readonly Subagent[]>;
export const insideKey = (host: string, id: string) => host + " " + id;
const NAMELESS = t("Subagent");
/** What works for a conversation in the workspace of that: others that it had begun there, and what its AI runs by itself. */
export function jobsOf(talks: readonly Talk[], inside: Inside): Job[] {
  const known = new Map(talks.map(talk => [talk.ref.key, talk]));
  return talks.flatMap(({ ref, at, title, since, ended, by, state }): Job[] => {
    const subs = inside.get(insideKey(ref.hostId, ref.id)) ?? [];
    const titles = new Map(subs.map(sub => [sub.id, sub.description || sub.title || NAMELESS]));
    return [
      ...by && known.get(by)?.at.key === at.key ? [{ key: ref.key, host: ref.hostId, title: title || NAMELESS, state, used: Date.parse(ended || since) || 0, at, agent: ref }] : [],
      ...subs.map(({ id, parentSubagentId, status, createdAt, updatedAt }): Job => ({ key: ref.key + "/" + id, host: ref.hostId, title: titles.get(id)!, parent: parentSubagentId ? titles.get(parentSubagentId) : undefined,
        state: status === "running" ? "running" : status === "failed" ? "failed" : "done", used: Date.parse(status === "running" ? createdAt : updatedAt ?? createdAt) || 0, at, agent: ref, inside: id, ...status === "canceled" && { canceled: true } })),
    ];
  });
}
export const projectOf = ({ ref, hostId, displayName }: PluginProjectSnapshot): Project | null => ref?.key ? { key: ref.key, ref, host: hostId ?? ref.hostId, name: displayName ?? "" } : null;

/** The PC in the key of one that may not be there now. */
export function hostOf(key: string): string | undefined { try { return JSON.parse(key)[0]; } catch { return undefined; } }

const notes = new WeakMap<object, string>();
/** As the name of a group. Paseo asks for all of them each time one has changed. One that cannot be read is left out, and the others are still there. */
function written<Told extends object>(read: (one: Told) => unknown, one: Told): string {
  let note = notes.get(one);
  if (note === undefined) {
    try { note = JSON.stringify(read(one)); } catch { note = "null"; }
    notes.set(one, note);
  }
  return note;
}
/** What is written there. One that says the same as before is the same object, so that only what has changed is drawn again. */
function useOpened<One>(groups: readonly { key: string }[]): One[] {
  const known = useRef(new Map<string, One | null>());
  return useMemo(() => {
    const now = known.current = new Map(groups.map(({ key }) => [key, known.current.has(key) ? known.current.get(key)! : JSON.parse(key) as One | null]));
    return [...now.values()].filter(one => one !== null);
  }, [groups]);
}

/** How long Paseo may try to reach a PC before it counts as lost. */
const TRYING_MS = 10_000;
/** The PCs. One that was off when the app started is "connecting" for ever, and one that went away is so with every new try. */
function usePcs(): Pc[] {
  const hosts = app.useHosts(), since = useRef(new Map<string, number>()), due = useRef(Infinity), [, look] = useState(0), now = Date.now();
  // The timer comes late: the phone slept, and nothing was tried meanwhile. Those that were not lost by then get their time again.
  const slept = now > due.current + 1000;
  for (const { serverId, status } of hosts) {
    const at = since.current.get(serverId);
    if (status === "online") since.current.delete(serverId);
    else if (status === "offline" || status === "error") since.current.set(serverId, 0);
    else if (at === undefined || slept && at + TRYING_MS >= due.current) since.current.set(serverId, now);
  }
  const next = Math.min(...[...since.current.values()].map(at => at + TRYING_MS - now).filter(left => left > 0));
  due.current = now + next;
  useEffect(() => {
    if (next === Infinity) return;
    const timer = setTimeout(() => look(count => count + 1), next);
    return () => clearTimeout(timer);
  }, [next]);
  return hosts.map(({ serverId: id, label, status }) => ({ id, name: label || id, state: status === "online" ? "on" : now - (since.current.get(id) ?? now) >= TRYING_MS ? "lost" : "trying" }));
}

/** So many conversations of a PC are asked for what their AI runs inside of them: those at work, then the last begun. And how often, while one is at work. */
const ASKED = 30, ASK_MS = 4000;
/**
 * What the AIs run by themselves. Paseo tells of it only when it is asked, which wakes no conversation. It could be listened to as well, but then
 * all that any of them writes would come here once more, over the phone's connection too.
 */
function useInside(talks: readonly Talk[], pcs: readonly Pc[], here: string | null) {
  const [known, setKnown] = useState<Inside>(new Map()), asked = useRef(new Map<string, string>()), online = pcs.filter(({ state }) => state === "on").map(({ id }) => id).join("\n");
  const pending = useRef(new Map<string, object>());
  const ask = async ({ ref: { key, hostId, id }, state }: Talk, poll = false) => {
    if (poll && pending.current.has(key)) return;
    const token = {};
    pending.current.set(key, token);
    asked.current.set(key, state);
    try {
      const { subagents } = await app.getPaseoClient(hostId).agents.ref(id).providerSubagents.list(), at = insideKey(hostId, id), next = subagents.filter(({ archivedAt }) => !archivedAt);
      if (pending.current.get(key) !== token) return;
      setKnown(known => JSON.stringify(next) === JSON.stringify(known.get(at) ?? []) ? known : new Map(known).set(at, next));
    } catch {
      if (pending.current.get(key) === token) asked.current.delete(key);
    } finally {
      if (pending.current.get(key) === token) pending.current.delete(key);
    }
  };
  const wanted = useMemo(() => online.split("\n").flatMap(host => talks
    .filter(({ ref }) => ref.hostId === host)
    .sort((a, b) => Number(b.state !== "done") - Number(a.state !== "done") || b.since.localeCompare(a.since))
    .filter((talk, index) => index < ASKED || talk.at.key === here || isBusy(talk.state))), [talks, online, here]);
  const refresh = (workspace: string) => {
    const hosts = new Set(online.split("\n"));
    for (const talk of talks) if (talk.at.key === workspace && hosts.has(talk.ref.hostId)) void ask(talk, true);
  };
  // A PC that comes back is asked again: nobody knows what was done there meanwhile.
  useEffect(() => () => { asked.current.clear(); pending.current.clear(); }, [online]);
  useEffect(() => {
    for (const talk of wanted) if (asked.current.get(talk.ref.key) !== talk.state) void ask(talk);
  }, [wanted]);
  const busy = wanted.filter(({ ref, state }) => state !== "done" && state !== "failed" || known.get(insideKey(ref.hostId, ref.id))?.some(({ status }) => status === "running"));
  useEffect(() => {
    if (!busy.length) return;
    const timer = setInterval(() => busy.forEach(talk => void ask(talk, true)), ASK_MS);
    return () => clearInterval(timer);
  }, [busy.map(({ ref }) => ref.key).join()]);
  return { known, refresh };
}

/** All there is to show, of all PCs. */
interface Board { refresh(workspace: string): void; pcs: Pc[]; spaces: Space[]; projects: Project[]; /** What works in the workspaces and has none of its own. */ jobs: Job[] }
/**
 * Paseo tells of its workspaces one at a time, and of a list only which there are. Grouped by everything that is shown of them they come
 * with it, and this draws again only when something of that has changed.
 */
export function useBoard(here: string | null): Board {
  const told = app.useWorkspaces({ where: ({ background }) => !background, groupBy: one => written(spaceOf, one) }), known = useOpened<Told>(told), said = useOpened<Talk>(app.useAgents({ where: ({ background }) => !background, groupBy: one => written(talkOf, one) }));
  const ends = useRef(new Map<string, End>()), talks = useMemo(() => said.map(talk => unlooked(talk, ends.current)), [said]);
  const pasts = useRef(new Map<string, Past>()), spaces = useMemo(() => {
    const at = new Map<string, Talk[]>();
    for (const talk of talks) at.get(talk.at.key)?.push(talk) ?? at.set(talk.at.key, [talk]);
    return known.map(space => withTalks(space, at.get(space.key) ?? [], pasts.current));
  }, [known, talks]);
  // None of them can be read: that is no empty list. Paseo then says so in our place, with the way to its own.
  if (told.length && !spaces.length) throw Error(t("Couldn't load workspaces from this Paseo"));
  const pcs = usePcs(), { known: inside, refresh } = useInside(talks, pcs, here), jobs = useOpened<Job>(useMemo(() => jobsOf(talks, inside).map(job => ({ key: JSON.stringify(job) })), [talks, inside]));
  return { pcs, spaces, jobs, refresh, projects: useOpened(app.useProjects({ groupBy: one => written(projectOf, one) })) };
}

export interface Warning { code?: string; message: string; params?: Record<string, unknown> }
/** Why a PC did not archive a workspace, in a few words. */
export function warningOf({ code, message, params }: Warning): string {
  const told = (name: string) => typeof params?.[name] === "number" ? params[name] : undefined, agents = told("count"), files = told("files"), entries = told("entries");
  return code === "agents.running" ? agents === undefined ? t("Running agents will stop") : t("{0} running {0|agent|agents} will stop", agents) :
    code === "worktree.uncommitted_changes" ? files === undefined ? t("Uncommitted files will be deleted") : t("{0} uncommitted {0|file|files} will be deleted", files) :
    code === "directory.not_empty" ? entries === undefined ? t("Items in the folder will be deleted") : t("{0} {0|item|items} in the folder will be deleted", entries) : message;
}
/** What came of archiving one. `force`: the PC would do it after all, and would lose what `why` says. `stops`: nothing but what runs there. */
export type Archived = { done: true } | { done: false; why: string; force: boolean; stops: boolean };

/** The conversations of a workspace, also those in the archive. */
async function talksOf(paseo: ReturnType<typeof app.getPaseoClient>, workspaceId: string) {
  const ids: string[] = [];
  for (let cursor: string | undefined, more = true; more;) {
    const { entries, pageInfo } = await paseo.agents.list({ filter: { includeArchived: true, workspaceId }, page: { limit: 200, ...cursor && { cursor } } });
    // Looked at once more, as they are deleted for good: what belongs to another workspace is not to be touched.
    ids.push(...entries.flatMap(({ agent }) => agent.workspaceId === workspaceId ? [agent.id] : []));
    cursor = pageInfo.nextCursor ?? undefined;
    more = !!cursor;
  }
  return ids;
}

/**
 * What can be done with a workspace. The app asks its PC, and not the plugin there: that may be missing or older, and it is told of no workspace
 * without a project.
 */
export function useHands() {
  const paseo = app.usePaseo();
  return useMemo(() => {
    const of = ({ ref }: Space) => paseo.workspaces.ref(ref);
    return {
      pin: (space: Space, on: boolean) => of(space).setPinned(on),
      /** Without a name it gets the one Paseo made for it. */
      rename: (space: Space, title: string | null) => of(space).setTitle(title),
      async archive(space: Space, force = false): Promise<Archived> {
        const { archivedAt, error, warnings = [] } = await of(space).archive({ force });
        return archivedAt ? { done: true } : { done: false, why: error || [...new Set(warnings.map(warningOf))].join(", ") || t("The PC didn't archive it"), force: warnings.length > 0,
          stops: warnings.length > 0 && warnings.every(({ code }) => code === "agents.running") };
      },
      /** Deletes it with its conversations. */
      async erase(space: Space) {
        const there = app.getPaseoClient(space.host), talks = await talksOf(there, space.ref.id);
        // First what the PC may refuse: until then nothing is lost.
        const { archivedAt, error } = await of(space).archive({ force: true });
        if (!archivedAt) throw Error(error || t("The PC didn't archive it"));
        // All at once: once asked, the PC goes on with it also when the phone is put away.
        const left = (await Promise.allSettled(talks.map(talk => there.agents.ref(talk).delete({ timeoutMs: 60_000 })))).filter(({ status }) => status === "rejected").length;
        if (left) throw Error(t("Archived, but couldn't delete {0} {0|chat|chats}", left));
      },
      /** Takes a project out of the list of its PC, or answers what that would lose. */
      async removeProject({ host, ref: { id } }: Project, force: boolean) {
        const answer = await app.getPaseoClient(host).projects.remove(id, { force }), lost = answer.status === "blocked" ? answer.blocked.flatMap(({ warnings }) => warnings.map(warningOf)) : [];
        if (answer.status === "blocked" && !lost.length) throw Error(t("Paseo couldn't remove the project."));
        return [...new Set(lost)];
      },
      /** What its PC says of it now: its state, when somebody last wrote in it, and how many schedules are to wake it. */
      async ask(space: Space) {
        const now = await of(space).refresh();
        return now && { state: now.status, used: Date.parse(now.lastUserMessageAt ?? "") || 0, waking: now.heartbeatCount ?? 0 };
      },
    };
  }, [paseo]);
}
export type Hands = ReturnType<typeof useHands>;

/** Whether the way to the page is found that begins a workspace without a project. */
export const canBeginLoose = (place: object | undefined) => !!place && !!routerNear(placeOf(place));
/** Where the list leads. */
export const doorsOf = ({ active, navigation, dismiss, leave }: SidebarViewProps) => ({
  /** The workspace on the screen. */
  here: active?.workspace?.key ?? null,
  open: ({ ref }: Space) => navigation.openWorkspace(ref),
  /** One that works in a workspace, in a tab there. What an AI runs by itself has a tab that only the plugin of that PC can open. */
  openJob({ at, agent, inside, host, target }: Job) {
    if (target) return navigation.openWorkspace(target);
    if (!inside) return navigation.openAgent(agent);
    navigation.openWorkspace(at);
    pcOf(host)?.workspaceLayout?.(at.id).open({ panelId: SUBAGENT, params: { parentAgentId: agent.id, subagentId: inside } });
  },
  /** Begins a new workspace in a project. */
  begin: ({ ref }: Project) => navigation.openProject(ref),
  /** Begins one without a project on a PC. Plugins are given no way to that page, so this does what the button of Paseo's own list does. */
  beginLoose: (host: string) => { dismiss(); routerNear(null)?.navigate(`/new?serverId=${encodeURIComponent(host)}&noProject=1`); },
  leave,
});
