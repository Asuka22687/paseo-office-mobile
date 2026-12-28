import { FILE_PANEL, openExternalUrl, useTabState, useWorkspace, useWorkspaceLayout, type PluginWorkspacePanelProps } from "../../../host/client";
import { copyText, Icon, useToast } from "../../../host/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { z } from "zod";
import { IN_THE_WAY, REJECTED, type GitAction, type GitChange, type GitCommit, type gitPanelParams, type GitStatus } from "../shared";
import { extensionOf } from "../../../core/shared/file-types";
import { useAwake } from "../../../kit/awake";
import { useAndroidBack, useInFront } from "../../../kit/back";
import { Between, Floating } from "../../../kit/design/float";
import { useKeyboard } from "../../../kit/keyboard";
import { ActionBar, blockColors, blockOf, Header, ink, lifted, line, raised, Segments, TextButton } from "../../../kit/design/look";
import { friendlyError } from "../../../kit/rpc-retry";
import { useListKeys } from "../../../kit/list-keys";
import { Enter } from "../../../kit/design/motion";
import { Split } from "../../../kit/design/split";
import { UndoLine } from "../../../kit/transfers";
import { useStable } from "../../../kit/use-stable";
import { tabVisible } from "../../../kit/visible";
import { IconButton } from "../../../kit/design/ui";
import { viewerFor } from "../../../kit/viewer/registry";
import { useMenu } from "../../../kit/design/menu";
import { item, type MenuItem, suppressContextMenu } from "../../../kit/design/menu-state";
import { nativePath } from "../../../kit/files/model";
import { showFolders } from "../../../kit/files/show";
import { nativeColors } from "../../../kit/design/native";
import { Changes, CommitBox, StageBox, useAllMenu, useChangeMenu } from "./changes";
import { DiffView } from "./diff";
import { Picker } from "../../../kit/files/picker";
import { CommitDetail, CommitTools, History, HistoryField, HistoryTop, WORK } from "./history";
import { split, syncOf } from "./model";
import { HubCommit, HubDetail, HubGet, HubList, HubTools, PlacePicker, RepoList, useBranches } from "./places";
import { AskDialog, Chip, GitProvider, Note, Say, useGit, Waiting, type Ask, type GitView } from "./ui";
import { type Notice, type State, stateSchema, useDesk, useWork } from "./work";
import { t } from "../../../core/shared/words";

/** In the place of a changed file: all of them in one page. No path in a repository begins like that. */
const ALL = "/";
const TABS = [["changes", t("Changes"), "FileDiff"], ["history", t("History"), "History"], ["github", "GitHub", "BookMarked"]] as const;
/** From here on the list and what is picked in it stand side by side. */
const WIDE = 760;

type Place = "repo" | "branch";
/** So many branches are in the menu of a phone's title. */
const FEW = 6;
/** Something to settle came of it. */
const unsettled = ({ text }: Notice) => /충돌|겹칩니다|conflict|overlap/i.test(text);

export function GitPanel({ theme, layout, host, workspaceId, params, revision, tab }: PluginWorkspacePanelProps<z.infer<typeof gitPanelParams>>) {
  const colors = useMemo(() => nativeColors(theme), [theme]), compact = layout.compact;
  const toast = useToast(), workspaceLayout = useWorkspaceLayout(workspaceId);
  const visible = useMemo(() => tabVisible(tab.id, "any"), [tab.id]), shown = useWorkspaceLayout(workspaceId, visible), active = useInFront() && shown;
  const directory = useWorkspace(workspaceId, workspace => workspace.directory);
  const [state, setState] = useTabState(tab, stateSchema, { root: null, tab: "changes", all: true, draft: "" } as State);
  const path = state.root ?? directory, desk = useDesk(`${host.id} ${tab.id}`, state), { drafts, notice, busy } = desk;
  const { query, status, refresh, act, cancel, latest, setNotice } = useWork(host.id, desk, path, useAwake() && active);
  const update = (patch: Partial<State>) => setState(desk.state = { ...desk.state, ...patch });
  const [width, setWidth] = useState(0), wide = width >= WIDE, { box: panel, measure, covered: keyboard, open: typing } = useKeyboard(active);
  const menus = useMenu(theme, compact), [ask, setAsk] = useState<Ask | null>(null), [picker, setPicker] = useState<Place | null>(null);
  const [find, setFind] = useState<string | null>(null), toTop = useRef<() => void>(null), [file, setFile] = useState<string | null>(null), [commit, setCommit] = useState<GitCommit | typeof WORK | null>(null), [repo, setRepo] = useState<string | null>(null), [hubCommit, setHubCommit] = useState<GitCommit | null>(null);
  const openRepo = useStable((next: string, only?: State["tab"]) => {
    if (only && desk.state.tab !== only) return;
    const from = status?.root ?? path ?? "", { tab, draft } = desk.state;
    setFile(null);
    setCommit(null);
    setFind(null);
    if (desk.notice?.error || desk.notice?.undo) setNotice(null);
    if (next !== from) drafts[from] = draft;
    update({ root: next, draft: next === from ? draft : drafts[next] ?? "", tab: tab === "github" ? "history" : tab });
  });
  /** A message that was committed is no draft any more, whatever the user looks at by now. */
  const dropDraft = (root: string, text: string) => {
    if (drafts[root] === text) delete drafts[root];
    if (desk.state.draft === text) update({ draft: "" });
  };
  /** The message of a commit that was taken back is there again, unless another was begun. */
  const undone = useStable(({ root, draft = "", taken }: Pick<Notice, "root" | "draft" | "taken">) => {
    if (taken) dropDraft(root, taken);
    else if (root !== status?.root) drafts[root] ||= draft;
    else if (!desk.state.draft && !drafts[root]) update({ draft });
  });
  const rewrite = useStable(async (hash: string) => {
    const root = status!.root, result = await act({ type: "uncommit", hash }, root);
    if (!result) return;
    undone({ root, draft: result.draft });
    setCommit(null);
    update({ tab: "changes" });
  });
  useEffect(() => {
    if (!params.path || desk.state.revision === revision) return;
    openRepo(params.path);
    update({ revision, ...params.show && { tab: params.show } });
  }, [revision, params.path]);

  const conflicts = !!status?.changes.some(change => change.conflict);

  const reload = useStable((): Promise<unknown> => status?.remotes.length && !busy ? act({ type: "fetch" }) : refresh());
  const replaceRemote = async (root: string) => {
    if (!await act({ type: "fetch" }, root)) return;
    const now = await latest(root);
    if (!now?.upstream) return;
    const { hash, behind } = now.upstream;
    if (!behind) return void act({ type: "push" }, root);
    setAsk({ title: t("Force push"), danger: true, label: t("Force push##2"), run: () => void act({ type: "push", replace: hash }, root),
      text: t("{0} {0|commit|commits} only on remote will be lost.", behind) });
  };

  const detail = state.tab === "changes" ? file : state.tab === "history" ? commit : repo;
  /** A commit over the repository on GitHub it is of. */
  const inner = state.tab === "github" && repo ? hubCommit : null;
  const closeDetail = () => state.tab === "changes" ? setFile(null) : state.tab === "history" ? setCommit(null) : inner ? setHubCommit(null) : setRepo(null);
  const claimBack = useAndroidBack(active, () => {
    if (!visible(workspaceLayout.get())) return false;
    if (ask) return setAsk(null);
    if (picker) return setPicker(null);
    if (detail && (!wide || inner)) return closeDetail();
    if (find !== null) return setFind(null);
    if (compact && state.tab !== "changes") return setTab("changes");
    if (workspaceLayout.get().explorer.visible) return workspaceLayout.explorer.hide();
    return false;
  });

  // What covers the list has the keys meanwhile, for the way back.
  /** Each time something is opened its page begins at the top, with its bars. */
  const opened = useMemo(() => String(Math.random()), [detail, inner]), visit = useMemo(() => String(Math.random()), [repo]);
  const covered = !wide && !!detail, paged = compact && !wide, keys = useListKeys({ count: 0, at: -1, open() {}, onKey: key => key === "Escape" && (covered || !!inner) && (closeDetail(), true) });
  useEffect(() => { if ((covered || inner) && !compact) keys.focus(); }, [covered, inner]);

  /** Of files in conflict all have to be settled, so there it also goes back to those before it. */
  const settle = useStable(async ({ path, conflict }: GitChange, action: GitAction) => {
    const { changes } = status!, at = changes.findIndex(change => change.path === path), left = changes.filter(change => change.path !== path && (!conflict || change.conflict));
    const next = left.find(change => changes.indexOf(change) > at) ?? (conflict ? left[0] : undefined), result = await act(action);
    if (result && !result.failed && !wide) setFile(file => file === path ? next?.path ?? null : file);
  });
  const openMenu = useStable<Parameters<GitView["menu"]>, void>(menus.open);
  const copy = useStable((text: string) => void copyText(text).then(() => toast.show(t("Copied"), { variant: "success" }), error => toast.error(friendlyError(error))));
  const openFile = useStable((name: string) => {
    const { root } = status!, path = nativePath(`${root}/${name}`, !/^\/(?!\/)/.test(root)), viewer = viewerFor(extensionOf(name))?.id;
    // On a phone the way back from a viewer leads to the tab beside the chat it was opened from.
    const beside = workspaceLayout.get().panes.some(({ kind, activeTabId }) => kind === "explorer" && activeTabId === tab.id);
    try { workspaceLayout.open(viewer ? { panelId: viewer, params: { path, folderTab: beside ? tab.id : undefined } } : { panelId: FILE_PANEL, params: { path } }); }
    catch (error) { toast.error(friendlyError(error)); }
  });
  const openFolder = useStable((name: string) => {
    try { showFolders(workspaceLayout, [status!.root, name].filter(Boolean).join("/")); } catch (error) { toast.error(friendlyError(error)); }
  });
  const setTab = (tab: State["tab"]) => {
    if (tab === state.tab) return toTop.current?.();
    setFind(null);
    update({ tab });
  };
  // Every row reads this. It stays the same while the status asked every moment does, so that none is drawn again.
  const view = useMemo<GitView>(() => ({ host: host.id, theme, colors, compact, wide, status, busy, act, settle, ask: setAsk, rewrite, openRepo, menu: openMenu, copy, openFile, openFolder, reload }),
    [host.id, theme, colors, compact, wide, status, busy, act, settle, rewrite, openRepo, openMenu, copy, openFile, openFolder, reload]);

  let list: ReactNode, side: ReactNode = null, over: ReactNode = null, box: ReactNode = null;
  const { changes = [] } = status ?? {}, selected = changes.find(change => change.path === file);
  if (state.tab === "github") {
    list = <HubList selected={repo} select={name => { setHubCommit(null); setRepo(name); }} />;
    side = inner ? <HubCommit name={repo!} commit={inner} back={closeDetail} /> : repo ? <HubDetail key={repo} name={repo} visit={visit} select={setHubCommit} /> : wide ? <Note text={t("Select a repository to view commits and details")} /> : null;
  } else if (!status) list = path && query.isSuccess ? <NoRepository path={path} /> : <Between><Waiting query={query} /></Between>;
  else if (state.tab === "changes") {
    box = <CommitBox key={status.root} draft={state.draft || drafts[status.root] || ""} saveDraft={draft => { delete drafts[status.root]; update({ draft }); }} dropDraft={text => dropDraft(status.root, text)} />;
    list = <Changes key={status.root} selected={file} select={change => setFile(change?.path ?? null)} top={!compact && box} />;
    side = wide || file ? <WorkDiff path={file === ALL ? undefined : file ?? undefined} from={selected?.from} /> : null;
  } else {
    over = <HistoryTop all={state.all} setAll={all => update({ all })} text={find} setText={setFind} />;
    list = <History key={status.root} all={state.all} text={find ?? ""} selected={commit === WORK ? WORK : commit?.hash ?? null} select={setCommit} />;
    if (!compact) list = <>{over}{list}</>;
    side = commit === WORK ? <WorkDiff /> : commit ? <CommitDetail commit={commit} /> : wide ? <Note text={t("Select a commit to view changes")} /> : null;
  }
  const whole = state.tab === "changes" ? file === ALL : state.tab === "history" && commit === WORK;
  const title = whole ? t("Uncommitted changes") : state.tab === "changes" ? selected?.path ?? file : state.tab === "history" ? (commit as GitCommit | null)?.hash.slice(0, 7) : inner ? t("Commit {0}", inner.hash.slice(0, 7)) : repo;
  const from = selected?.from, place = state.tab === "github" ? repo ?? "" : file ?? "", nth = state.tab === "changes" && selected ? changes.indexOf(selected) : -1;
  // A file taken out of git but still there is in the list twice, one after the other or not.
  const step = (label: string, icon: string, next?: GitChange) => <IconButton theme={theme} compact icon={icon} label={label} disabled={!next} onPress={() => setFile(next!.path)} />;
  const said = notice && <NoticeBar notice={notice} busy={busy} settled={!conflicts || !unsettled(notice)} close={() => setNotice(null)} cancel={id => void cancel({ id }).catch(() => {})}
    replaceRemote={() => void replaceRemote(notice.root)} carry={action => void act(action, notice.root, true)} undone={() => undone(notice)} />;
  /** Alone on a phone's page a file has its menu as buttons below it. Those of a conflict stay there. */
  const alone = paged && state.tab === "changes" && selected, settling = alone && alone.conflict;

  return <GitProvider value={view}>
    <View ref={panel} style={{ flex: 1, backgroundColor: blockColors(colors).ground, paddingBottom: keyboard }} {...suppressContextMenu} onTouchStart={claimBack}
      onLayout={({ nativeEvent: { layout } }) => { if (layout.width >= 1) setWidth(layout.width); measure(); }}>
      <View ref={keys.ref} style={{ flex: 1 }}><Enter at={!paged || !covered ? "list" : inner ? "commit" : "detail"} depth={covered ? inner ? 2 : 1 : 0}>
        <View style={covered ? { display: "none" } : { flex: 1 }}>
          <Floating theme={theme} compact={paged} list={[path, state.tab, state.all, find].join("\n")} still={typing} up={toTop}
            title={compact && <PhoneTop tab={state.tab} pick={setPicker} readAll={() => setFile(ALL)} find={find === null ? () => setFind("") : undefined} name={status?.name ?? (query.isSuccess ? t("Open repo") : path?.split(/[\\/]/).filter(Boolean).pop() ?? "Git")} />}
            field={compact && over && find !== null && <HistoryField text={find} setText={setFind} />}
            head={compact ? over : <Top tab={state.tab} setTab={setTab} pick={setPicker} fetching={query.isFetching && !busy} refresh={() => void (state.tab === "github" ? refresh() : reload())} />}
            lines={<>{!covered && said}{compact && box}</>}
            // Where the thumb is, as the ways through the folders are in the tab beside this one. The keyboard needs the room.
            foot={compact && !typing && <ActionBar theme={theme} actions={TABS.map(([id, label, icon]) => ({ icon, label: id === "changes" && status?.total ? `${label} ${status.total > 999 ? "999+" : status.total}` : label, on: id === state.tab, onPress: () => setTab(id) }))} />}>
            {width > 0 && (wide ? <Split key={state.tab} theme={theme} id={"git-" + state.tab} first={state.tab === "history" ? Math.round(width * 0.46) : 340} right={side}
              left={<View style={{ flex: 1, borderRightWidth: 1, borderColor: colors.border }}>{list}</View>} /> : <View style={{ flex: 1 }}>{list}</View>)}
          </Floating>
        </View>
        {covered && <>
          <Floating theme={theme} compact={paged} list={opened} lines={said} foot={alone && !settling ? <FileBar change={alone} /> : paged && state.tab === "github" && !inner && <HubGet bar name={repo!} />}
            head={compact ? <Header theme={theme} before={<IconButton theme={theme} compact icon="ArrowLeft" label={t("Back to list")} onPress={closeDetail} />}
              title={inner || whole ? title! : state.tab !== "history" ? split(place).name : t("Commit {0}", title)}
              detail={state.tab === "history" || whole ? undefined : inner ? split(repo!).name : [from ? `${from} →` : split(place).folder, nth >= 0 && changes.length > 1 && t("{1} of {0}", changes.length, nth + 1)].filter(Boolean).join(" · ") || undefined}>
              {nth >= 0 && changes.length > 1 && <>
                {step(t("Previous file"), "ArrowUp", changes.slice(0, nth).reverse().find(({ path }) => path !== file))}
                {step(t("Next file"), "ArrowDown", changes.slice(nth + 1).find(({ path }) => path !== file))}
              </>}
              {state.tab === "history" && commit && commit !== WORK && <CommitTools commit={commit} />}
              {inner && <HubTools name={repo!} commit={inner} />}
            </Header> : <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingRight: 12, minHeight: 36 }}>
              <Pressable accessibilityRole="button" accessibilityLabel={t("Back to list")} onPress={closeDetail} style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "stretch", paddingHorizontal: 12 }}>
                <Icon name="ArrowLeft" size={18} color={colors.foreground} />
                <Say bold>{t("List")}</Say>
              </Pressable>
              <Say muted lines={1} ellipsizeMode="head" style={{ flex: 1, textAlign: "right" }}>{title}</Say>
            </View>}>
            {side}
          </Floating>
          {settling && <FileBar change={alone} />}
        </>}
      </Enter></View>
      {menus.view}
      {picker && <PlacePicker first={picker} close={() => setPicker(null)} />}
      {ask && (ask.folder ? <Picker theme={theme} host={host.id} compact={layout.compact} title={ask.title} label={ask.label} start={ask.folder.start} making={ask.folder.name}
        close={() => setAsk(null)} onFolder={ask.run} /> : <AskDialog ask={ask} close={() => setAsk(null)} />)}
    </View>
  </GitProvider>;
}

function WorkDiff({ path, from }: { path?: string; from?: string }) {
  const { status: now, compact, wide } = useGit(), status = now!, changeMenu = useChangeMenu();
  // Reads again when the list of changes moves, not on every look at it.
  const version = status.changes.map(change => change.path + change.index + change.work + (change.at ?? "")).join("\n") + status.head;
  const alone = compact && !wide ? status.changes.find(item => item.path === path) : undefined;
  return <DiffView key={status.root + "\n" + (path ?? "")} path={path} from={from} version={version} stage={alone && !alone.conflict && <StageBox change={alone} />} fileMenu={alone ? alone.conflict ? () => changeMenu(alone).slice(1) : undefined : file => {
      const change = status.changes.find(item => item.path === file.path);
      return change ? changeMenu(change) : [];
    }} />;
}
/** What can be done with the file that is alone on a phone's page. A conflict has three buttons of its own, and leaves the rest in the menu. */
function FileBar({ change }: { change: GitChange }) {
  const { theme, busy } = useGit(), groups = useChangeMenu()(change);
  return <ActionBar theme={theme} actions={(change.conflict ? groups[0] : groups.flat()).map(({ id, icon, label, short = label, onSelect }) =>
    ({ icon, label: short, tone: id === "discard" ? "danger" : undefined, disabled: busy && id !== "open" && id !== "copy", onPress: onSelect }))} />;
}

function NoRepository({ path }: { path: string }) {
  const { compact, act, openRepo, busy } = useGit();
  return <RepoList intro={<View style={{ margin: blockOf(compact).edge, marginBottom: 0, padding: compact ? 14 : 12, gap: compact ? 12 : 8 }}>
      <View style={{ gap: 4 }}>
        <Say bold size="name">{t("This folder isn't a Git repository yet")}</Say>
        <Say muted lines={2} size="small">{path}</Say>
      </View>
      <View style={{ flexDirection: "row" }}><Chip icon="GitBranchPlus" tone={compact ? "accent" : undefined} label={t("Initialize Git here")} disabled={busy} onPress={() => void act({ type: "init" }, path).then(result => { if (result?.path) openRepo(result.path); })} /></View>
    </View>} />;
}

const branchOf = ({ branch, head }: GitStatus) => ({ icon: branch ? "GitBranch" : "MapPin", label: branch ?? t("Viewing {0}", head?.slice(0, 7)) });

/** The top of a phone's page, as that of the folder tab: where one is and how it stands, which is pressed to go elsewhere. */
function PhoneTop({ tab, name, pick, readAll, find }: { tab: State["tab"]; name: string; pick(what: Place): void; readAll(): void; /** Not there while the search is. */ find?(): void }) {
  const { status, theme, busy, act, menu, openFolder } = useGit(), everything = useAllMenu(), { branches, go, make } = useBranches();
  if (tab === "github") return <Header theme={theme} title="GitHub" />;
  if (!status) return <Header theme={theme} title={name} titleName={t("{0}, choose repository", name)} onTitle={() => pick("repo")} />;
  const { icon, label } = branchOf(status), { text, next } = syncOf(status), { web, upstream } = status, many = (count?: number) => count ? t("{0} {0|item|items}", count) : undefined;
  const more: MenuItem[][] = [next ? [{ ...item("pull", t("Pull"), "ArrowDown", () => void act({ type: "pull" })), disabled: busy, note: many(upstream?.behind) },
    { ...item("push", t("Push"), "ArrowUp", () => void act({ type: "push" })), disabled: busy || !status.head, note: many(upstream?.ahead) }] : [],
    [item("folder", t("Show in Folders"), "FolderOpen", () => openFolder("")), ...web ? [item("web", t("View on GitHub"), "ExternalLink", () => void openExternalUrl(web).catch(() => {}))] : []],
    ...tab === "changes" && status.total ? [[item("read-all", t("View all diffs"), "FileDiff", readAll)], ...everything] : []];
  const places: MenuItem[][] = [
    [...branches.slice(0, FEW).map(branch => ({ ...item(branch.name, branch.name, "GitBranch", () => go(branch), branch.current), note: branch.remote ? t("Remote") : undefined })),
      ...branches.length > FEW ? [item("all", t("All {0} branches", branches.length), "Ellipsis", () => pick("branch"))] : []],
    [item("new", t("Create new branch"), "Plus", () => make())],
    [item("repo", t("Other repository"), "FolderGit2", () => pick("repo"))]];
  return <Header theme={theme} title={name} detail={[label, text].filter(Boolean).join(" · ")} detailIcon={icon} titleName={t("Repository {0}, branch {1}, {2}. Switch branch or repository", name, label, text)} onTitle={event => menu(t("Move"), event, places)}>
    {tab === "history" && find && <IconButton theme={theme} compact icon="Search" label={t("Search commits")} onPress={find} />}
    <Chip plain icon="EllipsisVertical" name={t("Repository menu")} onPress={event => menu(name, event, more)} />
  </Header>;
}

function Top({ tab, setTab, pick, refresh, fetching }: {
  tab: State["tab"]; setTab(tab: State["tab"]): void; pick(what: Place): void; refresh(): void; fetching: boolean;
}) {
  const { status, theme, busy, act } = useGit();
  const button = { theme, compact: false }, { ahead, behind } = status?.upstream ?? {};
  return <View style={{ paddingTop: 4, paddingHorizontal: 6, gap: 2, paddingBottom: 4 }}>
    <View style={{ ...line, gap: 2 }}>
      <View style={{ ...line, flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexShrink: 1 }}><TextButton {...button} strong more label={status?.name ?? t("Open repo")} name={t("Switch repository")} onPress={() => pick("repo")} /></View>
        {status && <View style={{ maxWidth: "56%" }}><TextButton {...button} more {...branchOf(status)} name={t("Switch branch")} onPress={() => pick("branch")} /></View>}
      </View>
      {!!status?.remotes.length && status.branch && <>
        <TextButton {...button} icon="ArrowDown" label={t("Pull")} count={behind} tone={behind ? "accent" : undefined} disabled={busy} onPress={() => void act({ type: "pull" })} />
        <TextButton {...button} icon="ArrowUp" label={t("Push")} count={ahead} tone={ahead ? "accent" : undefined} disabled={busy || !status.head} onPress={() => void act({ type: "push" })} />
      </>}
      <Chip plain icon="RotateCw" name={t("Refresh")} busy={fetching} disabled={busy} onPress={refresh} />
    </View>
    <View style={{ flexDirection: "row" }}>
      <Segments theme={theme} value={tab} onChange={setTab} options={TABS.map(([id, label]) => ({ id, label, count: id === "changes" ? status?.total : undefined }))} />
    </View>
  </View>;
}

/** Results leave by themselves. Problems stay until they are read, as does what can be dropped now, and what is to be settled until it is. */
function NoticeBar({ notice, busy, settled, close, cancel, replaceRemote, carry, undone }: {
  notice: Notice; busy: boolean; settled: boolean; close(): void; cancel(id: string): void; replaceRemote(): void; carry(failed: GitAction): void; undone(): void;
}) {
  const { colors, theme, compact, act } = useGit(), { text, root, error, job, undo, aside, failed } = notice, conflict = unsettled(notice);
  // Taking changes out of the stash has nothing to put aside first: it would only take those out again. And with a merge that is to be ended the merge would go.
  const rejected = !!failed && text.includes(REJECTED()), overlaps = !!failed && failed.type !== "unstash" && failed.type !== "abort" && text.includes(IN_THE_WAY());
  const back = !!undo && (() => void act({ type: "undo", token: undo }, root).then(result => { if (result) undone(); }));
  if (!busy && !error && settled && !aside) return <UndoLine key={undo ?? text} theme={theme} text={text} undo={back} gone={close} />;
  return <View accessibilityLiveRegion="polite" style={{ marginHorizontal: blockOf(true).edge, marginBottom: 8, borderRadius: blockOf(true).outer, padding: 12, gap: 8, ...compact ? { ...lifted, backgroundColor: raised(colors) } : { backgroundColor: blockColors(colors).rest } }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {busy ? <ActivityIndicator size="small" color={ink(colors)} /> : <Icon name={error ? "CircleAlert" : conflict ? "TriangleAlert" : "CircleCheck"} size={16} color={error ? colors.statusDanger : conflict ? colors.statusWarning : colors.statusSuccess} />}
      <Say selectable tall style={{ flex: 1 }}>{busy ? text || t("Working…") : text}</Say>
      {busy && job ? <Chip label={t("Cancel")} onPress={() => cancel(job)} /> : null}
      {!busy && back ? <Chip icon="Undo2" label={t("Revert")} onPress={back} /> : null}
      {!busy && <Chip plain={compact} icon="X" name={t("Dismiss")} onPress={close} />}
    </View>
    {!busy && (rejected || overlaps || aside) ? <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 6 }}>
      {rejected ? <>
        <Chip label={t("Force push…")} tone="danger" onPress={replaceRemote} />
        <Chip icon="ArrowDown" label={t("Pull")} tone="accent" onPress={() => void act({ type: "pull" }, root)} />
      </> : aside ? <Chip icon="Trash2" label={t("Drop stash")} onPress={() => void act({ type: "drop", hash: aside }, root)} /> : <Chip icon="Archive" label={t("Stash changes and continue")} tone="accent" onPress={() => carry(failed!)} />}
    </View> : null}
  </View>;
}
