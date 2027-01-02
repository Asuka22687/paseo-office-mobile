import { TextInput, useToast } from "../../../host/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Text, View, type GestureResponderEvent } from "react-native";
import type { SidebarViewProps } from "../../../core/client/feature";
import { useAndroidBack } from "../../../kit/back";
import { Answers, Dialog, Question } from "../../../kit/design/dialog";
import { useEscape } from "../../../kit/escape";
import { item, PILL, under } from "../../../kit/design/menu-state";
import { nativeColors } from "../../../kit/design/native";
import { gonePcs } from "../../../kit/gone-pcs";
import { aside, type BarAction, line, Pill, type } from "../../../kit/design/look";
import { useMenu } from "../../../kit/design/menu";
import { PickBar, PickHeader } from "../../../kit/design/picking";
import { tellShown } from "../../../kit/pcs";
import { friendlyError } from "../../../kit/rpc-retry";
import { useStored } from "../../../kit/stored";
import { StatusLine, UndoLine } from "../../../kit/transfers";
import { fieldStyle, IconButton } from "../../../kit/design/ui";
import { listMemory } from "../shared";
import { Block } from "./block";
import { PROJECTS, useDrag } from "./drag";
import { HostButton } from "../../../kit/inside/host-button";
import { named, settled, treeOf, treesOf, turned, unfoldedAt } from "./family";
import { arrange, cut, folds, heard, IDLE_DAYS, isBusy, isIdle, isResting, looseOf, moves, placedBy, questionOf, reorder, sectionsOf, settle, single, sortPcs, waitingOn, workingOn, type Pc, type Section, type Space } from "./model";
import { canBeginLoose, doorsOf, hostOf, useBoard, useHands } from "./paseo";
import { OffPc, PcChoice, pcMenu } from "./pcs";
import { byTime } from "./recent";
import { PluginRows } from "../../../kit/inside/plugin-rows";
import { type Kept, useRemoval } from "./removal";
import { type Leaving, RemoveProject } from "./remove-project";
import type { Acts, Look } from "./rows";
import { t } from "../../../core/shared/words";

/** What is looked for to be cleared away: what nobody used for long, or all of one PC that is off. */
type Filter = "resting" | "idle" | `off:${string}`;
const ASLEEP: Partial<Record<Filter, string>> = { resting: t("Idle"), idle: t("Unused {0}+ days", IDLE_DAYS) };
/** What is picked. With a filter the list has nothing else. */
interface Picking { filter: Filter | null; keys: ReadonlySet<string> }
const toggle = (set: Iterable<string>, key: string) => { const next = new Set(set); if (!next.delete(key)) next.add(key); return next; };
const MINUTE = 60_000;
type Place = Pick<ReturnType<typeof under>, "pageX" | "pageY"> & Partial<ReturnType<typeof under>>;
/** Of a row that is held: its menu lies over no button. */
const held = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent): Place => ({ pageX, pageY });
/** The present by the minute. What is said of times goes on with it, also while nothing else changes. */
function useMinute() {
  const now = Math.floor(Date.now() / MINUTE) * MINUTE, [turn, next] = useState(0);
  useEffect(() => {
    // The minute may not be over then, as when the clock was set back: there has to be another one in any case.
    const timer = setTimeout(() => next(turn + 1), now + MINUTE - Date.now() + 100);
    return () => clearTimeout(timer);
  }, [now, turn]);
  return now;
}

/**
 * The workspaces of all PCs in the left sidebar. First what waits for the user, wherever it is, then a block for each project, the last used
 * first, with its newest workspaces and the older ones behind Show more. What is held can be pulled elsewhere or is picked.
 */
export function WorkspaceList(props: SidebarViewProps) {
  const { theme, layout: { compact, platform } } = props, doors = doorsOf(props), look = useMemo((): Look => ({ colors: { ...nativeColors(aside(theme, compact)), theme }, compact, touch: platform !== "web" }), [theme, compact, platform]), { colors } = look, size = type(theme, compact), now = useMinute();
  const told = useBoard(doors.here), hands = useHands(), { values: memory, change } = useStored(listMemory), out = useStored(gonePcs), toast = useToast();
  const [review, setReview] = useState<Kept | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set()), [picking, setPicking] = useState<Picking | null>(null), stop = () => setPicking(null);
  const menus = useMenu(theme, compact), showMenu = menus.open, [naming, setNaming] = useState<Space | null>(null), [asking, setAsking] = useState<{ keys: string[]; erase: boolean } | null>(null), [leaving, setLeaving] = useState<Leaving | null>(null);

  const { there, off, gone, back } = sortPcs(told.pcs, out.values?.ids ?? []), pcs = useMemo(() => new Map(there.map(pc => [pc.id, pc])), [JSON.stringify(there)]), hidden = new Set(gone.map(({ id }) => id)), seenOf = <One extends { host: string }>(list: One[]) => hidden.size ? list.filter(({ host }) => !hidden.has(host)) : list;
  const identify = (space: Space) => [pcs.get(space.host)?.name, space.project?.name, space.title].filter(Boolean).join(" · ");
  const board = { spaces: seenOf(told.spaces), projects: seenOf(told.projects) }, online = (id: string) => pcs.get(id)?.state === "on", lost = (id: string) => (pcs.get(id)?.state ?? "lost") === "lost";
  const hostButton = useRef<HostButton>(null), pluginRows = useRef<PluginRows>(null), [news, setNews] = useState<{ id: number; text: string; undo(): void; archive: boolean }[]>([]), serial = useRef(0),
    tellOf = (text: string, undo: () => void, archive = false) => {
      const id = ++serial.current;
      setNews(lines => [{ id, text, undo, archive }, ...lines.filter(line => archive || line.archive)]);
    }, forgetNews = (id: number) => setNews(lines => lines.filter(line => line.id !== id)), bring = (pcs: Pc[]) => out.change(({ ids }) => ({ ids: ids.filter(id => !pcs.some(pc => pc.id === id)) }));
  const drop = (pc: Pc) => { out.change(({ ids }) => ({ ids: [...new Set([...ids, pc.id])] })); change(memory => pc.id === memory.pc ? { ...memory, pc: null } : memory);
    tellOf(t("Hid ‘{0}’. It'll return when back online", pc.name), () => bring([pc])); };
  // One that came back is to be seen the next time it is off, too.
  useEffect(() => { if (back.length) bring(back); }, [back.map(({ id }) => id).join()]);

  const removal = useRemoval({ spaces: board.spaces, online, marks: memory?.marks ?? {}, change: edit => change(memory => ({ ...memory, marks: edit(memory.marks) as typeof memory.marks })) });
  /** The blocks as they are without the choice of a PC, for what is remembered of their order, and those that are seen. */
  let whole: Section[] = [], blocks: Section[] = [];
  const keysOf = (list: { key: string }[]) => list.map(({ key }) => key);
  const drag = useDrag((list, keys, from, to) => change(memory => {
    if (list === PROJECTS) return { ...memory, order: reorder(settle([...keysOf(whole.filter(moves)), ...keys], memory.order), keys) };
    // One that its PC tells no more of is gone for good. Of a PC that tells of none nothing is known.
    const known = new Set(board.spaces.flatMap(({ key, host }) => [key, host])), remembered = (key: string) => known.has(key) || !known.has(hostOf(key) ?? "");
    const section = whole.find(({ key }) => key === list), before = memory.placed[list]?.keys, put = (keys: string[]) => ({ ...memory, placed: { ...memory.placed, [list]: { keys, at: Date.now() } } });
    // A project that is empty on the one PC that is shown may not be so on all of them.
    if (list === "empty") return put(reorder(settle([...keysOf(section?.projects ?? []), ...keys], before), keys));
    return section ? put(placedBy(section, keys, from, to, before?.filter(remembered))) : memory;
  }));
  const several = pcs.size > 1, own = several && memory?.pc && pcs.get(memory.pc) || null;
  // The buttons of mail and Windchill over this list are those of the same PC.
  useEffect(() => { tellShown(own?.id ?? null); return () => tellShown(null); }, [own?.id]);
  // The way back leaves what is picked, and only then the sidebar. Paseo does not say when it has closed its sidebar, and nobody goes on picking there.
  const claimBack = useAndroidBack(!!picking, stop), box = drag.box.ref;
  useEscape(!compact && !!picking, stop);
  useEffect(() => {
    if (!picking || !compact) return;
    const timer = setInterval(() => box.current?.measureInWindow?.((x, _y, width) => { if (width > 0 && x + width < 8) stop(); }), 500);
    return () => clearInterval(timer);
  }, [!!picking, compact]);
  const acts = useRef({} as Acts).current;
  if (!memory) return null;

  const all = named(board.spaces.filter(({ key }) => !removal.isGone(key)).map(space => heard(space, lost))), jobs = settled(told.jobs, all), spaces = own ? all.filter(({ host }) => host === own.id) : all;
  // Of a lost PC nobody knows what rests. Its own are cleared by themselves.
  const known = spaces.filter(({ host }) => !lost(host));
  const clear = new Map<Filter, Space[]>([...[...new Set([...pcs.keys(), ...spaces.map(({ host }) => host)])].filter(lost).map((id): [Filter, Space[]] => [`off:${id}`, spaces.filter(({ host }) => host === id)]), ["resting", known.filter(isResting)], ["idle", known.filter(space => isIdle(space, now))]]);
  const filter = picking?.filter ?? null, clearOf = (filter: Filter) => clear.get(filter) ?? [];
  const shownAs = { online, order: memory.order, placed: memory.placed, jobs };
  whole = sectionsOf(all, board.projects, shownAs);
  const placed = filter ? sectionsOf(clearOf(filter), [], { ...shownAs, gather: false }) : own ? sectionsOf(all, board.projects, { ...shownAs, only: own.id }) : whole, sections = memory.recent && !filter ? byTime(placed, now, memory.busy) : placed;
  // Nobody looks for the projects that nothing was begun in, until there is nothing else.
  const isFolded = (section: Section) => { const { kind, key } = section; return !filter && (kind === "empty" ? !open.has(key) && spaces.length > 0 : folds(section) && (kind === "busy" ? !memory.busy : memory.folded.includes(key))); }, shownOf = (section: Section) => cut(section, !!filter || open.has(section.key)).shown;
  const seen = sections.flatMap(section => isFolded(section) ? [] : shownOf(section));
  // One that left what is looked for is not seen any more, as when its PC is back or somebody wrote in it, and is not to go with the rest.
  const eligible = filter ? clearOf(filter) : all, visible = new Set(keysOf(seen)), chosen = eligible.filter(({ key }) => picking?.keys.has(key) && visible.has(key));
  // It does not come back by itself either.
  if (picking && chosen.length < picking.keys.size) setPicking({ filter, keys: new Set(keysOf(chosen)) });
  // Nor is it to go with a question that is still open. What only goes on is asked about as it is by now: one at work changes all the time.
  const asked = asking ? eligible.filter(({ key, host }) => asking.keys.includes(key) && visible.has(key) && !(asking.erase && lost(host))) : [];
  if (asking && asked.length < asking.keys.length) setAsking(null);
  const pick = (filter: Filter | null, keys: Iterable<string> = []) => setPicking({ filter, keys: new Set(keys) }), pickAll = (filter: Filter) => pick(filter, clearOf(filter).map(({ key }) => key));
  const pickOne = ({ key }: Space) => setPicking(now => ({ filter: now?.filter ?? null, keys: toggle(now?.keys ?? [], key) }));
  const remove = (chosen: Space[], erase: boolean) => {
    stop(); setAsking(null);
    if (erase) return removal.erase(chosen);
    const { length } = chosen, away = chosen.filter(({ host }) => !online(host)).length;
    removal.remove(chosen, chosen.some(({ state }) => isBusy(state)));
    tellOf([t("Archived {0} {0|workspace|workspaces}", length), length === 1 && chosen[0].title,
      away > 0 && (away < length ? t("{0} will also archive once their PC connects", away) : t("Will also archive once the PC connects"))].filter(Boolean).join(". "), () => removal.undo(keysOf(chosen)), true);
  };
  // What can be taken back is not asked about.
  const askRemove = (chosen: Space[], erase = false) => questionOf(chosen, erase) ? setAsking({ keys: keysOf(chosen), erase }) : remove(chosen, erase);
  const tell = (work: Promise<unknown>) => void work.catch(error => toast.error(friendlyError(error)));
  const pin = (chosen: Space[], on: boolean) => { stop(); tell(Promise.all(chosen.map(space => hands.pin(space, on)))); };

  /** For one PC at a time. Where there are several, it is asked which. */
  const onePc = <One extends { id: string; name: string; note?: string }>(pcs: One[], at: Place, icon: string, which: string, several: string, only: (pc: One) => string, run: (pc: One) => void) => pcs.length > 1
    ? item(several, several, icon, () => showMenu(which, at, [pcs.map(pc => ({ ...item(pc.id, pc.name, icon, () => run(pc)), note: pc.note }))])) : pcs[0] && item(several, only(pcs[0]), icon, () => run(pcs[0]));
  // All that rest may be those not used for long, which are named once.
  const clearing = [...clear].flatMap(([filter, { length }]) => length && !(filter === "resting" && length === clearOf("idle").length) ? [{ id: filter, name: ASLEEP[filter] ?? pcs.get(filter.slice(4))?.name ?? t("Unknown PC"), note: t("{0} {0|item|items}", length) }] : []);
  const leave = () => doors.leave().then(() => toast.show(t("You can turn it back on under Plugins in Paseo settings")));
  const waiting = waitingOn(all), working = workingOn(all), bringing = (at: Place) => onePc(gone, at, "MonitorCheck", t("Which PC to show again?"), t("Show hidden PCs"), ({ name }) => t("Show hidden ‘{0}’", name), pc => bring([pc]));
  /** What is picked and no longer seen would be archived with the rest. It is another list, and begins at its top. */
  const anew = (edit: Parameters<typeof change>[0]) => { stop(); change(edit); drag.scroll.ref.current?.scrollTo({ y: 0, animated: false }); };
  const see = (pc: string | null) => anew(memory => ({ ...memory, pc })), arrangeBy = (recent: boolean) => anew(memory => ({ ...memory, recent }));
  const choosePc = (event: GestureResponderEvent) => {
    const at = under(event), { onAddHost, onManageHosts, onOpenHostSettings } = hostButton.current?.doors ?? {};
    showMenu("PC", at, [...pcMenu([...pcs.values()], own?.id ?? null, waiting, working, see),
      [onePc(off, at, "MonitorOff", t("Which PC to hide?"), t("Hide offline PCs one by one"), ({ name }) => t("Hide offline ‘{0}’", name), drop), bringing(at)],
      // What Paseo's own button led to, as it brings this now.
      [onAddHost && item("add", t("Add PC"), "Plus", onAddHost),
        own && onOpenHostSettings ? item("settings", t("‘{0}’ settings", own.name), "Settings", () => onOpenHostSettings(own.id)) : onManageHosts && item("settings", t("PC settings"), "Settings", onManageHosts)]]);
  };
  const listMenu = (event: GestureResponderEvent) => { const at = under(event); showMenu(t("Workspaces"), at, [
    [item("pick", t("Select multiple"), "ListChecks", () => pick(null)),
      onePc(clearing.filter(({ id }) => !ASLEEP[id]), at, "Unplug", t("Which PC to clean up?"), t("Clean up offline PCs"), ({ name, note }) => t("Clean up offline ‘{0}’ ({1})", name, note), ({ id }) => pickAll(id)),
      ...clearing.filter(({ id }) => ASLEEP[id]).map(({ id, name, note }) => item(id, t("Clean up {0} ({1})", name, note), "Clock", () => pickAll(id))),
      // With one PC left there is no list of them to have this.
      !several && bringing(at),
      !!removal.waiting.length && item("undo", t("Undo {0} pending {0|archive|archives}", removal.waiting.length), "Undo2", () => removal.undo(removal.waiting))],
    [item("recent", t("Newest first"), "Clock", () => arrangeBy(true), memory.recent), item("projects", t("Group by project"), "Folder", () => arrangeBy(false), !memory.recent),
      ...memory.recent ? [] : [sections.some(section => folds(section) && !isFolded(section)) ? item("fold", t("Collapse all"), "ChevronsDownUp", () => change(memory => ({ ...memory, folded: whole.map(({ key }) => key), busy: false })))
      : item("unfold", t("Expand all"), "ChevronsUpDown", () => change(memory => ({ ...memory, folded: [], busy: true }))),
      !!(memory.order.length || Object.keys(memory.placed).length) && item("sort", t("Reset manual order"), "ArrowDownUp", () => change(memory => ({ ...memory, order: [], placed: {} })))]],
    [item("leave", t("Use default Paseo list"), "PanelLeft", () => tell(leave()))],
  ]); };
  const projectMenu = (project: Leaving, event: GestureResponderEvent) => showMenu(project.title, held(event), [[{ ...item("remove", t("Remove from list"), "FolderMinus", () => setLeaving(project)), danger: true }]]);
  /** What is remembered of its place goes with it, unless it is still there on another PC. */
  const forget = ({ key, projects: { length } }: Leaving) => { if ((whole.find(section => section.key === key)?.projects.length ?? 0) <= length)
    change(({ placed: { [key]: _, ...placed }, ...memory }) => ({ ...memory, placed, folded: memory.folded.filter(one => one !== key), order: memory.order.filter(one => one !== key) })); };
  /** What can be done with those that are picked. Nothing but archiving can be asked of a PC that is away. */
  const actions = (): BarAction[] => {
    const there = chosen.length > 0 && chosen.every(({ host }) => online(host)), pinned = chosen.every(({ pinned }) => pinned), [one] = chosen;
    return [...there ? [{ icon: pinned ? "PinOff" : "Pin", label: pinned ? t("Unpin") : t("Pin"), onPress: () => pin(chosen, !pinned) }] : [], ...there && chosen.length === 1 ? [{ icon: "Pencil", label: t("Name"), name: t("Rename"), onPress: () => { stop(); setNaming(one); } }] : [],
      { icon: "Archive", label: t("Archive {0}", chosen.length), onPress: () => askRemove(chosen) }, ...there ? [{ icon: "Trash2", label: t("Delete"), tone: "danger" as const, onPress: () => askRemove(chosen, true) }] : []];
  };

  Object.assign(acts, {
    open: space => { told.refresh(space.key); doors.open(space); }, openJob: doors.openJob, pick: pickOne,
    menu: (space, event) => showMenu(space.title, under(event), [
      online(space.host) ? [
        item("pin", space.pinned ? t("Unpin") : t("Pin"), space.pinned ? "PinOff" : "Pin", () => pin([space], !space.pinned)),
        item("name", t("Rename"), "Pencil", () => setNaming(space))] : [],
      [item("pick", t("Select multiple"), "ListChecks", () => pick(null, [space.key])), item("archive", t("Archive##2"), "Archive", () => askRemove([space])),
        online(space.host) && { ...item("erase", t("Delete"), "Trash2", () => askRemove([space], true)), danger: true }],
    ]),
    hold(block, space) {
      const section = sections.find(({ key }) => key === block)!;
      if (filter || !moves(section)) pickOne(space);
      else drag.lift(block, keysOf(shownOf(section)), space.key, () => pickOne(space));
    },
    fold: block => block === "empty" ? setOpen(open => toggle(open, block)) : block === "busy" ? foldBusy() : change(memory => ({ ...memory, folded: [...toggle(memory.folded, block)] })),
    unfold(block, space) {
      if (!unfoldedAt(block, space, open)) told.refresh(space.key);
      setOpen(open => turned(block, space, open));
    },
    // Closed from its end, a long one would leave the list somewhere among what comes after it.
    more: (block, under) => { const key = under ? treeOf(block, under, "all") : block; if (open.has(key)) drag.reveal(PROJECTS, block); setOpen(open => toggle(open, key)); },
    beginLoose: doors.beginLoose,
    lift(block, event, project) {
      const section = blocks.find(({ key }) => key === block)!, own = project ? single(project) : section.kind === "project" && section, still = own ? () => projectMenu(own, event) : undefined;
      if (project) drag.lift(block, keysOf(section.projects), project.key, still); else drag.lift(PROJECTS, keysOf(blocks.filter(moves)), block, still);
    },
    project: projectMenu,
    // A project that is on several PCs has to be told where.
    begin: (projects, event) => projects.length === 1 ? doors.begin(projects[0]) :
      showMenu(t("Which PC to start on?"), under(event), [projects.map(project => item(project.key, pcs.get(project.host)?.name ?? project.host, "Monitor", () => doors.begin(project)))]),
  } satisfies Acts);

  /** Whoever opens it wants to see all of it. */
  const foldBusy = () => { if (!memory.busy) drag.reveal(PROJECTS, "busy"); change(memory => ({ ...memory, busy: !memory.busy })); };
  const elsewhere = (counts: ReadonlyMap<string, number>) => own ? [...counts].reduce((sum, [host, count]) => host === own.id ? sum : sum + count, 0) : 0;
  const [kept] = removal.kept;
  const allLabel = visible.size < (filter ? eligible : spaces).length ? t("Visible ({0})", visible.size) : undefined, everything = visible.size ? () => pick(filter, visible) : undefined, edge = compact ? 10 : 8;
  const choice = (inButton: boolean) => <PcChoice look={look} own={own} off={off.length} inButton={inButton} elsewhere={{ waiting: elsewhere(waiting), working: elsewhere(working) }} onPress={choosePc} />;
  const dots = <IconButton theme={theme} compact={compact} icon="Ellipsis" label={t("Workspace options")} onPress={listMenu} />;
  return <HostButton ref={hostButton} face={compact && several ? <View id={PILL} style={{ ...line, marginHorizontal: -6, paddingHorizontal: 6 }}><View style={{ marginHorizontal: -6 }}>{dots}</View>{choice(true)}</View> : undefined}>{(found, place) => {
    const loose = canBeginLoose(place);
    // Of one PC alone there is always the way to begin something without a project. With all of them that would be a line for each.
    const only = own ?? (pcs.size === 1 ? [...pcs.values()][0] : null);
    blocks = loose && !memory.recent && only && online(only.id) && !picking && !sections.some(({ kind }) => kind === "none") ? arrange([...sections, looseOf(only.id)], memory.order) : sections;
    const first = picking && clearing.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingBottom: 10 }}>
      {clearing.map(({ id, name }) => <Pill key={id} theme={theme} compact={compact} label={`${ASLEEP[id] ? name : t("‘{0}’ offline", name)} ${clearOf(id).length}`} on={filter === id} onPress={() => filter === id ? pick(null) : pickAll(id)} />)}
    </View> : !(compact && (picking || found)) && <View style={{ ...line, paddingBottom: compact ? 2 : 4 }}>
      {several ? choice(false) : <Text accessibilityRole="header" style={{ flex: 1, paddingLeft: compact ? 14 : 10, fontSize: size.small, color: colors.foregroundMuted }}>{t("Workspaces")}</Text>}
      {dots}
    </View>;
    return <>
      {picking && compact && <PickHeader theme={theme} count={chosen.length} from={t("Workspaces")} clear={stop} all={everything} allLabel={allLabel} />}
      {/* Beside a pointer there is room for it to stay while the list goes by. */}
      {!compact && <View style={{ paddingHorizontal: edge, paddingTop: 4 }}>{first}</View>}
      <View {...drag.box} onTouchStart={claimBack} onLayout={() => pluginRows.current?.look()} collapsable={false} style={{ flex: 1, minHeight: 0 }}><ScrollView {...drag.scroll} scrollEnabled={!drag.lifted} style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: edge, paddingBottom: 16 }}>
        {compact && <PluginRows ref={pluginRows} place={place} edge={edge} />}
        {compact && first}
        {own && lost(own.id) && !picking && <OffPc look={look} onDrop={() => drop(own)} />}
        {blocks.map(section => <Block key={section.key} look={look} acts={acts} section={section} now={now} pcs={pcs} mixed={several && !own} folded={isFolded(section)} opened={open.has(section.key)} filtered={!!filter} loose={loose}
          trees={section.spaces.flatMap(space => space.jobs ? treesOf(section.key, space, open) : [])}
          here={section.spaces.some(({ key }) => key === doors.here) ? doors.here : null} picked={picking && section.spaces.flatMap(({ key }) => picking.keys.has(key) ? [key] : [])}
          add={drag.add} laid={drag.laid} lifted={drag.lifted && (drag.lifted.list === section.key || drag.lifted.id === section.key) ? drag.lifted : null} />)}
        {!sections.length && <Text style={{ padding: 24, textAlign: "center", fontSize: size.text, color: colors.foregroundMuted }}>
          {(own ? [own] : [...pcs.values()]).some(({ state }) => state === "trying") ? t("Connecting to PC") : own ? t("No workspaces on {0}", own.name) : t("No workspaces")}
        </Text>}
      </ScrollView></View>
      {news.length > 0 && <ScrollView style={{ flexGrow: 0, maxHeight: "30%" }}>{news.map(({ id, text, undo }) => <UndoLine key={id} theme={theme} compact={compact} text={text} undo={() => { forgetNews(id); undo(); }} gone={() => forgetNews(id)} />)}</ScrollView>}
      {!news.length && kept && <StatusLine theme={theme} compact={compact} state="failed" text={t("Kept {0}. {1}", t("‘{0}’", kept.space.title), kept.why)} dismiss={removal.dismiss}>
          {kept.force && <IconButton theme={theme} compact={compact} showLabel tone="danger" icon="Archive" label={t("Archive anyway")} onPress={() => setReview(kept)} />}
        </StatusLine>}
      {picking && <PickBar theme={theme} compact={compact} count={chosen.length} clear={stop} all={everything} allLabel={allLabel} actions={actions()} />}
      {menus.view}
      {naming && <Rename look={look} space={naming} close={() => setNaming(null)} save={title => { setNaming(null); tell(hands.rename(naming, title)); }} />}
      {leaving && <RemoveProject look={look} leaving={leaving} spaces={all} online={online} nameOf={host => several ? pcs.get(host)?.name ?? t("Unknown PC") : undefined} hands={hands} close={() => setLeaving(null)} removed={() => forget(leaving)} />}
      {review && removal.kept.includes(review) && <Question theme={theme} compact={compact} title={t("Archive workspace?")} text={[identify(review.space), review.why].join("\n")} close={() => setReview(null)}
        answers={[{ label: t("Cancel"), onPress: () => setReview(null) }, { label: t("Archive anyway"), tone: "danger", onPress: () => { removal.force(review); setReview(null); } }]} />}
      {asking && <Question theme={theme} compact={compact} title={asked.length > 1 ? asking.erase ? t("Delete {0} permanently?", asked.length) : t("Archive {0}?", asked.length) : asking.erase ? t("Delete permanently?") : t("Archive workspace?")} text={[questionOf(asked, asking.erase), ...asked.map(identify)].join("\n")} close={() => setAsking(null)}
        answers={[{ label: t("Cancel"), onPress: () => setAsking(null) }, { label: asking.erase ? t("Delete") : t("Archive##2"), tone: "danger", onPress: () => remove(asked, asking.erase) }]} />}
    </>;
  }}</HostButton>;
}


/** An empty name gives the workspace the one Paseo made for it. */
function Rename({ look: { colors, compact }, space, close, save }: { look: Look; space: Space; close(): void; save(title: string | null): void }) {
  // Left as it is, a name that Paseo made is not to become one that was given.
  const [title, setTitle] = useState(space.title), done = () => title === space.title ? close() : save(title.trim() || null);
  return <Dialog theme={colors.theme} compact={compact} typing title={t("Rename")} close={close}>
    <TextInput accessibilityLabel={t("Workspace name")} value={title} onChangeText={setTitle} onSubmitEditing={done} autoFocus selectTextOnFocus returnKeyType="done" style={fieldStyle(colors.theme)} />
    <Answers theme={colors.theme} compact={compact} answers={[{ label: t("Cancel"), onPress: close }, { label: t("Save"), tone: "accent", onPress: done }]} />
  </Dialog>;
}
