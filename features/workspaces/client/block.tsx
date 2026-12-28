import { type ComponentProps, memo } from "react";
import { blockColors, blockOf } from "../../../kit/design/look";
import { type Drag, Movable, PROJECTS } from "./drag";
import { ago, cut, hostsOf, isLone, namesOf, type Pc, type Section, single } from "./model";
import { type Acts, Gap, type Look, MoreRow, ProjectRow, SectionHead, SpaceRow } from "./rows";
import { t } from "../../../core/shared/words";

/** One workspace in its place in a block. What happens to another one there, as when it is picked, does not draw this one again. */
const Place = memo(({ add, laid, lifted, paint, corner, ...row }: Omit<ComponentProps<typeof Movable>, "list" | "id" | "children"> & ComponentProps<typeof SpaceRow>) =>
  <Movable {...{ add, laid, lifted, paint, corner }} list={row.block} id={row.space.key}>{!row.first && <Gap look={row.look} />}<SpaceRow {...row} /></Movable>);

interface Props {
  look: Look; acts: Acts; section: Section; /** The present, by the minute. */ now: number;
  pcs: ReadonlyMap<string, Pc>; /** Those of several PCs are in the list, and it has to say whose is what. */ mixed: boolean;
  folded: boolean; /** Those behind Show more are there too. */ opened: boolean; /** Only what is looked for is in the list. */ filtered: boolean;
  /** One can be begun without a project. */ loose: boolean;
  /** The one on the screen and those that are picked, as far as they are in here. */ here: string | null; picked: string[] | null;
  add: Drag["add"]; laid: Drag["laid"]; /** What is held, where that is this block or in it. */ lifted: Drag["lifted"];
}
/** A block of the list. */
export const Block = memo(function Block({ look, acts, section, now, pcs, mixed, folded, opened, filtered, loose, here, picked, add, laid, lifted }: Props) {
  const { kind, key, projects, spaces } = section, { shown, rest } = cut(section, opened || filtered), hosts = hostsOf(section), top = kind === "wants" || kind === "busy", host = hosts.length === 1 && !top ? hosts[0] : null;
  const { outer, apart } = blockOf(look.compact), pulled = { add, laid, lifted, paint: blockColors(look.colors).rest, corner: outer };
  const stateOf = (host: string) => pcs.get(host)?.state ?? "lost", nameOf = (host: string) => mixed ? pcs.get(host)?.name ?? t("Unknown PC") : undefined;
  const there = projects.filter(({ host }) => stateOf(host) === "on"), chosen = picked && new Set(picked), alone = kind === "none" && loose && !picked && !!host && stateOf(host) === "on", bare = kind !== "empty" && !spaces.length, lone = isLone(section), more = !filtered && cut(section, false).rest.length > 0, plain = kind === "project" && !picked, still = top || !!picked;
  return <Movable {...pulled} list={PROJECTS} id={key} apart={apart}>
    {!lone && <SectionHead look={look} section={section} folded={folded} last={folded || bare} where={mixed && !top ? namesOf(hosts.map(host => nameOf(host)!)) : undefined} lost={!!host && stateOf(host) === "lost"}
      onFold={kind === "wants" || bare || filtered ? undefined : () => acts.fold(key)} onHold={still ? undefined : event => acts.lift(key, event)} onMenu={plain ? event => acts.project(section, event) : undefined} onNew={plain && there.length ? event => acts.begin(there, event) : alone ? () => acts.beginLoose(host) : undefined} />}
    {!folded && shown.map((space, index) => <Place key={space.key} {...pulled} look={look} acts={acts} block={key} space={space} used={ago(space.used, now)} tells={kind === "wants" || lone || kind === "busy" && space.state === "waiting"} first={lone} from={top || kind === "pinned" ? space.project?.name : undefined} host={host ? undefined : nameOf(space.host)}
      lost={stateOf(space.host) === "lost"} open={here === space.key} picked={chosen && chosen.has(space.key)} last={!more && index === shown.length - 1} />)}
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
