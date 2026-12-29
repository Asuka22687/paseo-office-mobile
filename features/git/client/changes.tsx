import { FlatList, Icon } from "../../../host/ui";
import { memo, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { PixelRatio, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { namesOf, titleOf, type GitChange } from "../shared";
import { ActionBar, blockOf, ListBar, reading, reachOf, ROW, TaskRow, TextButton, Tick, TOUCH } from "../../../kit/design/look";
import { useFloat } from "../../../kit/design/float";
import { useListKeys } from "../../../kit/list-keys";
import { useStable } from "../../../kit/use-stable";
import { item, type MenuItem, type Pressed } from "../../../kit/design/menu-state";
import { fileIcon } from "../../../kit/files/icons";
import { changeLines, letterOf, split, stagedOf, stagedOfAll, syncLabel, syncOf, type Staged } from "./model";
import { Change, Chip, Field, FileName, Note, Row, Say, useGit, useKept, usePull } from "./ui";
import { t } from "../../../core/shared/words";

const DOING = { merge: t("Merging"), revert: t("Reverting"), "cherry-pick": t("Cherry-picking"), rebase: t("Rebasing") };

/** `short` is for a button of the bar below. */
type Choice = MenuItem & { short?: string };
/** What can be done with changed files, for a list row, a diff's file header and the bar below a diff. */
export function useChangeMenu() {
  const { settle, ask, openFile, openFolder, copy, status } = useGit();
  // A rebase puts this branch's commits onto the other one, so to git they are the ones that come in. Without anything going on,
  // what was put aside did not fit when it came back, and that is what comes in.
  const [mine, other] = status?.doing === "rebase" ? ["theirs", "ours"] as const : ["ours", "theirs"] as const, aside = !status?.doing;
  return (change: GitChange): Choice[][] => {
    const { path, conflict } = change, { name } = split(path);
    const side = (id: "ours" | "theirs" | "done", label: string, icon: string, short: string): Choice =>
      ({ ...item(id, label, icon, () => settle(change, { type: "resolve", path, side: id })), short });
    const open: Choice[] = [
      ...(letterOf(change) === "D" ? [] : [item("open", t("Open file"), "FileText", () => openFile(path)),
        { ...item("where", t("Open containing folder"), "FolderSearch", () => openFolder(split(path).folder)), short: t("Folder") }]),
      item("copy", t("Copy path"), "Copy", () => copy(path))];
    if (conflict) return [[...(aside ? [side("ours", t("Use branch version"), "GitBranch", t("Branch version")), side("theirs", t("Use stashed changes"), "Archive", t("Stashed changes"))]
      : [side(mine, t("Use my branch"), "GitBranch", t("Use mine")), side(other, t("Use incoming"), "GitMerge", t("Use incoming##2"))]), side("done", t("Edited manually · Mark resolved"), "Check", t("Mark resolved"))], open];
    const fresh = letterOf(change) === "N";
    return [open, [item("discard", fresh ? t("Delete new file") : t("Discard changes"), "Undo2", () => ask({
      title: fresh ? t("Delete new file?") : t("Discard changes?"), danger: true, label: fresh ? t("Delete") : t("Discard"), run: () => settle(change, { type: "discard", paths: [path] }),
      text: t("{0} · You can undo right after.", name) }))]];
  };
}

/** What can be done with all of them at once. */
export function useAllMenu() {
  const { act, ask, status, busy } = useGit(), { changes = [] } = status ?? {}, ticked = stagedOfAll(changes) === "all", count = status?.total ?? 0;
  if (!changes.length || changes.some(({ conflict }) => conflict)) return [];
  return [[{ ...item("all", ticked ? t("Deselect all") : t("Select all"), ticked ? "Square" : "SquareCheck", () => void act({ type: ticked ? "unstage" : "stage", paths: namesOf(changes, !ticked) })), disabled: busy }],
    [{ ...item("discard-all", t("Discard all changes"), "Undo2", () => ask({ title: count > changes.length ? t("Discard {0} visible {0|change|changes}?", changes.length.toLocaleString()) : t("Discard {0} {0|change|changes}?", changes.length.toLocaleString()), danger: true, label: t("Discard"),
      text: t("You can undo right after."), run: () => void act({ type: "discard", paths: changes.map(change => change.path) }) })), danger: true, disabled: busy }]] as MenuItem[][];
}

/**
 * The message of the next commit and its buttons: at the head of the list, and on a phone under the thumb, where they stay whatever the list does.
 * Without anything to commit it would only take room there.
 */
export function CommitBox({ draft, saveDraft, dropDraft }: { draft: string; saveDraft(text: string): void; dropDraft(committed: string): void }) {
  const git = useGit(), { theme, compact, busy, act } = git, status = git.status!, { changes } = status;
  const [message, setMessage] = useState(draft), [writing, setWriting] = useState(false);
  // On a phone another tab takes the field away without a blur, so what is typed is also kept as it comes. Another
  // repository takes this whole list away and the timer with it.
  useEffect(() => {
    if (message === draft) return;
    const timer = setTimeout(() => keep(message), 300);
    return () => clearTimeout(timer);
  }, [message]);
  // A commit begun before another tab was looked at ends here too, and one that is undone gives its message back. What was typed
  // since is the next message.
  const saved = useRef(draft), keep = (text: string) => { saved.current = text; saveDraft(text); };
  useEffect(() => {
    const before = saved.current;
    if (draft === before) return;
    saved.current = draft;
    setMessage(now => !now || now === before ? draft : now);
  }, [draft]);
  // A merge already has its own message, which only has to be confirmed.
  const text = message || status.message;
  const staged = changes.filter(change => stagedOf(change) !== "none"), conflicts = changes.filter(change => change.conflict).length;
  const all = !staged.length, count = all ? status.total : staged.length;
  const commit = async (push: boolean) => {
    if (!await act({ type: "commit", message: text, all, push })) return;
    setMessage(now => now === message ? "" : now);
    dropDraft(message);
  };
  // Without a message it is called after its files. What ends a merge has one of its own.
  const ready = !busy && !conflicts && (status.doing ? !!text.trim() : count > 0), upload = status.remotes.length > 0 && !!status.branch;
  // On a phone the field is one line until something is written in it. It stays the same field, or the keyboard would go.
  const open = !compact || writing || !!text;
  const hint = !count || status.doing ? undefined : open ? t("Commit message (blank for ‘{0}’)", titleOf(all ? changes : staged, count)) : t("Commit message · {0} {0|file|files}", count);
  const field = <Field multiline plain={!open} label={t("Commit message")} hint={hint} value={text} onChangeText={setMessage} onFocus={() => setWriting(true)} onBlur={() => { setWriting(false); keep(message); }} />;
  const first = { icon: "Check", label: count ? `${all ? t("Commit all") : t("Commit staged")} (${count})` : t("Commit"), disabled: !ready, onPress: () => void commit(false) };
  // Beside the other button there is no room for all of it in large letters.
  const second = { icon: "ArrowUp", name: t("Commit and push"), label: compact && reading(theme) * PixelRatio.getFontScale() > 1.1 ? t("Commit & push") : t("Commit and push"), disabled: !ready, onPress: () => void commit(true) };
  if (!compact) return <View style={{ gap: 8, paddingHorizontal: 8, paddingBottom: 4 }}>
    {field}
    <View style={{ flexDirection: "row", gap: 6 }}>
      <View style={{ flex: 1 }}><Chip {...first} tone="accent" /></View>
      {upload && <View style={{ flex: 1 }}><Chip {...second} /></View>}
    </View>
  </View>;
  return count > 0 || status.doing || message ? <ActionBar theme={theme} actions={!open ? [] : upload ? [first, { ...second, tone: "accent" }] : [{ ...first, tone: "accent" }]}>
    <View style={open ? { padding: 4, paddingBottom: 8 } : { paddingHorizontal: 4 }}>{field}</View>
  </ActionBar> : null;
}

/** `top` stands at the head of the list. */
export function Changes({ selected, select, top }: { selected: string | null; select(change: GitChange | null): void; top?: ReactNode }) {
  const git = useGit(), { theme, compact, busy, act, ask, menu, wide } = git, pull = usePull(git.reload), float = useFloat(useKept("changes"));
  const status = git.status!, { changes } = status, changeMenu = useChangeMenu(), everything = useAllMenu(), lines = useMemo(() => changeLines(changes), [changes]);
  const staged = changes.filter(change => stagedOf(change) !== "none").length, conflicts = changes.filter(change => change.conflict).length;
  const stage = (list: GitChange[], on: boolean) => void act({ type: on ? "stage" : "unstage", paths: namesOf(list, on) });
  const keys = useListKeys({ count: compact ? 0 : changes.length, at: changes.findIndex(({ path }) => path === selected), open: index => select(changes[index]), covered: !compact && !wide && selected !== null, follow: () => wide,
    // Ticked, a file in conflict would count as settled with git's marks still in it.
    onKey: (key, at) => key === " " && at >= 0 && !busy && ((changes[at].conflict ? select : toggle)(changes[at]), true) });
  const press = useStable(select), toggle = useStable((change: GitChange) => stage([change], stagedOf(change) !== "all"));
  const rowMenu = useStable((change: GitChange, event: Pressed) => menu(split(change.path).name, event, changeMenu(change)));

  const sync = syncOf(status), pulls = sync.next !== "push";
  return <View ref={keys.ref} style={{ flex: 1 }}><FlatList {...float.list} style={{ flex: 1 }} data={lines} keyExtractor={line => "head" in line ? "\n" + line.head : (line.change.work === "?" ? "?" : "") + line.change.path} keyboardShouldPersistTaps="handled" initialNumToRender={30} {...pull}
      contentContainerStyle={{ paddingTop: float.top, paddingBottom: 24 + float.bottom }}
      ListHeaderComponent={<View style={{ paddingTop: compact ? 4 : 6 }}>
        {status.doing && <TaskRow {...{ theme, compact }} icon="GitMerge" tone="warning" title={DOING[status.doing]} detail={conflicts ? t("Tap to resolve {0} {0|conflict|conflicts}", conflicts) : status.doing === "rebase" ? t("Select Continue to resume") : t("Commit to finish")} actions={[
          status.doing === "rebase" && { label: t("Continue"), disabled: busy || conflicts > 0, onPress: () => void act({ type: "continue" }) },
          { label: t("Abort"), tone: "danger", disabled: busy, onPress: () => ask({ title: t("Abort?"), label: t("Abort"), danger: true, text: t("Returns to before you started. Any resolved conflicts will be lost."), run: () => void act({ type: "abort" }) }) }]} />}
        {conflicts > 0 && !status.doing && <TaskRow {...{ theme, compact }} icon="TriangleAlert" tone="warning" title={t("Stashed changes conflict with new content")} detail={t("Tap to resolve {0} {0|conflict|conflicts}", conflicts)} />}
        {status.stashes > 0 && <TaskRow {...{ theme, compact }} icon="Archive" title={t("{0} stashed {0|change|changes}", status.stashes)} actions={[
          { label: t("Clear"), tone: "danger", disabled: busy || conflicts > 0, onPress: () => ask({ title: t("Drop latest stash?"), label: t("Clear"), danger: true, text: t("You can undo right after.##2"), run: () => void act({ type: "drop" }) }) },
          { label: t("Pop"), disabled: busy || conflicts > 0, onPress: () => void act({ type: "unstash" }) }]} />}
        {/* A computer has buttons for it at the top, but none that does both. */}
        {(compact || sync.next === "sync") && !status.doing && !conflicts && !!sync.next && (!!sync.count || !pulls) && <TaskRow {...{ theme, compact }} icon={sync.next === "sync" ? "ArrowDownUp" : pulls ? "ArrowDown" : "ArrowUp"} title={sync.text} detail={status.upstream?.name ?? t("Pushes as a new branch on remote")}
          actions={[{ label: syncLabel(sync.next), disabled: busy || !pulls && !status.head, onPress: () => void act({ type: sync.next! }) }]} />}
        {top}
        {changes.length > 0 && (!compact ? <ListBar {...{ theme, compact }} text={t("{0} {0|change|changes}{1}{2}", status.total.toLocaleString(), staged ? t(" · {0} selected", staged) : "", status.total > changes.length ? t(" · showing {0}", changes.length) : "")}>
          {wide && selected && <TextButton {...{ theme, compact }} label={t("Full diff")} onPress={() => select(null)} />}
          {everything.length > 0 && <Chip plain icon="Ellipsis" name={t("All changes menu")} disabled={busy} onPress={event => menu(t("All changes"), event, everything)} />}
        </ListBar> : status.total > changes.length && <Say muted size="small" style={{ paddingHorizontal: 24, paddingTop: 6 }}>{t("Showing {1} of {0} {0|change|changes}", status.total.toLocaleString(), changes.length.toLocaleString())}</Say>)}
      </View>}
      ListEmptyComponent={!status.head ? <Note icon="GitCommitHorizontal" text={t("No commits yet. New files will appear here.")} />
        : <Note icon="CircleCheck" text={status.doing ? t("No changes left") : t("No changes. Everything is committed.")} />}
      renderItem={({ item }) => "head" in item ? <PartHead {...item} disabled={busy} onStage={stage} />
        : <ChangeRow {...item} selected={keys.at === item.at} disabled={busy} onPress={press} onStage={toggle} onMenu={rowMenu} compact={compact} paged={compact && !wide} />} /></View>;
}

function Box({ value, label, disabled, onPress }: { value: Staged; label: string; disabled?: boolean; onPress(): void }) {
  const { colors, compact } = useGit();
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} aria-checked={value === "some" ? "mixed" : value === "all"}
    disabled={disabled} onPress={onPress} hitSlop={reachOf(compact)} style={{ width: compact ? 48 : 28, minHeight: compact ? TOUCH : 28, alignItems: "center", justifyContent: "center" }}>
    <Tick colors={colors} compact={compact} on={value === "all"} some={value === "some"} />
  </Pressable>;
}

/** The box of a file that is alone on a phone's page, as wide as it can be. */
export function StageBox({ change }: { change: GitChange }) {
  const { act, busy } = useGit(), value = stagedOf(change), onPress = () => void act({ type: value === "all" ? "unstage" : "stage", paths: namesOf([change], value !== "all") });
  return <Pressable accessible={false} tabIndex={-1} disabled={busy} onPress={onPress} style={{ flex: 1, flexDirection: "row", alignItems: "center", alignSelf: "stretch" }}>
    <Box value={value} label={t("Stage {0}", split(change.path).name)} disabled={busy} onPress={onPress} />
    <Say size="name">{t("Stage")}</Say>
  </Pressable>;
}

/** Stands over files of one kind, so that no row has to say it again, and ticks all of them. */
function PartHead({ head, changes, conflict, disabled, onStage }: { head: string; changes: GitChange[]; conflict: boolean; disabled: boolean; onStage(changes: GitChange[], on: boolean): void }) {
  const { compact } = useGit(), value = stagedOfAll(changes), { edge } = blockOf(compact);
  return <View style={{ flexDirection: "row", alignItems: "center", minHeight: compact ? TOUCH + 4 : 30, marginTop: compact ? 2 : 4, marginHorizontal: edge, paddingLeft: conflict ? compact ? 14 : 10 : compact ? 4 : 10 }}>
    {!conflict && <Box value={value} label={t("Select all {0}", head)} disabled={disabled} onPress={() => onStage(changes, value !== "all")} />}
    <Say muted bold size="small" accessibilityRole="header">{head} {changes.length.toLocaleString()}</Say>
  </View>;
}

const ChangeRow = memo(function ChangeRow({ change, last, selected, disabled, compact, paged, onPress, onStage, onMenu }: {
  change: GitChange; last: boolean; selected: boolean; disabled: boolean; compact: boolean; paged: boolean;
  onPress(change: GitChange): void; onStage(change: GitChange): void; onMenu(change: GitChange, event: Pressed): void;
}) {
  const { colors } = useGit(), letter = letterOf(change);
  return <Row label={change.path} last={last} height={compact ? ROW : 31} selected={selected} paged={paged} onPress={() => onPress(change)} onMenu={event => onMenu(change, event)} before={<View style={{ paddingLeft: compact ? 4 : 10, justifyContent: "center" }}>
    {change.conflict ? <View style={{ width: compact ? 48 : 28, alignItems: "center" }}><Icon name="TriangleAlert" size={compact ? 18 : 15} color={colors.statusDanger} /></View>
      : <Box value={stagedOf(change)} label={t("Stage {0}", split(change.path).name)} disabled={disabled} onPress={() => onStage(change)} />}
  </View>}>
    <View style={{ width: compact ? 24 : 16, marginRight: compact ? 4 : 8, alignItems: "center", opacity: letter === "D" ? 0.45 : 1 }}><Icon icon={fileIcon(split(change.path).name)} size={compact ? 22 : 16} /></View>
    <FileName path={change.path} from={change.from} gone={letter === "D"} />
    {(letter === "D" || letter === "R") && <Change letter={letter} />}
  </Row>;
});
