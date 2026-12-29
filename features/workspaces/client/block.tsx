import { Fragment, memo } from "react";
import { blockColors, blockOf } from "../../../kit/design/look";
import { type Drag, Movable, PROJECTS } from "./drag";
import { branches, treeOf, unfoldedAt } from "./family";
import { ago, cut, hostsOf, isLone, namesOf, type Pc, type Section, single, type Space } from "./model";
import { clockIn } from "./recent";
import { type Acts, Gap, type Look, JobRow, MoreRow, ProjectRow, SectionHead, SpaceRow } from "./rows";
import { timeAhead } from "../../../core/shared/dates";
import { t } from "../../../core/shared/words";

interface Props {
  look: Look; acts: Acts; section: Section; /** The present, by the minute. */ now: number;
  pcs: ReadonlyMap<string, Pc>; /** Those of several PCs are in the list, and it has to say whose is what. */ mixed: boolean;
  folded: boolean; /** Those behind Show more are there too. */ opened: boolean; /** Which of its workspaces were opened to what works in them, or shut, by `treeOf`. */ trees: string[]; /** Only what is looked for is in the list. */ filtered: boolean;
  /** One can be begun without a project. */ loose: boolean;
  /** The one on the screen and those that are picked, as far as they are in here. */ here: string | null; picked: string[] | null;
  add: Drag["add"]; laid: Drag["laid"]; /** What is held, where that is this block or in it. */ lifted: Drag["lifted"];
}
/** A block of the list. */
export const Block = memo(function Block({ look, acts, section, now, pcs, mixed, folded, opened, trees, filtered, loose, here, picked, add, laid, lifted }: Props) {
  const { kind, key, projects, spaces } = section, { shown, rest } = cut(section, opened || filtered), hosts = hostsOf(section), top = kind === "wants" || kind === "busy" || kind === "day", host = hosts.length === 1 && !top ? hosts[0] : null;
  const { outer, apart } = blockOf(look.compact), pulled = { add, laid, lifted, paint: blockColors(look.colors).rest, corner: outer };
  const stateOf = (host: string) => pcs.get(host)?.state ?? "lost", nameOf = (host: string) => mixed ? pcs.get(host)?.name ?? t("Unknown PC") : undefined;
  const there = projects.filter(({ host }) => stateOf(host) === "on"), chosen = picked && new Set(picked), alone = kind === "none" && loose && !picked && !!host && stateOf(host) === "on", bare = kind !== "empty" && !spaces.length, lone = isLone(section), more = !filtered && cut(section, false).rest.length > 0, plain = kind === "project" && !picked, still = top || !!picked, open = new Set(trees);
  /** One in its place, with what stands under it: that is pulled along. */
  const placeOf = (space: Space, end: boolean, first: boolean) => {
    const jobs = space.jobs ?? [], unfolded = unfoldedAt(key, space, open), { shown, rest } = branches(unfolded ? jobs : [], unfolded ?? "some"), less = treeOf(key, space, "all");
    const more = rest.length > 0 || unfolded === "all" && shown.length > branches(jobs, unfoldedAt(key, space, { has: one => one !== less && open.has(one) })!).shown.length;
    return <Movable key={space.key} {...pulled} list={key} id={space.key}>
      {!first && <Gap look={look} />}
      <SpaceRow look={look} acts={acts} block={key} space={space} used={space.resumes ? t("Continues {0}", timeAhead(space.resumes, now)) : clockIn(section, space.used) ?? ago(space.used, now)} lost={stateOf(space.host) === "lost"} open={here === space.key} picked={chosen && chosen.has(space.key)} unfolded={!!unfolded} tells={kind === "wants" || lone || kind === "busy" && space.state === "waiting"} first={first} from={top || kind === "pinned" ? space.project?.name : undefined} host={host ? undefined : nameOf(space.host)} last={end && !shown.length} />
      {shown.map((job, index) => { const last = !more && index === shown.length - 1; return <Fragment key={job.key}><Gap look={look} /><JobRow look={look} acts={acts} job={job} by={space.title} used={ago(job.used, now)} end={last} last={end && last} still={!!picked} /></Fragment>; })}
      {more && <><Gap look={look} /><MoreRow look={look} rest={rest} last={end} under={space} onPress={() => acts.more(key, space)} /></>}
    </Movable>;
  };
  return <Movable {...pulled} list={PROJECTS} id={key} apart={apart}>
    {!lone && <SectionHead look={look} section={section} folded={folded} last={folded || bare} where={mixed && !top ? namesOf(hosts.map(host => nameOf(host)!)) : undefined} lost={!!host && stateOf(host) === "lost"}
      onFold={kind === "wants" || bare || filtered ? undefined : () => acts.fold(key)} onHold={still ? undefined : event => acts.lift(key, event)} onMenu={plain ? event => acts.project(section, event) : undefined} onNew={plain && there.length ? event => acts.begin(there, event) : alone ? () => acts.beginLoose(host) : undefined} />}
    {!folded && shown.map((space, index) => placeOf(space, !more && index === shown.length - 1, !index && (lone || kind === "day")))}
    {!folded && more && <><Gap look={look} /><MoreRow look={look} rest={rest} onPress={() => acts.more(key)} /></>}
    {!folded && kind === "empty" && projects.map((project, index) => <Movable key={project.key} {...pulled} list={key} id={project.key}><Gap look={look} />
      <ProjectRow look={look} project={project} where={host ? undefined : nameOf(project.host)} last={index === projects.length - 1} onPress={event => acts.begin([project], event)}
        onHold={still ? undefined : event => acts.lift(key, event, project)} onMenu={still ? undefined : event => acts.project(single(project), event)} /></Movable>)}
  </Movable>;
}, unchanged);

/** What happens elsewhere in the list does not draw a block again. Its section is a new one each time, with the same in it. */
function unchanged(a: object, b: object): boolean {
  const same = (a: unknown, b: unknown) => Object.is(a, b) || Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((one, i) => Object.is(one, b[i]));
  return Object.entries(a).every(([name, one]) => { const other = (b as Record<string, unknown>)[name]; return name === "section" ? unchanged(one, other as object) : same(one, other); });
}
