import type { WorkspaceIndicator } from "../../../host/contract";
import type { AgentRef, ProjectRef, WorkspaceRef } from "../../../host/client";
import { compareNames } from "../../../core/shared/folders";
import type { Placed } from "../shared";
import { t } from "../../../core/shared/words";

/** So many of a project are shown before Show more. */
export const SHOWN = 3;
/** And so many of a day. */
const DAY_SHOWN = 10;
/** A workspace nobody wrote in for so long counts as unused. */
export const IDLE_DAYS = 30;
const DAY = 86_400_000;

/** `waiting` came after the oldest Paseo that is supported: no turn runs, but something started in one does. */
export type SpaceState = WorkspaceIndicator | "waiting";
export type Doing = Exclude<SpaceState, "done">;
/** What a line of the list tells, of a workspace or of a `Job` in one. */
export interface Line {
  key: string; host: string; title: string; state: SpaceState;
  /** When something was last done in it (`Past`), or when it was made. 0 where an old PC does not say. */
  used: number;
}
/**
 * One that works for another in the workspace `at` and has none of its own: a conversation there, or with `inside` what the AI of that
 * conversation runs by itself. What is done with a workspace cannot be done with it, or it would be done to the one it is in.
 */
export interface Job extends Line { at: WorkspaceRef; agent: AgentRef; inside?: string }
/** What the list needs to know of a workspace, wherever its PC is. */
export interface Space extends Line {
  ref: WorkspaceRef;
  project: Project | null;
  branch: string | null;
  pinned: boolean;
  /** Its folder is Paseo's own and goes with it. */
  worktree: boolean;
  /** On its way out already. */
  leaving: boolean;
  /** The workspace whose AI had this one made for a job, and hears when that is done. */
  asker: string | null;
  /** The same, also once the user has a conversation of their own in it: the other one may still be called. */
  lead: string | null;
  /** The user wrote in it, too. */
  spoken: boolean;
  /** Once that is looked up (`named`): what the one is called that it works for. */
  by?: string;
  /** Likewise: what goes on in the family it belongs to, of those that asked one another, while not all of them are done. */
  kin?: SpaceState;
  /** What stands under it in the list. */
  jobs?: readonly Job[];
}
export interface Project { key: string; ref: ProjectRef; host: string; name: string }
/** `lost` is one that could not be reached for a while. */
export interface Pc { id: string; name: string; state: "on" | "trying" | "lost" }
/**
 * A block of the list. A `project` has its workspaces, and the same project on several PCs is one. Before them stand what waits for the user
 * (`wants`), what is at work (`busy`) and what is pinned, after them what has no project (`none`, one block for each PC) and the projects
 * nothing was begun in (`empty`).
 */
export interface Section { kind: "wants" | "busy" | "pinned" | "project" | "none" | "empty" | "day"; key: string; title: string; projects: Project[]; spaces: Space[];
  /** What goes on in it, also with those that stand in a block further up. */
  doing: Doing[] }

/** A project by itself, as it is taken out of the list. */
export const single = (project: Project) => ({ key: project.key, title: project.name, projects: [project] });

/**
 * When something was last done in a workspace, whoever had it done. `asked` is when the user last wrote there, and what a schedule or another AI has
 * done is not in that. At rest it is when its last conversation `ended`, and at work when it `began`: each answer to a question begins it anew for
 * Paseo, so the first is kept, or the rows would jump about. Of the workspace and of its conversations Paseo tells one after the other. While only one
 * of them has heard of it (`open`), it stays as it was.
 */
export interface Past { used: number; busy: boolean }
export const pastOf = ({ asked, began, ended, busy, open }: { asked: number; began: number; ended: number; busy: boolean; open: boolean }, before?: Past): Past =>
  ({ used: Math.max(asked, before && (busy ? before.busy : open) ? before.used : busy ? began : ended), busy });

const NONE = "none:";
export const newest = (a: Line, b: Line) => b.used - a.used || compareNames(a.title, b.title) || (a.key < b.key ? -1 : 1);

/** Those that were given a place have it. Above them is only what was used since, newest first, and the others are below. */
export function inPlace(spaces: Space[], placed?: Placed): Space[] {
  const sorted = [...spaces].sort(newest);
  if (!placed) return sorted;
  const own = new Set(placed.keys), known = new Map(sorted.map(space => [space.key, space])), others = sorted.filter(({ key }) => !own.has(key));
  return [...others.filter(({ used }) => used > placed.at), ...placed.keys.flatMap(key => known.get(key) ?? []), ...others.filter(({ used }) => used <= placed.at)];
}
/**
 * Which of a section have a place once one went `from` here `to` there in `shown`: all down to the last that is not there by its age. `shown` may be those
 * of one PC alone. The section has all, and the others keep their places.
 */
export function placedBy({ spaces }: Section, shown: string[], from: number, to: number, before: string[] = []): string[] {
  const keys = spaces.map(({ key }) => key), present = new Set(keys);
  // A PC may be missing while the others are rearranged. Each of its own stays behind the one it was behind, for when it returns.
  before.forEach((key, index) => { if (!present.has(key)) keys.splice(keys.indexOf(before[index - 1]) + 1, 0, key); });
  const all = reorder(keys, shown);
  return all.slice(0, Math.max(...[shown[from], shown[to], ...before].map(key => all.indexOf(key))) + 1);
}
/** Where in its list something lands that was pulled so far: past each one whose middle its own edge has crossed. */
export function landing(places: readonly { y: number; height: number }[], from: number, shift: number): number {
  const own = places[from], middle = ({ y, height }: { y: number; height: number }) => y + height / 2;
  return shift > 0 ? from + places.slice(from + 1).filter(place => middle(place) < own.y + own.height + shift).length : places.slice(0, from).filter(place => middle(place) <= own.y + shift).length;
}

/** What the list makes of a line. It is the same one as long as that says the same, or its row would be drawn again and again. */
export function variant<Name extends keyof One, One extends Line = Space>() {
  const known = new WeakMap<One, One>(), same = (a: unknown, b: unknown) => a === b || Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((one, i) => one === b[i]);
  return (line: One, own: Pick<One, Name>): One => {
    const last = known.get(line);
    if (last && (Object.keys(own) as Name[]).every(name => same(last[name], own[name]))) return last;
    const next = { ...line, ...own };
    known.set(line, next);
    return next;
  };
}
export const inState = variant<"state">();
const withJobs = variant<"jobs">();
/** As it is known now: what a PC said before it was lost need not be true any more, and nothing can be answered there. */
export const heard = (space: Space, lost: (host: string) => boolean) => space.state === "done" || !lost(space.host) ? space : inState(space, { state: "done" });
/** Whether it waits for the user. Of one that works for another, that other hears when it is done or has failed, and only its questions are left to the user. */
export const wants = ({ state, by, spoken }: Space) => state === "needs_input" || (state === "failed" || state === "attention") && (!by || spoken);
/** Whether it is at work, and needs nothing of the user. */
export const works = ({ state }: Line) => state === "running" || state === "waiting";
/** How many of them each PC has. */
const countOn = (are: (space: Space) => boolean) => (spaces: Space[]) => {
  const counts = new Map<string, number>();
  for (const space of spaces) if (are(space)) counts.set(space.host, (counts.get(space.host) ?? 0) + 1);
  return counts;
};
export const waitingOn = countOn(wants), workingOn = countOn(works);
/** The only one at work stands at the top itself: a head over it would have to be opened to say the same. */
export const isLone = ({ kind, spaces }: Section) => kind === "busy" && spaces.length === 1;
/** Whether it can be closed. What waits for the user and what is only a stretch of time cannot, and the projects nothing was begun in are closed by themselves. */
export const folds = (section: Section) => section.spaces.length > 0 && section.kind !== "wants" && section.kind !== "day" && !isLone(section);
/** What tells of others comes and goes by itself and stays at the top. Everything else can be put elsewhere. */
export const moves = ({ kind }: Section) => kind !== "wants" && kind !== "busy" && kind !== "day";
/** How they stand until somebody moves them: what is pinned, the projects, what has none, and the projects nothing was begun in. */
const level = (key: string) => key === "pinned" ? 0 : key === "empty" ? 3 : key.startsWith(NONE) ? 2 : 1;
/** All of these keys and all that ever got a place, as they were put. One without a place stands behind the last of its own kind. */
export function settle(keys: string[], order: string[] = []): string[] {
  const all = [...order];
  for (const key of keys) if (!all.includes(key)) all.splice(all.reduce((at, one, i) => level(one) <= level(key) ? i + 1 : at, 0), 0, key);
  return all;
}
export function arrange(sections: Section[], order: string[]): Section[] {
  const own = new Map(sections.filter(moves).map(section => [section.key, section]));
  return [...sections.filter(section => !moves(section)), ...settle([...own.keys()], order).flatMap(key => own.get(key) ?? [])];
}
/** What has no project, on a PC where nothing is without one yet. */
export const looseOf = (host: string): Section => ({ kind: "none", key: NONE + host, title: t("No project"), projects: [], spaces: [], doing: [] });
/** Where the list has to be scrolled to for a block to be seen to its end, or at least from its head on. */
export const seenFrom = (block: { y: number; height: number }, view: { y: number; height: number }) => Math.min(block.y, Math.max(view.y, block.y + block.height - view.height));

/** The PCs that stand in the lists, those among them that can be taken out, and those that were. One that is there is never gone. */
export function sortPcs(pcs: Pc[], gone: readonly string[]) {
  const isGone = ({ id, state }: Pc) => state !== "on" && gone.includes(id);
  return { there: pcs.filter(pc => !isGone(pc)), off: pcs.filter(pc => pc.state === "lost" && !isGone(pc)), gone: pcs.filter(isGone), back: pcs.filter(({ id, state }) => state === "on" && gone.includes(id)) };
}

export interface Shown {
  /** A project without workspaces is there to begin one, so its PC has to be there too. */
  online(host: string): boolean;
  /** The PC that is shown alone. What the others have still says which projects are one, or a block would have another key here than among all. */
  only?: string;
  /** Where the user put the blocks, and what is in them. */
  order?: string[]; placed?: Record<string, Placed>;
  /** False leaves what waits for the user and what is at work in its project alone. */
  gather?: boolean;
  /** What stands under the workspaces. */
  jobs?: readonly Job[];
}
/**
 * The list as it is shown. The blocks stand as they were put, and then by when they were last used. A project of the same name on another
 * PC is the same one, unless a PC has two of that name.
 */
export function sectionsOf(spaces: Space[], known: Project[], { online, only, order = [], placed = {}, gather = true, jobs = [] }: Shown): Section[] {
  const projects = new Map(known.map(project => [project.key, project]));
  for (const { project } of spaces) if (project && !projects.has(project.key)) projects.set(project.key, project);
  const same = new Map<string, number>(), nameOf = ({ name, host }: Project) => host + "\n" + name.trim().toLowerCase();
  for (const project of projects.values()) same.set(nameOf(project), (same.get(nameOf(project)) ?? 0) + 1);
  const twice = new Set([...projects.values()].filter(project => same.get(nameOf(project))! > 1).map(({ name }) => name.trim().toLowerCase()));
  const isIn = ({ host }: { host: string }) => !only || host === only;

  const sections = new Map<string, Section>(), sectionOf = new Map<string, Section>(), used = new Map<Section, number>();
  for (const project of [...projects.values()].filter(isIn).sort((a, b) => compareNames(a.name, b.name))) {
    const name = project.name.trim().toLowerCase(), key = !name || twice.has(name) ? project.key : "name:" + name;
    const section = sections.get(key) ?? { kind: "project", key, title: project.name || t("Untitled project"), projects: [], spaces: [], doing: [] };
    section.projects.push(project);
    sections.set(key, section);
    sectionOf.set(project.key, section);
  }
  const block = (kind: Section["kind"], title: string): Section => ({ kind, key: kind, title, projects: [], spaces: [], doing: [] });
  const waiting = block("wants", t("Needs attention")), busy = block("busy", t("In progress")), pinned = block("pinned", t("Pinned")), empty = block("empty", t("Empty projects"));
  const noneOf = (host: string) => {
    const none = sections.get(NONE + host) ?? looseOf(host);
    sections.set(none.key, none);
    return none;
  };
  const parts = new Map<Section, Space[]>(), under = new Map<string, Job[]>();
  if (gather) for (const job of jobs) under.get(job.at.key)?.push(job) ?? under.set(job.at.key, [job]);
  for (const space of spaces.filter(isIn)) {
    const own = space.project ? sectionOf.get(space.project.key)! : noneOf(space.host), part = parts.get(own), jobs = under.get(space.key), whole = jobs ? withJobs(space, { jobs }) : space;
    // It is told of at the top, and does not leave its place for that: there its mark says the same.
    if (gather && wants(space)) waiting.spaces.push(whole);
    if (gather && works(space)) busy.spaces.push(whole);
    if (part) part.push(whole); else parts.set(own, [whole]);
    used.set(own, Math.max(used.get(own) ?? 0, space.used));
    (space.pinned ? pinned : own).spaces.push(whole);
  }
  const begun = [...sections.values()].filter(section => used.has(section)).sort((a, b) => used.get(b)! - used.get(a)!);
  const unused = new Map([...sections.values()].filter(section => !used.has(section)).flatMap(({ projects }) => projects).filter(({ host }) => online(host)).map(project => [project.key, project]));
  empty.projects = settle([...unused.keys()], placed.empty?.keys).flatMap(key => unused.get(key) ?? []);
  return arrange([waiting, busy, pinned, ...begun, empty], order).map(section => ({ ...section, spaces: inPlace(section.spaces, placed[section.key]), doing: doingOf(parts.get(section) ?? section.spaces) }))
    .filter(({ kind, spaces, projects }) => spaces.length > 0 || kind === "empty" && projects.length > 0 || kind === "project" && projects.some(({ host }) => online(host)));
}
/** All in their order, once some of them were put into another among themselves. The others keep their places. */
export function reorder(all: string[], some: string[]): string[] {
  const moved = new Set(some), next = some[Symbol.iterator]();
  return all.map(key => moved.has(key) ? next.next().value! : key);
}
/** The PCs that a block is on. */
export const hostsOf = ({ kind, key, spaces, projects }: Section) => kind === "none" ? [key.slice(NONE.length)] : [...new Set([...spaces, ...projects].map(({ host }) => host))];
/** The names of some PCs, in the width that a name has. */
export const namesOf = (names: string[]) => names.length > 2 ? t("{0} +{1}", names[0], names.length - 1) : names.join(" · ");

/** What of a section stands in the list, and what waits behind Show more. Whatever is pinned was chosen to be seen, and what waits for the user has to be. */
export function cut({ kind, spaces }: Section, open: boolean): { shown: Space[]; rest: Space[] } {
  const at = open || kind === "pinned" || kind === "wants" || kind === "busy" ? spaces.length : kind === "day" ? DAY_SHOWN : SHOWN;
  return { shown: spaces.slice(0, at), rest: spaces.slice(at) };
}

/** Paseo's own words. Those that want something of the user come first. */
export const STATES: Record<Doing, string> = {
  needs_input: t("Needs input"), failed: t("Failed"), attention: t("Needs review"), running: t("Running"), waiting: t("Waiting"),
};
/** What goes on with those behind Show more or in a closed block, as they cannot be seen. */
export const doingOf = (spaces: readonly Line[]) => (Object.keys(STATES) as Doing[]).filter(state => spaces.some(space => space.state === state));

/** Something in it would be stopped. */
export const isBusy = (state: string) => state === "running" || state === "waiting" || state === "needs_input";
/**
 * Nothing goes on in it, and it neither waits for the user nor is held on to. Nor does the work it is a part of go on: the one that asked for it may
 * ask again or still need its folder, and one that asked is yet to be answered.
 */
export const isResting = ({ state, pinned, kin }: Space) => state === "done" && !pinned && !kin;
export const isIdle = (space: Space, now: number) => isResting(space) && space.used > 0 && now - space.used > IDLE_DAYS * DAY;

export function ago(used: number, now: number): string {
  const minutes = Math.floor((now - used) / 60_000), days = Math.floor(minutes / 1440);
  if (!used) return "";
  return minutes < 1 ? t("Just now") : minutes < 60 ? t("{0}m ago", minutes) : days < 1 ? t("{0}h ago", Math.floor(minutes / 60)) : days < 31 ? t("{0}d ago", days) : days < 365 ? t("{0}mo ago", Math.floor(days / 30.4)) : t("{0}y ago", Math.floor(days / 365));
}

/** What comes of taking a project with these out of the list. */
export const projectQuestion = (spaces: Space[]) => [spaces.length > 0 && t("{0} {0|workspace|workspaces} inside will be archived.", spaces.length), questionOf(spaces), t("Folders and files stay on your PC.")].filter(Boolean).join(" ");
/** What has to be asked before these are archived, or nothing where all of it can be taken back. `erase`: they are deleted, which never can. */
export function questionOf(spaces: Space[], erase = false): string {
  const busy = spaces.filter(({ state }) => isBusy(state)).length, folders = spaces.filter(({ worktree }) => worktree).length, needed = spaces.filter(({ state, kin, worktree }) => !isBusy(state) && kin && isBusy(kin) && (erase || worktree)).length;
  return [erase && t("All chats will be deleted permanently."), needed > 0 && (spaces.length > 1 ? t("{0} {0|works|work} with another chat that is still running.", needed) : t("Another chat it works with is still running.")), busy > 0 && (spaces.length > 1 ? erase ? t("{0} {0|is|are} still running and will stop if deleted.", busy) : t("{0} {0|is|are} still running and will stop if archived.", busy)
    : erase ? t("Still running. Deleting will stop it.") : t("Still running. Archiving will stop it.")),
    erase && folders < spaces.length && t("Project files are kept."), folders > 0 && (spaces.length > 1 ? t("{0} {0|is a worktree|are worktrees}, so {0|its|their} folders will also be deleted.", folders) : t("This is a worktree, so its folder will also be deleted."))].filter(Boolean).join(" ");
}
