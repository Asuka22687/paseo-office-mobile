import { useRpc } from "../../../host/client";
import { FlatList, Markdown } from "../../../host/ui";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { cloneName, type GitCommit, gitPlacesRpc, hubListRpc, hubLogRpc, hubNameOf, hubViewRpc } from "../shared";
import { ActionBar, Badge, ListBar, ListHead, TextButton } from "../../../kit/design/look";
import { SearchBox } from "../../../kit/design/search";
import { Between, Floating, useFloat } from "../../../kit/design/float";
import { item, type Pressed } from "../../../kit/design/menu-state";
import { evenRows } from "../../../kit/files/scroll";
import { useListKeys } from "../../../kit/list-keys";
import { withRetry } from "../../../kit/rpc-retry";
import { useStable } from "../../../kit/use-stable";
import { DiffView } from "./diff";
import { inOrder } from "./graph";
import { CommitHead, CommitRow, further, useGraph, useLinks } from "./history";
import { split, when } from "./model";
import { Chip, Dialog, Item, Note, Say, useGit, useKept, usePull, Waiting } from "./ui";
import { t } from "../../../core/shared/words";

const usePlaces = () => {
  const { host } = useGit(), read = useRpc(gitPlacesRpc);
  return useQuery({ queryKey: ["git-places", host], queryFn: () => withRetry(() => read({})), staleTime: 30_000, retry: false,
    refetchInterval: ({ state }) => state.data?.more ? 1500 : false });
};

/** As high as what is in it, and no higher than there is room. */
const SHORT = { flexGrow: 0, flexShrink: 1 };

/** Repositories on this PC. A typed path opens any other. On a page of its own `intro` stands over them. */
export function RepoList({ onOpen, intro }: { onOpen?(): void; intro?: ReactNode }) {
  const { status, openRepo, theme, compact } = useGit(), query = usePlaces(), { data } = query, pull = usePull(query.refetch), float = useFloat();
  const [text, setText] = useState("");
  const typed = text.trim(), words = typed.toLowerCase().split(/\s+/), path = /^(?:[a-z]:[\\/]|\\\\|\/|~)/i.test(typed);
  const open = (target: string) => { onOpen?.(); openRepo(target); };
  const repos = path ? [] : data?.repos.filter(repo => words.every(word => repo.path.toLowerCase().includes(word))) ?? [];
  const page = compact && !onOpen, looking = !data || data.more && !data.repos.length, waiting = <Waiting query={query} label={t("Searching this PC for repositories")} />;
  const finder = <>
    {intro}
    <View style={{ flexDirection: "row", padding: 10 }}><SearchBox {...{ theme, compact }} label={t("Search repos or paste path")} value={text} onChangeText={setText} onSubmit={() => { if (path) open(typed); }} /></View>
    {path && <Item icon="FolderInput" title={typed} detail={t("Open this folder")} onPress={() => open(typed)} />}
    {!path && !!repos.length && <ListHead theme={theme} compact={compact}>{typed ? t("Matching repositories") : t("Repositories on this PC")}</ListHead>}
  </>;
  // On a phone's page all of it goes up with the list. In a window the search stays.
  return <View style={page ? { flex: 1 } : { flexShrink: 1 }}>
    {!page && finder}
    {looking && !page ? waiting : <FlatList {...float.list} {...onOpen ? {} : pull} style={page ? { flex: 1 } : SHORT} data={repos} keyExtractor={repo => repo.path} keyboardShouldPersistTaps="handled"
      contentContainerStyle={page ? { paddingTop: float.top, paddingBottom: 24 + float.bottom } : undefined} ListHeaderComponent={page ? finder : null}
      ListEmptyComponent={looking ? <View style={{ height: 240 }}>{waiting}</View> : path ? null : <Note icon="FolderSearch" text={t("No repositories found")} />}
      renderItem={({ item, index }) => <Item last={index === repos.length - 1} icon={item.recent ? "FolderGit2" : "Folder"} title={item.name} detail={`${item.branch} · ${split(item.path).folder}`} current={item.path === status?.root} onPress={() => open(item.path)} />} />}
  </View>;
}

/** The branches one can go to, the one that is out first, and what takes one there. */
export function useBranches() {
  const { status, act, ask } = useGit(), all = status?.branches ?? [], locals = new Set(all.filter(branch => !branch.remote).map(branch => branch.name));
  return { branches: all.filter(branch => !branch.remote || !locals.has(branch.name.slice(branch.name.indexOf("/") + 1))).sort((a, b) => Number(b.current) - Number(a.current) || Number(a.remote) - Number(b.remote)),
    go: ({ current, remote, name }: typeof all[number]) => { if (!current) void act({ type: "checkout", kind: remote ? "remote" : "branch", name }); },
    make: (named = "") => ask({ title: t("New branch"), text: t("Uncommitted changes will come with you."), label: t("Create"), field: { label: t("Branch name"), value: named }, run: name => void act({ type: "branch", name }) }) };
}

/** What has to be looked for has a window with a search. The few usual ones are in the menu of a phone's title. */
export const PlacePicker = ({ first, close }: { first: "branch" | "repo"; close(): void }) =>
  <Dialog title={first === "repo" ? t("Open repo") : t("Switch branch##2")} close={close} tall><Within list={"places|" + first}>{first === "repo" ? <RepoList onOpen={close} /> : <BranchList close={close} />}</Within></Dialog>;
const Within = ({ list, children }: { list: string; children: ReactNode }) => { const { theme, compact } = useGit(); return <Floating {...{ theme, compact, list }} sheet>{children}</Floating>; };

function BranchList({ close }: { close(): void }) {
  const { theme, compact } = useGit(), { branches, go, make } = useBranches(), { list } = useFloat(), [text, setText] = useState(""), found = branches.filter(({ name }) => name.toLowerCase().includes(text.trim().toLowerCase()));
  return <>
    <View style={{ flexDirection: "row", padding: 10 }}><SearchBox {...{ theme, compact }} label={t("Search branches")} value={text} onChangeText={setText} /></View>
    <FlatList {...list} style={SHORT} data={found} keyExtractor={branch => String(branch.remote) + branch.name} keyboardShouldPersistTaps="handled"
      ListHeaderComponent={<Item icon="Plus" title={t("Create new branch")} onPress={() => { close(); make(text.trim()); }} />}
      renderItem={({ item, index }) => <Item last={index === found.length - 1} icon={item.remote ? "Cloud" : "GitBranch"} title={item.name} current={item.current}
        detail={`${item.remote ? t("Remote only · ") : ""}${when(item.at)}`} onPress={() => { close(); go(item); }} />} />
  </>;
}

/** The user's GitHub repositories, and any address typed in. */
export function HubList({ selected, select }: { selected: string | null; select(name: string): void }) {
  const { host, busy, compact, wide, theme } = useGit(), read = useRpc(hubListRpc), client = useQueryClient(), clone = useClone(), places = usePlaces();
  const key = ["git-hub", host];
  const query = useQuery({ queryKey: key, queryFn: () => withRetry(() => read({ refresh: false })), staleTime: 60_000, retry: false }), { data, refetch, isFetching } = query;
  const [text, setText] = useState(""), [reloading, setReloading] = useState(false);
  const typed = text.trim(), address = /^(?:https?:|ssh:|git@|[a-z]:[\\/]|\\\\)/i.test(typed), named = /^[\w.-]+\/[\w.-]+$|github\.com/i.test(typed) ? hubNameOf(typed) : null;
  // Most are the user's own: whose they are is said only of the others.
  const own = useMemo(() => {
    const owners = (data ?? []).map(({ name }) => name.split("/")[0]), counts = new Map<string, number>();
    for (const owner of owners) counts.set(owner, (counts.get(owner) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  }, [data]), shortOf = (name: string) => own && name.startsWith(own + "/") ? name.slice(own.length + 1) : name;
  const repos = data?.filter(repo => (named ?? typed).toLowerCase().split(/\s+/).every(word => (repo.name + " " + repo.description).toLowerCase().includes(word))) ?? [];
  const keys = useListKeys({ count: compact ? 0 : repos.length, at: repos.findIndex(({ name }) => name === selected), open: index => select(repos[index].name), covered: !compact && !wide && selected !== null, follow: () => wide });
  const reload = () => read({ refresh: true }).then(list => client.setQueryData(key, list), () => refetch()), pull = usePull(reload), float = useFloat(useKept("github"));
  // On a phone what stands above the list goes up with it.
  const finder = <>
    <View style={{ flexDirection: "row", gap: 6, padding: 8, paddingHorizontal: compact ? 10 : 8 }}>
      <SearchBox {...{ theme, compact }} label={t("Search your repos or paste URL")} hint={compact ? t("Search repos or URL") : undefined} value={text} onChangeText={setText} />
      {!compact && <Chip icon="RotateCw" name={t("Refresh GitHub list")} busy={reloading || (isFetching && !!data)} onPress={() => { setReloading(true); void reload().finally(() => setReloading(false)); }} />}
    </View>
    {named && !repos.some(repo => repo.name.toLowerCase() === named.toLowerCase()) ? <Item icon="Search" title={named} detail={t("Browse on GitHub")} onPress={() => select(named)} />
      : address && !named ? <Item icon="Download" title={t("Clone from URL")} detail={typed} onPress={() => { if (!busy) clone(typed, places.data?.cloneTo ?? ""); }} /> : null}
  </>, waiting = <Waiting query={query} label={t("Loading GitHub repositories")} />;
  return <View style={{ flex: 1 }}>
    {!compact && finder}
    {!data && !compact ? waiting
      : <View ref={keys.ref} style={{ flex: 1 }}><FlatList {...float.list} style={{ flex: 1 }} data={repos} keyExtractor={repo => repo.name} keyboardShouldPersistTaps="handled" {...pull} contentContainerStyle={{ paddingTop: float.top, paddingBottom: 24 + float.bottom }} ListHeaderComponent={compact ? finder : null}
        ListEmptyComponent={!data ? <View style={{ height: 240 }}>{waiting}</View> : named || address ? null : <Note icon="SearchX" text={t("No matching repositories")} />}
        renderItem={({ item, index }) => <Item last={index === repos.length - 1} icon={item.private ? "Lock" : "BookMarked"} title={shortOf(item.name)} name={item.name} detail={[when(item.at), item.description].filter(Boolean).join(" · ")} selected={keys.at === index} onPress={() => select(item.name)}>
          {item.local ? <Badge theme={theme} label={t("On this PC")} tone="success" /> : null}
        </Item>} /></View>}
  </View>;
}

/** Asks where to, downloads, and shows the new copy. */
function useClone() {
  const { act, ask, openRepo, host } = useGit(), client = useQueryClient();
  return (url: string, folder: string) => ask({ title: t("Choose clone location"), text: "", label: t("Clone here"), folder: { start: folder, name: cloneName(url) },
    run: target => void act({ type: "clone", url }, target).then(result => {
      if (!result?.path) return;
      for (const key of ["git-places", "git-hub"]) void client.invalidateQueries({ queryKey: [key, host] });
      // It may take minutes, and the user be at something else by then.
      openRepo(result.path, "github");
    }) });
}

const useHub = (name: string) => {
  const { host } = useGit(), read = useRpc(hubViewRpc);
  return useQuery({ queryKey: ["git-hub", host, name], queryFn: () => withRetry(() => read({ name })), staleTime: 60_000, retry: false });
};

/** Opens it where it is on this PC already, or downloads it: on a phone's page of its own the bar at the lower edge. */
export function HubGet({ name, bar }: { name: string; bar?: boolean }) {
  const { theme, colors, busy, openRepo } = useGit(), { data } = useHub(name), places = usePlaces(), clone = useClone();
  if (!data) return null;
  const get = data.local ? { icon: "FolderGit2", label: t("Open local copy"), tone: "accent" as const, onPress: () => openRepo(data.local!) }
    : { icon: "Download", label: t("Clone"), tone: "accent" as const, disabled: busy || !places.data, onPress: () => clone(data.name, places.data!.cloneTo) };
  return bar ? <ActionBar theme={theme} actions={[get]} /> : <View style={{ flexDirection: "row", gap: 6 }}>
    <Chip {...get} />
    {!places.data && !data.local && <ActivityIndicator size="small" color={colors.foregroundMuted} />}
  </View>;
}

/**
 * A repository as GitHub has it: the graph of its commits, or what it says of itself. `visit` tells one look at it from the next: the way back
 * from a commit leads to where the list was.
 */
export function HubDetail({ name, visit, select }: { name: string; visit: string; select(commit: GitCommit): void }) {
  const { host, theme, compact, wide, menu } = useGit(), query = useHub(name), { data } = query, read = useRpc(hubLogRpc), links = useLinks(), paged = compact && !wide;
  const log = useInfiniteQuery({ queryKey: ["git-hub", host, name, "log"], initialPageParam: undefined as number | undefined, staleTime: 60_000, retry: false,
    queryFn: ({ pageParam }) => withRetry(() => read({ name, ...(pageParam === undefined ? {} : { until: pageParam }) })), getNextPageParam: ({ next }) => next });
  const commits = useMemo(() => inOrder((log.data?.pages ?? []).flatMap(page => page.commits)), [log.data]), { graph, lanes, height } = useGraph(commits);
  const [about, setAbout] = useState(false), [above, setAbove] = useState(0), pull = usePull(() => Promise.all([query.refetch(), log.refetch()]));
  const float = useFloat(useKept("github|" + visit), about ? {} : { mark: y => { const commit = commits[Math.max(0, Math.min(commits.length - 1, Math.floor((y - above) / height)))]; return commit ? when(commit.at) : ""; } });
  const onMenu = useStable((commit: GitCommit, event: Pressed) => menu(commit.subject || commit.hash.slice(0, 7), event, [links(commit.hash, webOf(name))]));
  if (!data) return <Between><Waiting query={query} /></Between>;
  const side = compact ? 16 : 14;
  return <FlatList {...float.list} {...pull} {...about ? {} : further(log)} style={{ flex: 1 }} data={about ? [] : commits} keyExtractor={commit => commit.hash} initialNumToRender={compact ? 12 : 24} maxToRenderPerBatch={12} windowSize={11}
    contentContainerStyle={{ paddingTop: float.top, paddingBottom: 24 + float.bottom }} getItemLayout={evenRows(height, float.top + above)}
    ListHeaderComponent={<View onLayout={({ nativeEvent: { layout } }) => setAbove(layout.height)}>
      <View style={{ padding: side, paddingBottom: data.readme ? 4 : side, gap: 12 }}>
        <View style={{ gap: 4 }}>
          {!paged && <Say selectable bold size="large">{data.name}</Say>}
          {!!data.description && <Say selectable tall>{data.description}</Say>}
          <Say muted size="small">{data.private ? t("Private") : t("Public")} · {data.branch} · {when(data.at)}</Say>
        </View>
        {!paged && <HubGet name={name} />}
      </View>
      {!!data.readme && <ListBar theme={theme} compact={compact} start={<>
        <TextButton {...{ theme, compact }} label={t("Commit")} on={!about} onPress={() => setAbout(false)} />
        <TextButton {...{ theme, compact }} label="README" on={about} onPress={() => setAbout(true)} />
      </>} />}
    </View>}
    ListEmptyComponent={about ? <View style={{ paddingHorizontal: side, paddingTop: 8 }}><Markdown>{data.readme}</Markdown></View> : !log.data ? <View style={{ height: 240 }}><Waiting query={log} /></View> : <Note icon="GitCommitHorizontal" text={t("No commits yet")} />}
    renderItem={({ item, index }) => <CommitRow commit={item} graph={graph?.[index]} lanes={lanes} height={height} paged={paged} selected={false} head={item.refs.some(ref => ref.current)} work={0} onPress={select} onMenu={onMenu} />} />;
}
const webOf = (name: string) => "https://github.com/" + name;

export function HubTools({ name, commit }: { name: string; commit: GitCommit }) {
  const { menu, compact } = useGit(), links = useLinks();
  return <Chip plain={compact} icon={compact ? "EllipsisVertical" : "Ellipsis"} name={t("Commit menu")} onPress={event => menu(commit.subject || commit.hash.slice(0, 7), event, [links(commit.hash, webOf(name))])} />;
}
/** What one of its commits changed. Beside the list, where no head has the way `back`, that stands here. */
export function HubCommit({ name, commit, back }: { name: string; commit: GitCommit; back(): void }) {
  const { compact, wide, copy } = useGit();
  return <DiffView key={commit.hash} hub={name} hash={commit.hash} fileMenu={({ path }) => [[item("copy", t("Copy path"), "Copy", () => copy(path))]]} header={message => <>
    {wide && <View style={{ flexDirection: "row", padding: 8, paddingBottom: 0 }}><Chip plain icon="ArrowLeft" label={split(name).name} name={t("Back to commits")} onPress={back} /></View>}
    {/* GitHub cuts long first lines off in its lists. */}
    <CommitHead commit={{ ...commit, subject: message.split("\n")[0] || commit.subject }} message={message}>{(!compact || wide) && <HubTools name={name} commit={commit} />}</CommitHead>
  </>} />;
}
