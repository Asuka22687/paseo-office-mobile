import type { PluginAgentSnapshot, PluginProjectSnapshot, PluginWorkspaceSnapshot } from "../../../host/contract";
import { all as app } from "../../../host/client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SidebarViewProps } from "../../../core/client/feature";
import { later } from "../../../kit/later";
import { pcOf } from "../../../kit/pcs";
import { eraseRpc, removeProjectRpc } from "../shared";
import { type Pc, type Project, type Space, type SpaceState, variant } from "./model";
import { routerNear } from "../../../kit/inside/router";
import { placeOf } from "../../../kit/inside/tree";
import { t } from "../../../core/shared/words";

// The one file of this list that knows Paseo. All others are given `Board`, `Hands` and `Doors` in our own words, so that a Paseo which
// changes is met here and nowhere else. What is read may be missing: a Paseo that is older or newer shows less, not nothing.

const NEEDED = ["useHosts", "useWorkspaces", "useAgents", "useProjects", "usePaseo", "useSettings"] as const;
/** Whether this Paseo has all that the list cannot be without. Where it has not, Paseo's own list stays. */
export const works = () => NEEDED.every(name => typeof (app as Record<string, unknown>)[name] === "function");

const STATES: readonly string[] = ["needs_input", "failed", "running", "waiting", "attention", "done"] satisfies SpaceState[];
/** One without a reference cannot be opened. A state that is not known here asks for nothing. */
export function spaceOf({ ref, hostId, project, projectDisplayName, name, title, branch, indicator, lastPromptAt, createdAt, pinnedAt, kind, archivingAt, parentWorkspace }: PluginWorkspaceSnapshot): Told | null {
  if (!ref?.key) return null;
  return {
    key: ref.key, ref, host: hostId ?? ref.hostId, title: title || name || t("Untitled"), named: !!title, branch: branch ?? null, state: STATES.includes(indicator) ? indicator : "done",
    used: Date.parse(lastPromptAt ?? createdAt ?? "") || 0, pinned: !!pinnedAt, worktree: kind === "worktree", leaving: !!archivingAt, asker: parentWorkspace?.key ?? null, spoken: !!lastPromptAt,
    project: project ? { key: project.key, ref: project, host: hostId ?? ref.hostId, name: projectDisplayName ?? "" } : null,
  };
}
/** `named` is false where it has only the name of its folder. */
interface Told extends Space { named: boolean }
/** A conversation in the workspace `at`. `job`: another one had it begun and hears of it. `asks`: it waits for an answer. */
interface Talk { at: string; title: string; since: string; job: boolean; asks: boolean }
export const talkOf = (one: PluginAgentSnapshot): Talk | null => one.workspace?.key ? { at: one.workspace.key, title: one.title ?? "", since: one.createdAt ?? "", job: !!one.parentAgent, asks: !!later(one).pendingPermissions?.length } : null;
const talkedOf = variant<"title" | "asker" | "state">();
/**
 * What only the conversations in a workspace tell. One that an AI had made has its name there, and was handed to the user where nobody else hears of what
 * is said in it. And of one that works for another in the same workspace Paseo tells that it runs, but not that it asks.
 */
export function withTalks(space: Told, talks: readonly Talk[]): Space {
  const title = space.asker && !space.named ? [...talks].sort((a, b) => a.since < b.since ? -1 : 1).find(({ title }) => title)?.title : undefined, own = { title: title ?? space.title, asker: talks.some(({ job }) => !job) ? null : space.asker, state: talks.some(({ asks }) => asks) ? "needs_input" as const : space.state };
  return own.title === space.title && own.asker === space.asker && own.state === space.state ? space : talkedOf(space, own);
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

/** All there is to show, of all PCs. */
export interface Board { pcs: Pc[]; spaces: Space[]; projects: Project[] }
/**
 * Paseo tells of its workspaces one at a time, and of a list only which there are. Grouped by everything that is shown of them they come
 * with it, and this draws again only when something of that has changed.
 */
export function useBoard(): Board {
  const told = app.useWorkspaces({ where: ({ background }) => !background, groupBy: one => written(spaceOf, one) }), known = useOpened<Told>(told), talks = useOpened<Talk>(app.useAgents({ where: ({ background }) => !background, groupBy: one => written(talkOf, one) }));
  const spaces = useMemo(() => {
    const at = new Map<string, Talk[]>();
    for (const talk of talks) at.get(talk.at)?.push(talk) ?? at.set(talk.at, [talk]);
    return known.map(space => withTalks(space, at.get(space.key) ?? []));
  }, [known, talks]);
  // None of them can be read: that is no empty list. Paseo then says so in our place, with the way to its own.
  if (told.length && !spaces.length) throw Error(t("Couldn't load workspaces from this Paseo"));
  return { pcs: usePcs(), spaces, projects: useOpened(app.useProjects({ groupBy: one => written(projectOf, one) })) };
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
/** The plugin of that PC, for a Paseo that has no way of its own yet. */
// SUNSET 0.22.5: Remove this, its two callers, the two RPCs in shared.ts, and server.ts.
const pluginOf = (host: string) => pcOf(host)?.rpc ?? (() => { throw Error(t("Update Paseo Office on that PC")); });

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
        const { host, ref: { id } } = space, there = app.getPaseoClient(host), agents = await talksOf(there, id), talks = agents.map(agent => later(there).agents.ref(agent));
        let left = 0;
        if (talks.some(talk => !talk.delete)) ({ left } = await pluginOf(host)(eraseRpc, { id, agents }));
        else {
          // First what the PC may refuse: until then nothing is lost.
          const { archivedAt, error } = await of(space).archive({ force: true });
          if (!archivedAt) throw Error(error || t("The PC didn't archive it"));
          // All at once: once asked, the PC goes on with it also when the phone is put away.
          left = (await Promise.allSettled(talks.map(talk => talk.delete!({ timeoutMs: 60_000 })))).filter(({ status }) => status === "rejected").length;
        }
        if (left) throw Error(t("Archived, but couldn't delete {0} {0|chat|chats}", left));
      },
      /** Takes a project out of the list of its PC, or answers what that would lose. */
      async removeProject({ host, ref: { id } }: Project, force: boolean) {
        const { projects } = later(app.getPaseoClient(host));
        if (!projects.remove) return [...new Set((await pluginOf(host)(removeProjectRpc, { id, force })).warnings.map(warningOf))];
        const answer = await projects.remove(id, { force }), lost = answer.status === "blocked" ? answer.blocked.flatMap(({ warnings }) => warnings.map(warningOf)) : [];
        if (answer.status === "blocked" && !lost.length) throw Error(t("Paseo couldn't remove the project."));
        return [...new Set(lost)];
      },
      /** What its PC says of it now: its state, and when somebody last wrote in it. */
      async ask(space: Space) {
        const now = await of(space).refresh();
        return now && { state: now.status, used: Date.parse(now.lastUserMessageAt ?? "") || 0 };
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
  /** Begins a new workspace in a project. */
  begin: ({ ref }: Project) => navigation.openProject(ref),
  /** Begins one without a project on a PC. Plugins are given no way to that page, so this does what the button of Paseo's own list does. */
  beginLoose: (host: string) => { dismiss(); routerNear(null)?.navigate(`/new?serverId=${encodeURIComponent(host)}&noProject=1`); },
  leave,
});
