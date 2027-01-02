import { Icon, ProjectIcon } from "../../../host/ui";
import { memo, useState } from "react";
import { Text, View, type GestureResponderEvent } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { contextMenuProps } from "../../../kit/design/menu-state";
import type { NativeColors } from "../../../kit/design/native";
import { BlockRow, blockColors, blockOf, corner, Count, hoveredOf, ink, line, MARKS, mix, reachOf, TOUCH, type, words } from "../../../kit/design/look";
import { tip } from "../../../kit/web";
import { Mark } from "./mark";
import type { Leaving } from "./remove-project";
import { type Doing, doingOf, type Job, type Line, STATES, type Project, type Section, type Space, type SpaceState } from "./model";
import { t } from "../../../core/shared/words";

export interface Look { colors: NativeColors; compact: boolean; /** Without a pointer nothing can be shown only under it. */ touch: boolean }
/** What pressing something does. It is one object for as long as the list is there, so that a row is drawn again only for what it shows itself. */
export interface Acts {
  open(space: Space): void; openJob(job: Job): void; pick(space: Space): void; menu(space: Space, event: GestureResponderEvent): void;
  /** Held in this block of the list. */ hold(block: string, space: Space): void;
  /** Shows what stands under one there, or closes it. */ unfold(block: string, space: Space): void;
  fold(block: string): void; /** Held, a block can be pulled, or in it a project nothing was begun in. Let go where it was, a project brings its menu. */ lift(block: string, event: GestureResponderEvent, project?: Project): void; /** All of a block, or in it of what stands under one. */ more(block: string, under?: Space): void;
  /** What can be done with a project. */ project(project: Leaving, event: GestureResponderEvent): void;
  begin(projects: Project[], event: GestureResponderEvent): void; /** Without a project, on this PC. */ beginLoose(host: string): void;
}
const center = { alignItems: "center", justifyContent: "center" } as const;
/** The width of what stands before every name, so that all names begin at one line. */
const lead = (compact: boolean) => compact ? 24 : 18;
/** How much further in what stands under another begins. */
const step = (compact: boolean) => compact ? 26 : 20;
/** The line from there to one that stands under it, over the gap between two rows. With the last one it ends. */
function Twig({ look: { colors, compact }, end }: { look: Look; end: boolean }) {
  const paint = { position: "absolute", backgroundColor: mix(blockColors(colors).rest, colors.foreground, 0.28) } as const;
  return <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: (compact ? 14 : 10) + lead(compact) / 2 }}>
    <View style={{ ...paint, left: 0, top: -blockOf(compact).gap, bottom: end ? "50%" : 0, width: 1.5 }} />
    <View style={{ ...paint, left: 0, top: "50%", width: compact ? 12 : 9, height: 1.5 }} />
  </View>;
}
const twigged = (compact: boolean) => ({ paddingLeft: (compact ? 14 : 10) + step(compact) });
/** The color of its mark, for words. */
const hueOf = (state: SpaceState, colors: NativeColors) => state === "done" ? colors.foregroundMuted : words(MARKS[colors.dark ? "dark" : "light"][state === "waiting" ? "running" : state], colors);

/** The right button of a mouse. It opens a menu where the pointer is, and not under the row. */
const menuProps = (open: (event: GestureResponderEvent) => void) => contextMenuProps(event => { event.preventDefault(); open({ nativeEvent: event.nativeEvent } as GestureResponderEvent); });

/** A button at the end of a row, beside what the row itself does. */
function Extra({ look: { compact }, icon, size = compact ? 20 : 15, label, name, open, color, onPress, onFocus, onBlur, seen = true }: {
  look: Look; icon: string; size?: number; label: string; name: string; /** What it shows is there. */ open?: boolean; color: string; onPress(event: GestureResponderEvent): void; onFocus?(): void; onBlur?(): void; seen?: boolean;
}) {
  return <Pressable {...tip(label)} accessibilityRole="button" accessibilityLabel={name} aria-expanded={open} onPress={onPress} onFocus={onFocus} onBlur={onBlur} hitSlop={reachOf(compact)}
    style={state => ({ ...center, width: compact ? TOUCH : 26, height: compact ? TOUCH : 26, borderRadius: corner.pill, opacity: !seen ? 0 : state.pressed ? 0.6 : 1, backgroundColor: hoveredOf(state) ? color + "22" : "transparent" })}>
    <Icon name={icon} size={size} color={color} />
  </Pressable>;
}

/** The marks of what is out of sight, one of each. */
const Doings = ({ doing, colors, compact }: { doing: Doing[]; colors: NativeColors; compact: boolean }) => doing.length > 0 && <View style={{ ...line, gap: compact ? 6 : 4 }}>
  {doing.map(state => <Mark key={state} state={state} colors={colors} />)}
</View>;

const HEADS = { wants: "BellDot", busy: "Activity", pinned: "Pin", none: "MessageSquare", empty: "FolderPlus", project: "Folder" };
/** Over the cards of a day: only the word, as it is no thing that could be opened or pulled elsewhere. */
const DayHead = ({ look: { colors, compact }, title }: { look: Look; title: string }) => <Text accessibilityRole="header" numberOfLines={1}
  style={{ fontSize: type(colors.theme, compact).small, fontWeight: "600", color: colors.foregroundMuted, paddingHorizontal: compact ? 14 : 10, paddingTop: compact ? 6 : 4, paddingBottom: compact ? 6 : 4 }}>{title}</Text>;
/** The head of a block: pressing it folds it, and held it can be pulled elsewhere. `where` names its PC. */
export function SectionHead({ look, section, folded, last, where, lost, onFold, onHold, onMenu, onNew }: {
  look: Look; section: Section; folded: boolean; last: boolean; where?: string; lost?: boolean; onFold?(): void; onHold?(event: GestureResponderEvent): void; onMenu?(event: GestureResponderEvent): void; onNew?(event: GestureResponderEvent): void;
}) {
  if (section.kind === "day") return <DayHead look={look} title={section.title} />;
  const { colors, compact } = look, size = type(colors.theme, compact), { kind, title, projects: [project], projects, spaces, doing } = section, count = kind === "empty" ? projects.length : spaces.length;
  return <View {...onMenu && menuProps(onMenu)} style={{ justifyContent: "center" }}>
    <BlockRow card {...{ colors, compact, last }} first accessibilityLabel={[title, lost ? t("{0} offline##2", where) : where, (folded || kind === "busy" || kind === "wants") && t("{0} {0|item|items}", count), ...folded && kind !== "busy" ? doing.map(state => STATES[state]) : []].filter(Boolean).join(", ")} accessibilityRole={onFold ? "button" : "header"} aria-expanded={onFold && !folded} disabled={!onFold && !onHold} onPress={onFold} onLongPress={onHold}>
      <View style={{ width: lead(compact), ...center }}>
        {/* Open, each of its rows has a wheel of its own. */}
        {kind === "busy" && folded ? <Mark state={doing[0]} colors={colors} /> : kind === "project" && project ? <ProjectIcon project={project.ref} displayName={title} size={compact ? 22 : 18} />
          : <Icon name={HEADS[kind]} size={compact ? 18 : 15} color={kind === "wants" ? hueOf("needs_input", colors) : kind === "busy" ? hueOf("running", colors) : colors.foregroundMuted} />}
      </View>
      <View style={{ ...line, flex: 1, minWidth: 0, gap: 6, paddingRight: onNew ? compact ? 38 : 24 : 0 }}>
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: size.text, fontWeight: "600", color: colors.foreground }}>{title}</Text>
        {kind === "wants" && <Count theme={colors.theme} count={count} />}
        {kind === "busy" && <Text style={{ fontSize: size.text, color: colors.foregroundMuted }}>{count}</Text>}
        {!!where && <View style={{ ...line, gap: 3, flexShrink: 2, minWidth: 30 }}>
          <Icon name={lost ? "Unplug" : "Monitor"} size={12} color={colors.foregroundMuted} />
          <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: size.small, color: colors.foregroundMuted }}>{where}</Text>
        </View>}
        <View style={{ flex: 1 }} />
        {folded && kind !== "busy" && <Doings doing={doing} colors={colors} compact={compact} />}
        {onFold && <Icon name={folded ? "ChevronDown" : "ChevronUp"} size={compact ? 16 : 14} color={colors.foregroundMuted} />}
      </View>
    </BlockRow>
    {onNew && <View style={{ position: "absolute", right: compact ? 4 : 5 }}><Extra look={look} icon="Plus" label={t("New workspace")} name={kind === "none" ? t("{0}New workspace without project", where ? t("{0}: ", where) : "") : t("New workspace in {0}", title)} color={colors.foreground} onPress={onNew} /></View>}
  </View>;
}

/** One workspace. `picked` is null while none are picked. What happens to another one does not draw it again. */
export const SpaceRow = memo(function SpaceRow({ look, acts, block, space, used, tells, from, host, lost, open, picked, first, last, unfolded }: {
  look: Look; acts: Acts; block: string; space: Space; /** How long ago. */ used: string; /** What goes on in it is said in words, too. */ tells: boolean; /** The name of its project, away from it. */ from?: string;
  /** The name of its PC, where the head of its block does not say it. */
  host?: string; lost: boolean; open: boolean; picked: boolean | null; /** Without a head over it. */ first: boolean; last: boolean;
  /** What stands under it is there to be seen. */ unfolded?: boolean;
}) {
  const { colors, compact, touch } = look, size = type(colors.theme, compact), [over, setOver] = useState(false), [held, setHeld] = useState(false);
  const { jobs, by } = space, says = space.resumes ? space.unsent ? t("Usage limit, {0} {0|message|messages} waiting", space.unsent) : t("Usage limit") : space.state === "done" ? "" : STATES[space.state], where = [by && host, by, by ? "" : from, !by && host, space.worktree && space.branch].filter(Boolean).join(" · ");
  // A phone has the same in the bar of what is picked, and all its width for the name.
  const menu = picked === null && !compact, bare = menu && (over || held || touch), turning = space.state === "running" || space.state === "waiting", wants = !!says && !turning;
  return <View {...menuProps(event => { if (picked === null) acts.menu(space, event); })} style={{ justifyContent: "center", opacity: space.leaving ? 0.45 : 1 }}>
    <BlockRow card {...{ colors, compact, first, last }} on={picked ?? open} onHoverIn={() => setOver(true)} onHoverOut={() => setOver(false)} accessibilityRole={picked === null ? "button" : "checkbox"} accessibilityLabel={[space.title, says, lost && t("PC offline"), by && t("Subagent of {0}", by), where !== by && where, jobs && t("{0} {0|subagent|subagents}", jobs.length), used].filter(Boolean).join(", ")}
      aria-selected={picked === null ? open : undefined} aria-checked={picked ?? undefined} onPress={() => picked === null ? acts.open(space) : acts.pick(space)} onLongPress={() => picked === null ? acts.hold(block, space) : acts.pick(space)}>
      <View style={{ width: lead(compact), ...center }}>
        {picked === null ? <Mark state={space.state} colors={colors} /> : <Icon name={picked ? "CircleCheck" : "Circle"} size={compact ? 22 : 16} color={picked ? ink(colors) : colors.foregroundMuted} />}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: compact ? 2 : 1 }}>
        <Text numberOfLines={1} style={{ fontSize: size.text, fontWeight: open || wants ? "600" : "400", color: open && picked === null ? ink(colors) : colors.foreground, opacity: lost ? 0.55 : 1 }}>{space.title}</Text>
        {(!!where || tells && !!says) && <View style={line}>
          {tells && !!says && <Text style={{ fontSize: size.small, fontWeight: "600", color: hueOf(space.state, colors) }}>{says}{!!where && " · "}</Text>}
          {!!by && <View style={{ marginRight: 3 }}><Icon name="CornerDownRight" size={size.small} color={colors.foregroundMuted} /></View>}
          <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: size.small, color: colors.foregroundMuted }}>{where}</Text>
        </View>}
      </View>
      <Text style={{ marginRight: jobs ? compact ? 30 : 22 : 0, fontSize: size.small, color: space.resumes ? hueOf(space.state, colors) : colors.foregroundMuted, opacity: bare ? 0 : 1 }}>{used}</Text>
    </BlockRow>
    {jobs && <View style={{ position: "absolute", right: compact ? 4 : 5 }}>
      <Extra look={look} icon={unfolded ? "ChevronUp" : "ChevronDown"} size={compact ? 16 : 14} label={unfolded ? t("Collapse") : t("Expand")} name={unfolded ? t("Collapse subagents of {0}", space.title) : t("Expand subagents of {0}", space.title)} open={!!unfolded} color={colors.foregroundMuted} onPress={() => acts.unfold(block, space)} />
    </View>}
    {menu && <View style={{ position: "absolute", right: jobs ? 31 : 5 }}>
      <Extra look={look} icon="Ellipsis" label={t("Menu")} name={t("{0} menu", space.title)} color={colors.foreground} seen={bare} onPress={event => acts.menu(space, event)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)} />
    </View>}
  </View>;
});

/** One that works in the workspace over it. It is opened, and nothing else is done with it from here. `end`: the last one there. `still`: some are being picked. */
export const JobRow = memo(function JobRow({ look, acts, job, by, used, end, last, still }: { look: Look; acts: Acts; job: Job; by: string; used: string; end: boolean; last: boolean; still: boolean }) {
  const { colors, compact } = look, size = type(colors.theme, compact), { title, state, note } = job, says = job.unconfirmed ? t("Status unconfirmed") : job.canceled ? t("Canceled") : state === "done" ? "" : STATES[state], tells = job.unconfirmed || job.canceled || state === "failed" || state === "needs_input";
  return <View style={{ justifyContent: "center", opacity: still ? 0.45 : 1 }}>
    <BlockRow card {...{ colors, compact, last }} style={twigged(compact)} accessibilityRole="button" accessibilityLabel={[title, says, t("Subagent of {0}", job.parent || by), note, used].filter(Boolean).join(", ")} disabled={still} onPress={() => acts.openJob(job)}>
      <View style={{ width: lead(compact), ...center }}><Mark state={state} colors={colors} /></View>
      <View style={{ flex: 1, minWidth: 0, gap: compact ? 2 : 1 }}>
        <Text numberOfLines={1} style={{ fontSize: size.text, color: colors.foreground }}>{title}</Text>
        {(tells || note || job.parent) && <View style={{ ...line, gap: 4 }}>
          {tells && <Text style={{ fontSize: size.small, fontWeight: "600", color: state === "done" ? colors.foregroundMuted : hueOf(state, colors) }}>{says}</Text>}
          {job.parent && <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: size.small, color: colors.foregroundMuted }}>{t("Subagent of {0}", job.parent)}</Text>}
          {note && <><Icon name="Folder" size={size.small} color={colors.foregroundMuted} /><Text numberOfLines={1} style={{ flexShrink: 1, fontSize: size.small, color: colors.foregroundMuted }}>{note}</Text></>}
        </View>}
      </View>
      <Text style={{ fontSize: size.small, color: colors.foregroundMuted }}>{used}</Text>
    </BlockRow>
    <Twig look={look} end={end} />
  </View>;
});

/** A project nothing was begun in. */
export function ProjectRow({ look, project, where, last, onPress, onHold, onMenu }: { look: Look; project: Project; where?: string; last: boolean; onPress(event: GestureResponderEvent): void; onHold?(event: GestureResponderEvent): void; onMenu?(event: GestureResponderEvent): void }) {
  const { colors, compact } = look, size = type(colors.theme, compact);
  return <View {...onMenu && menuProps(onMenu)}><BlockRow card {...{ colors, compact, last }} accessibilityLabel={[t("New workspace in {0}", project.name), where].filter(Boolean).join(", ")} onPress={onPress} onLongPress={onHold}>
    <View style={{ width: lead(compact), ...center }}><ProjectIcon project={project.ref} displayName={project.name} size={compact ? 20 : 16} /></View>
    <Text numberOfLines={1} style={{ flex: 1, fontSize: size.text, color: colors.foreground }}>{project.name}</Text>
    {!!where && <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: size.small, color: colors.foregroundMuted }}>{where}</Text>}
    <Icon name="Plus" size={compact ? 18 : 14} color={colors.foregroundMuted} />
  </BlockRow></View>;
}

/** Leads to the older ones, and says when one of them wants something. */
export function MoreRow({ look, rest, last = true, under, onPress }: { look: Look; rest: readonly Line[]; last?: boolean; under?: Space; onPress(): void }) {
  const { colors, compact } = look, size = type(colors.theme, compact), doing = doingOf(rest), label = rest.length ? t("Show {0} more", rest.length) : t("Show less");
  return <View style={{ justifyContent: "center" }}>
    <BlockRow card {...{ colors, compact, last }} style={!!under && twigged(compact)} accessibilityLabel={[label, under && t("Subagents of {0}", under.title), ...doing.map(state => STATES[state])].filter(Boolean).join(", ")} onPress={onPress}>
      <View style={{ width: lead(compact), ...center }}><Icon name={rest.length ? "ChevronDown" : "ChevronUp"} size={compact ? 16 : 13} color={colors.foregroundMuted} /></View>
      <Text style={{ fontSize: size.small, color: colors.foregroundMuted }}>{label}</Text>
      <Doings doing={doing} colors={colors} compact={compact} />
    </BlockRow>
    {under && <Twig look={look} end />}
  </View>;
}

/** The space between two rows of a block. It is part of the lower one, as what is pulled has to know how high it is. */
export const Gap = ({ look }: { look: Look }) => <View style={{ height: blockOf(look.compact).gap }} />;
