import { openExternalUrl, useRpc } from "../../../host/client";
import { FlatList, Icon } from "../../../host/ui";
import { useInfiniteQuery, type UseInfiniteQueryResult } from "@tanstack/react-query";
import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, PixelRatio, Text, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { gitLogRpc, type GitCommit, type GitDiffFile, type GitRef, type GitStatus } from "../shared";
import { useFloat } from "../../../kit/design/float";
import { blockColors, corner, ink, line, ListBar, reading, ROW, TextButton, TOUCH, type } from "../../../kit/design/look";
import { SearchBox } from "../../../kit/design/search";
import { withRetry } from "../../../kit/rpc-retry";
import { useListKeys } from "../../../kit/list-keys";
import { useStable } from "../../../kit/use-stable";
import { item, type MenuItem, type Pressed } from "../../../kit/design/menu-state";
import { evenRows } from "../../../kit/files/scroll";
import { layoutGraph, type GraphRow } from "./graph";
import { bodyOf, fullTime, split, when } from "./model";
import { DiffView } from "./diff";
import { Chip, laneColor, Note, Row, Say, tint, useGit, useKept, usePull, Waiting, type Colors } from "./ui";
import { t } from "../../../core/shared/words";

/** Stands for what is not committed yet, above the commit it is based on. */
export const WORK = "work";
const PAGE = 100, LANE = 14, NODE = 10;

/** What can be done with any commit, also where there is no copy of the repository on this PC. */
export function useLinks() {
  const { copy } = useGit();
  return (hash: string, web: string | null): MenuItem[] => [item("hash", t("Copy commit hash"), "Copy", () => copy(hash)),
    ...(web ? [item("web", t("View on GitHub"), "ExternalLink", () => void openExternalUrl(`${web}/commit/${hash}`).catch(() => {}))] : [])];
}
function useCommitMenu() {
  const git = useGit(), { act, ask, rewrite } = git, status = git.status!, links = useLinks();
  return (commit: GitCommit): MenuItem[][] => {
    const { hash, refs } = commit, short = hash.slice(0, 7), head = hash === status.head, branch = status.branch;
    const locals = new Set(status.branches.filter(item => !item.remote).map(item => item.name));
    const go: MenuItem[] = refs.filter(ref => !ref.current && (ref.kind === "branch" || (ref.kind === "remote" && !locals.has(ref.name.slice(ref.name.indexOf("/") + 1)))))
      .map(ref => item("go-" + ref.name, t("Go to {0}", ref.name), "GitBranch", () => void act({ type: "checkout", kind: ref.kind === "remote" ? "remote" : "branch", name: ref.name })));
    if (!head) go.push(item("checkout", t("Check out this commit"), "History", () => ask({ title: t("Check out this commit?"), label: t("Move"),
      text: t("Files will match this commit. To return, select {0}.", branch ?? t("branch")),
      run: () => void act({ type: "checkout", kind: "commit", name: hash }) })));
    go.push(item("branch", t("New branch here"), "GitBranchPlus", () => ask({ title: t("New branch"), text: t("Creates and switches to a branch at {0}.", short), label: t("Create"),
      field: { label: t("Branch name"), value: "" }, run: name => void act({ type: "branch", name, from: hash }) })));
    const sent = !!status.upstream && !status.upstream.ahead, pushed = sent ? t(" You will also need to force push.") : "";
    const back: MenuItem[] = [item("revert", t("Revert this commit"), "Undo2", () => ask({ title: t("Revert this commit?"), label: t("Revert"),
      text: t("Creates a new commit that undoes these changes."), run: () => void act({ type: "revert", hash }) }))];
    // Only while nobody else can have it.
    if (head && commit.parents.length === 1 && !sent && !refs.some(ref => ref.kind === "remote")) back.unshift(item("uncommit", t("Undo commit and edit"), "PencilLine", () => rewrite(hash)));
    if (!head) back.push(
      item("soft", t("Roll back here · Keep changes"), "RotateCcw", () => ask({ title: t("Roll back?"), label: t("Roll back"), run: () => void act({ type: "reset", hash, keep: true }),
        text: t("Later commits are removed, and your files stay as they are.{0}", pushed) })),
      item("hard", t("Roll back here · Discard all"), "Trash2", () => ask({ title: t("Discard all and roll back?"), label: t("Discard and roll back"), danger: true, run: () => void act({ type: "reset", hash, keep: false }),
        text: t("Later commits and changes are discarded. You can undo right after.{0}", pushed) })));
    return [go, back, links(hash, status.web)];
  };
}

/** Reloads when any branch moves, and only then. */
const fingerprint = (status: GitStatus) => [status.head, ...status.branches.map(branch => branch.name + branch.hash)].join();

type Looking = { text: string | null; setText(text: string | null): void };
/** On a phone it is there only while there is a `text` for it. */
export function HistoryField({ text, setText }: Looking) {
  const { theme, compact } = useGit();
  return <SearchBox {...{ theme, compact }} label={t("Search message or hash")} hint={compact ? t("Message or hash") : undefined} value={text ?? ""} onChangeText={setText} autoFocus={compact} onClose={compact ? () => setText(null) : undefined} />;
}
/** What stands over the commits: which of them are shown, and on a computer the search. */
export function HistoryTop({ all, setAll, ...looking }: { all: boolean; setAll(all: boolean): void } & Looking) {
  const { theme, compact, menu, status } = useGit();
  const which = [[true, t("All branches"), "Network"], [false, t("{0} only", status!.branch ?? t("current commit")), "GitBranch"]] as const, shown = which[all ? 0 : 1];
  const scope = <TextButton {...{ theme, compact }} strong={compact} more icon={shown[2]} label={shown[1]} name={t("Showing commits: {0}, change", shown[1])}
    onPress={event => menu(t("Commits to show"), event, [which.map(([value, label, icon]) => item(label, label, icon, () => setAll(value), value === all))])} />;
  if (!compact) return <View style={{ ...line, gap: 6, padding: 8 }}><HistoryField {...looking} />{scope}</View>;
  return <ListBar theme={theme} start={scope} />;
}

/** The graph of commits and what each row of it takes. Where a row stands has to be known before it is drawn. Those that are not next to each other are not `joined`: lines between them would lie. */
export function useGraph(commits: GitCommit[], joined = true) {
  const { theme, compact, wide } = useGit(), graph = useMemo(() => joined ? layoutGraph(commits) : null, [commits, joined]);
  const lanes = useMemo(() => (graph ?? []).reduce((most, row) => Math.max(most, row.width), 1), [graph]);
  const height = Math.round((compact ? ROW : 44) * reading(theme) * PixelRatio.getFontScale());
  const commitList = ({ top, bottom }: ReturnType<typeof useFloat>, above = 0) => ({
    keyExtractor: (commit: GitCommit) => commit.hash,
    initialNumToRender: compact ? 12 : 24, maxToRenderPerBatch: 12, windowSize: 11,
    contentContainerStyle: { paddingTop: top, paddingBottom: 24 + bottom },
    getItemLayout: evenRows(height, top + above),
  });
  return { graph, lanes: Math.min(wide ? 14 : compact ? 6 : 8, lanes), height, commitList };
}
type Pages = Pick<UseInfiniteQueryResult, "hasNextPage" | "isFetching" | "isFetchingNextPage" | "isFetchNextPageError" | "fetchNextPage">;
export function emptyLog(query: Pick<UseInfiniteQueryResult, "data" | "error" | "refetch">, search?: string) {
  if (!query.data) return <View style={{ height: 240 }}><Waiting query={query} /></View>;
  return search ? <Note icon="SearchX" text={t("No matching commits")} /> : <Note icon="GitCommitHorizontal" text={t("No commits yet")} />;
}
/** What a list of commits takes to go on at its end. */
export const further = (query: Pages) => ({ onEndReachedThreshold: 1.5, onEndReached: () => { if (query.hasNextPage && !query.isFetching && !query.isFetchNextPageError) void query.fetchNextPage(); }, ListFooterComponent: <Further query={query} /> });
function Further({ query }: { query: Pages }) {
  const { colors } = useGit();
  return query.isFetchingNextPage ? <ActivityIndicator style={{ padding: 16 }} color={colors.foregroundMuted} />
    : query.isFetchNextPageError ? <View style={{ padding: 10 }}><Chip icon="RotateCw" label={t("Couldn't load more · Retry")} onPress={() => void query.fetchNextPage()} /></View> : null;
}

export function History({ all, text, selected, select }: { all: boolean; /** What is searched for. */ text: string; selected: string | null; select(commit: GitCommit | typeof WORK): void }) {
  const git = useGit(), { host, compact, menu, wide } = git, status = git.status!, pull = usePull(git.reload), read = useRpc(gitLogRpc), commitMenu = useCommitMenu();
  const [search, setSearch] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 350);
    return () => clearTimeout(timer);
  }, [text]);
  const query = useInfiniteQuery({
    queryKey: ["git-log", host, status.root, all, search, fingerprint(status)], initialPageParam: 0, gcTime: 120_000, staleTime: 60_000, retry: false,
    queryFn: ({ pageParam }) => withRetry(() => read({ root: status.root, skip: pageParam, limit: PAGE, all, ...(search ? { search } : {}) })),
    getNextPageParam: (last, pages) => last.more ? pages.length * PAGE : undefined,
    placeholderData: (previous, old) => old?.queryKey[2] === status.root ? previous : undefined,
  });
  const dirty = status.total > 0 && !search;
  const commits = useMemo(() => {
    const seen = new Set<string>();
    const commits = (query.data?.pages ?? []).flatMap(page => page.commits).filter(commit => !seen.has(commit.hash) && !!seen.add(commit.hash));
    if (dirty) commits.unshift({ hash: WORK, parents: status.head ? [status.head] : [], author: "", at: 0, refs: [], subject: "" });
    return commits;
  }, [query.data, dirty, status.head, search]), { graph, lanes, height, commitList } = useGraph(commits, !search);
  const onMenu = useStable((commit: GitCommit, event: Pressed) => menu(commit.subject || commit.hash.slice(0, 7), event, commitMenu(commit)));
  const place = ["history", all, search].join("\n");
  const float = useFloat(useKept(place), { mark: y => { const { at = 0 } = commits[Math.max(0, Math.min(commits.length - 1, Math.floor(y / height)))] ?? {}; return at ? when(at) : ""; } });
  const keys = useListKeys({ count: compact ? 0 : commits.length, at: commits.findIndex(({ hash }) => hash === selected), open: index => select(commits[index].hash === WORK ? WORK : commits[index]), covered: !compact && !wide && selected !== null, follow: () => wide });
  return <View ref={keys.ref} style={{ flex: 1 }}>{!query.data && !compact ? <Waiting query={query} />
      : <FlatList key={place} {...float.list} style={{ flex: 1 }} data={commits} {...commitList(float)} {...pull} {...further(query)}
        keyboardShouldPersistTaps="handled" ListEmptyComponent={emptyLog(query, search)}
        renderItem={({ item, index }) => <CommitRow commit={item} graph={graph?.[index]} lanes={lanes} height={height} paged={compact && !wide} selected={keys.at === index}
          head={item.hash === status.head} work={status.total} onPress={select} onMenu={onMenu} />} />}</View>;
}

export const CommitRow = memo(function CommitRow({ commit, graph, lanes, height, paged, selected, head, work, onPress, onMenu }: {
  commit: GitCommit; graph?: GraphRow; lanes: number; height: number; paged: boolean; selected: boolean; head: boolean; work: number;
  onPress(commit: GitCommit | typeof WORK): void; onMenu(commit: GitCommit, event: Pressed): void;
}) {
  const { colors, compact, theme } = useGit(), pending = commit.hash === WORK, size = type(theme, compact);
  return <View style={{ height, overflow: "hidden" }}><Row label={pending ? t("Uncommitted changes") : commit.subject} {...{ height }} joined selected={selected} paged={paged}
    onPress={() => onPress(pending ? WORK : commit)} onMenu={pending ? undefined : event => onMenu(commit, event)}>
    <View style={{ width: graph ? compact ? 4 : 6 : compact ? 16 : 6 }} />
    {graph && <Graph row={graph} lanes={lanes} height={height} colors={colors} hollow={pending || head} pending={pending} />}
    <View style={{ flex: 1, gap: 2, paddingLeft: compact ? 0 : 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Refs refs={commit.refs} colors={colors} color={graph ? laneColor(colors, graph.color) : ink(colors)} limit={compact ? 2 : 4} size={size.small} />
        <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: size.name, fontWeight: head || pending ? "600" : "400", fontStyle: pending && !compact ? "italic" : "normal" }}>
          {pending ? t("{0} uncommitted {0|change|changes}", work) : commit.subject || t("(No message)")}</Text>
      </View>
      {!pending && <Say muted lines={1} size="small">{commit.author} · {when(commit.at)} · {commit.hash.slice(0, 7)}</Say>}
    </View>
  </Row></View>;
});

/** The lines are plain boxes: a bend is the rounded corner of one. */
function Graph({ row, lanes, height, colors, hollow, pending }: { row: GraphRow; lanes: number; height: number; colors: Colors; hollow: boolean; pending: boolean }) {
  const x = (at: number) => at * LANE + LANE / 2, half = height / 2, node = x(Math.min(row.lane, lanes));
  const line = (key: string, at: number, color: number, top: number, length: number) =>
    <View key={key} style={{ position: "absolute", left: x(at) - 1, top, width: 2, height: length, backgroundColor: laneColor(colors, color) }} />;
  const bend = (key: string, at: number, color: number, down: boolean) => {
    const right = at > row.lane, edge = laneColor(colors, color), from = Math.min(x(at), x(row.lane)) - 1;
    const radius = { [`border${down ? "Top" : "Bottom"}${right ? "Right" : "Left"}Radius`]: 9 };
    return <View key={key} style={{ position: "absolute", left: from, width: Math.abs(x(at) - x(row.lane)) + 2, top: down ? half - 1 : 0, height: half + 1, borderColor: edge,
      borderTopWidth: down ? 2 : 0, borderBottomWidth: down ? 0 : 2, borderLeftWidth: right ? 0 : 2, borderRightWidth: right ? 2 : 0, ...radius }} />;
  };
  const color = pending ? colors.foregroundMuted : laneColor(colors, row.color);
  return <View pointerEvents="none" style={{ width: lanes * LANE, height, overflow: "hidden" }}>
    {row.through.map(lane => lane.at < lanes && line("t" + lane.at, lane.at, lane.color, 0, height))}
    {row.up.map(lane => lane.at === row.lane ? line("u", lane.at, lane.color, 0, half) : bend("u" + lane.at, lane.at, lane.color, false))}
    {row.down.map(lane => lane.at === row.lane ? line("d", lane.at, lane.color, half, half) : bend("d" + lane.at, lane.at, lane.color, true))}
    <View style={{ position: "absolute", left: node - NODE / 2, top: half - NODE / 2, width: NODE, height: NODE, borderRadius: NODE / 2, borderWidth: 2, borderColor: color, backgroundColor: hollow ? blockColors(colors).rest : color }} />
  </View>;
}

function Refs({ refs, colors, color, limit, size }: { refs: GitRef[]; colors: Colors; color: string; limit: number; size: number }) {
  if (!refs.length) return null;
  // A branch and its copy on the remote at the same commit share one label.
  const locals = new Set(refs.filter(ref => ref.kind === "branch").map(ref => ref.name));
  const same = (ref: GitRef) => ref.kind === "remote" && locals.has(ref.name.slice(ref.name.indexOf("/") + 1));
  const shown = refs.filter(ref => !same(ref)).sort((a, b) => Number(b.current) - Number(a.current)), rest = shown.length - limit;
  return <>
    {shown.slice(0, limit).map(ref => {
      const synced = ref.kind === "branch" && refs.some(other => same(other) && other.name.endsWith("/" + ref.name));
      return <View key={ref.kind + ref.name} style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, maxWidth: 150, paddingHorizontal: 7, paddingVertical: 1, borderRadius: corner.pill,
        backgroundColor: ref.current ? color : tint(color, "2e") }}>
        <Icon name={ref.kind === "tag" ? "Tag" : ref.kind === "remote" ? "Cloud" : ref.kind === "head" ? "MapPin" : "GitBranch"} size={10} color={ref.current ? colors.surface0 : color} />
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: size, fontWeight: "600", color: ref.current ? colors.surface0 : colors.foreground }}>{ref.kind === "head" ? t("Current") : ref.name}</Text>
        {synced && <Icon name="Cloud" size={10} color={ref.current ? colors.surface0 : color} />}
      </View>;
    })}
    {rest > 0 && <Say muted size="small">+{rest}</Say>}
  </>;
}

/** Everything that can be done with a commit. On a phone it stands at the top of the commit's page. */
export function CommitTools({ commit, label }: { commit: GitCommit; label?: string }) {
  const { menu, compact } = useGit(), commitMenu = useCommitMenu();
  return <Chip plain={compact} icon={compact ? "EllipsisVertical" : "Ellipsis"} label={label} name={t("Commit menu")} onPress={event => menu(commit.subject || commit.hash.slice(0, 7), event, commitMenu(commit))} />;
}

export function CommitDetail({ commit }: { commit: GitCommit }) {
  const { status, act, ask, openFile, copy, compact, wide } = useGit(), short = commit.hash.slice(0, 7);
  const fileMenu = ({ path, status: change }: GitDiffFile): MenuItem[][] => [[
    item("open", t("Open current file"), "FileText", () => openFile(path)),
    item("copy", t("Copy path"), "Copy", () => copy(path)),
  ], change === "deleted" ? [] : [item("restore", t("Restore file to this version"), "History", () => ask({ title: t("Restore this file?"), label: t("Revert"),
    text: t("{0} · Replaces with the version from {1}.", split(path).name, short), run: () => void act({ type: "restore", hash: commit.hash, path }) }))]];
  return <DiffView key={commit.hash} hash={commit.hash} fileMenu={fileMenu} header={message => <CommitHead commit={commit} message={message} here={commit.hash === status!.head}>
    {(!compact || wide) && <CommitTools commit={commit} label={compact ? t("Menu") : t("This commit menu")} />}
  </CommitHead>} />;
}
/** What a commit says, over what it changed. `here`: it is the one that is checked out. */
export function CommitHead({ commit, message, here, children }: { commit: GitCommit; message: string; here?: boolean; children?: ReactNode }) {
  const { compact } = useGit();
  return <View style={{ padding: 12, paddingHorizontal: compact ? 16 : 12, gap: 6 }}>
    <Say selectable bold tall size="title">{commit.subject || t("(No message)")}</Say>
    {!!message && !!bodyOf(message) && <Body text={bodyOf(message)} />}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Say selectable muted tall size="small" style={{ flex: 1 }}>{commit.author} · {fullTime(commit.at)} · {commit.hash.slice(0, 7)}{commit.parents.length > 1 ? t(" · Merge commit") : ""}{here ? t(" · Current") : ""}</Say>
      {children}
    </View>
  </View>;
}

/** What a commit says below its first line. A long one opens when it is pressed, so that the files are not far down. */
function Body({ text }: { text: string }) {
  const { colors, compact } = useGit(), [open, setOpen] = useState(false), long = text.length > 240 || text.split("\n").length > 5;
  if (!long) return <Say selectable tall>{text}</Say>;
  return <View>
    <Say selectable={open} tall lines={open ? undefined : 4} onPress={open ? undefined : () => setOpen(true)}>{text}</Say>
    <Pressable accessibilityRole="button" aria-expanded={open} onPress={() => setOpen(!open)} style={{ alignSelf: "flex-start", minHeight: compact ? TOUCH : 28, justifyContent: "center" }}>
      <Say bold style={{ color: ink(colors) }}>{open ? t("Collapse") : t("Show more")}</Say>
    </Pressable>
  </View>;
}
