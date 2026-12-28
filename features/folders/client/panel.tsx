import { FILE_PANEL, openExternalUrl, type PluginWorkspacePanelProps, useActionHandler, useActionScope, useRpc, useWorkspace, useWorkspaceLayout } from "../../../host/client";
import { copyText, Icon, ScrollView, useToast } from "../../../host/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { type GestureResponderEvent, Keyboard, Platform, Text, type TextInput, View } from "react-native";
import type { z } from "zod";
import { Enter } from "../../../kit/design/motion";
import { extensionOf } from "../../../core/shared/file-types";
import { canPreview, downloadsRpc, type FolderEntry, type folderPanelParams, isServerPath, openLocalRpc, shortcutRpc, THIS_PC } from "../../../core/shared/folders";
import { useAndroidBack } from "../../../kit/back";
import { useEscape } from "../../../kit/escape";
import { ActionBar, blockColors, blockOf, HEAD, ink, ListBar, ListRow, Pills, SortButtons, TOUCH, type } from "../../../kit/design/look";
import { SearchBox } from "../../../kit/design/search";
import { RecentSearches, useRecent } from "../../../kit/recent";
import { Between, Floating } from "../../../kit/design/float";
import { useListKeys } from "../../../kit/list-keys";
import { PickBar, PickHeader } from "../../../kit/design/picking";
import { friendlyError, isTransportError, withRetry } from "../../../kit/rpc-retry";
import { TransferBar, UndoLine, useTransfers } from "../../../kit/transfers";
import { Empty, ErrorView, IconButton, LoadingView } from "../../../kit/design/ui";
import { canShare } from "../../../kit/inside/share";
import { useToChat } from "../../../kit/to-chat";
import { useInFront } from "../../../kit/inside/swipe-guard";
import { useStable } from "../../../kit/use-stable";
import { tabVisible } from "../../../kit/visible";
import { type FileAction, useFileActions } from "../../../kit/file-actions";
import { viewerFor } from "../../../kit/viewer/registry";
import { focusElsewhere, holdsKeys } from "../../../kit/web";
import { type DialogAction, FileDialog, PickedList } from "./actions";
import { Explorer, useWidth } from "./explorer";
import { Home } from "./home";
import { useMenu } from "../../../kit/design/menu";
import { item, type MenuItem, suppressContextMenu, under } from "../../../kit/design/menu-state";
import { breadcrumbSegments, columnCount, displayPath, FILE_MANAGER_NAMES, isAbsolutePath, isWithin, nativePath, normalizePath, parentOf, relativeTo, type Sort, SORT_LABELS, SORTS, THIS_PC_LABEL, type FolderRow, VIEW_ICONS, VIEW_NAMES, VIEWS, withinAny } from "../../../kit/files/model";
import { nativeColors } from "../../../kit/design/native";
import { readEditor, readHostAccess } from "../../../kit/files/open-target";
import { FOLDER_PANEL } from "../../../kit/files/show";
import { Breadcrumbs, horizontal, NavButton, Press, ToolbarButton } from "../../../kit/files/parts";
import { Picker } from "../../../kit/files/picker";
import { MoreMatches, SearchStatus, SearchTerms } from "../../../kit/files/search";
import { useOpenProject } from "./open-project";
import { NO_PICKS, spotOf, useFolder } from "./use-folder";
import { usePicks } from "./use-picks";
import { useWords } from "./use-words";
import { t } from "../../../core/shared/words";

/** The folder of what is talked about in the chat beside it: one press away from wherever one went. */
const PROJECT = { icon: "FolderOpenDot", label: t("Project") };
/** What a menu offers. Lines that do not apply are false. */
type Lines = (MenuItem | false | null)[];
const nameOf = (path: string) => path.split("/").pop() || path;

export function FoldersPanel({ theme, layout: { compact }, host: { id: host }, workspaceId, params, revision, tab, openScreen }:
  PluginWorkspacePanelProps<z.infer<typeof folderPanelParams>>) {
  const colors = useMemo(() => nativeColors(theme), [theme]), size = type(theme, compact), paint = blockColors(colors);
  const toast = useToast(), queryClient = useQueryClient();
  const downloads = useRpc(downloadsRpc), openLocal = useRpc(openLocalRpc), shortcut = useRpc(shortcutRpc);
  const fileActions = useFileActions();
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const workspace = useWorkspace(workspaceId, ({ directory, projectId }) => ({ directory, projectId }));
  const workspaceDirectory = workspace ? normalizePath(workspace.directory) : undefined;
  const folder = useFolder({ host, workspaceId, tab, params, revision, workspaceDirectory });
  const { state, now, update, root, view, sort, descending, rows, listing, refreshing, home, desktop, platform, windows,
    query, setQuery, selected, setSelected, openRoot, goBack, goForward, forget } = folder;
  const pins = state.pins ?? [], spots = state.back ?? [], recent = useRecent(host);
  const visible = tabVisible(tab.id), onScreen = useWorkspaceLayout(workspaceId, visible);
  const { picks, setPicks, picked, pickedPaths, picking, carrying, setStarted, isSelected, setPicked, pick, release, unpick, batch, dropped, setDropped } = usePicks(folder);
  const { typed, pathMode, searching, waitingQuery, searches, setSearchFocused, finding, setFinding, searchShown, find, typing, suggesting, rememberSearch, stepsToSearch,
    search, matches, matchRows } = useWords(folder, { host, compact, recent, hidden: !onScreen });
  const openProject = useOpenProject(host), { chat, attach } = useToChat(workspaceId, paths => {
    release(paths);
    if (compact) workspaceLayout.explorer.hide();
  });
  const fail = (error: unknown) => toast.error(friendlyError(error));

  const [dialog, showDialog] = useState<DialogAction | null>(null);
  const [picker, showPicker] = useState<{ mode: "copy" | "move"; entries: FolderEntry[] } | null>(null);
  const [listingPicks, showPicks] = useState(false);
  // Paseo gives the keys back to what had them before a window came. That is to be the list, and not the button that opened it.
  const fromList = <T,>(show: (value: T) => void) => (value: T) => { if (!compact) keys.focus(); show(value); };
  const setDialog = fromList(showDialog), setPicker = fromList(showPicker), setListingPicks = fromList(showPicks);
  // This PC and a server list drives and shares. Nothing can be made or changed there.
  const virtual = root === THIS_PC || isServerPath(root);
  const claimBack = useAndroidBack(onScreen, () => {
    // A mounted explorer may be hidden behind another tab or a full-screen viewer.
    const layoutState = workspaceLayout.get();
    if (!visible(layoutState)) return false;
    if (dialog) return setDialog(null);
    if (picker) return setPicker(null);
    if (listingPicks) return setListingPicks(false);
    if (picking) return unpick();
    if (query || compact && finding) { setFinding(false); return setQuery(""); }
    if (spots.length) goBack();
    else if (layoutState.explorer.visible) workspaceLayout.explorer.hide();
    else return false;
  });

  /** `plain` keeps the system file panel available from the context menu. */
  const openFile = async (path: string, beside = false, plain = false) => {
    const request = ++now.navigation;
    try {
      if (!plain && windows && /\.lnk$/i.test(path)) {
        const target = await shortcut({ path });
        if (request !== now.navigation) return;
        if (target.directory) return openRoot(target.path);
        path = target.path;
      }
      const viewer = plain ? undefined : viewerFor(extensionOf(path))?.id,
        panelId = !viewer || viewer === "photo" && !windows ? FILE_PANEL : viewer;
      workspaceLayout.open({ panelId, params: { path: nativePath(path, windows),
        ...(Platform.OS === "android" && panelId !== FILE_PANEL ? { folderTab: tab.id, chat } : {}),
        ...(panelId === "photo" ? { sort: sort + (descending ? " desc" : "") } : {}) } },
      beside ? { placement: { type: "beside" } } : undefined);
    } catch (error) { if (request === now.navigation) fail(error); }
  };

  const togglePick = (entry: FolderEntry) => {
    if (pickedPaths.has(entry.path)) return setPicked(current => current.filter(one => one.path !== entry.path));
    rememberSearch();
    pick([entry]);
  };
  /** What was picked before a finger was pulled over more of them: whatever it leaves again goes back to that. */
  const before = useRef<FolderEntry[]>([]);
  const onSpan = useStable((entries: FolderEntry[]) => { setPicked(() => before.current); pick(entries); });
  // Rows get handlers that never change, so that one is drawn again only when its own content does.
  const onRowPress = useStable(({ entry, place, where }: FolderRow) => {
    // The keys go on from here. The row itself may go with its folder.
    if (!compact) { keys.focus(); setSelected(entry.path); }
    if (picking && !place) return togglePick(entry);
    Keyboard.dismiss();
    setSelected(entry.path);
    // Back comes back to the results of a search as they were.
    if (where !== undefined) rememberSearch();
    if (entry.kind === "file") void openFile(entry.path);
    else void openRoot(entry.path, { query: waitingQuery });
  });
  const onRowMenu = useStable(({ entry, place }: FolderRow, pageX: number, pageY: number) => {
    if (!compact) setSelected(entry.path);
    // Held on a phone it is picked, as everywhere in Android. What can be done with it stands along the edges then.
    if ((picking || compact) && !place) { before.current = picked; return togglePick(entry); }
    setSelected(entry.path);
    showMenu(entry.name, { pageX, pageY }, entryMenu(entry));
  });
  /** Out of the search too, also where that is the folder which is open already. */
  const goTo = (path: Parameters<typeof openRoot>[0]) => { setFinding(false); void openRoot(path); };
  const submitPath = () => {
    if (!pathMode) return rememberSearch();
    if (/\.lnk$/i.test(typed)) { setQuery(""); void openFile(typed); }
    else goTo(typed);
  };

  const copy = (text: string) => void copyText(text).then(() => toast.show(t("Copied"), { variant: "success" }), fail);
  // The workspace's own folder, and any folder around it, stays where it is. Windows does not care for upper and lower case.
  const plainCase = (path: string) => windows ? path.toLowerCase() : path;
  const changeable = ({ path }: FolderEntry) => !workspaceDirectory || !isWithin(plainCase(workspaceDirectory), plainCase(path));
  const removable = (entry: FolderEntry) => changeable(entry) && /^[a-z]:\/.+/i.test(entry.path);

  const act = ({ short, run }: FileAction, files: string[]) => {
    if (!files.length) return toast.error(t("Only files can be attached to {0}", short));
    run(files, host, page => {
      if (compact) workspaceLayout.explorer.hide();
      openScreen({ screenId: page });
    });
  };

  const transfers = useTransfers(host);
  /** Copies or moves in the background. What was picked is on its way, so the picking is over. */
  const put = (mode: "copy" | "move", entries: FolderEntry[], to: string) => {
    const paths = entries.map(entry => entry.path);
    release(paths);
    recent.remember({ places: to });
    void transfers.send(mode, paths, to).then(result => {
      if (result === "done") { if (mode === "move") forget(paths); }
      // Nobody should have to pick everything again because the disk was full.
      else if (result === "refused" || mode === "copy") setPicks(after => after.entries.length ? after : picks);
    });
  };
  const { open: showMenu, shown: menu, view: menuView } = useMenu(theme, compact, () => { if (!compact) keys.focus(); });
  const projectItem = (path: string) => item("project", t("Open as project"), "FolderOpenDot", () => {
    if (openProject.isPending) return;
    toast.show(t("Opening project"));
    openProject.mutate(path);
  });
  const gitItem = (path: string) => item("git", t("Open in Git"), "GitBranch", () => {
    try { workspaceLayout.open({ panelId: "git", params: { path } }); } catch (error) { fail(error); }
  });
  /** "Open in <editor>" for a folder, or null when this app cannot open editors on the host. */
  const editorItem = (path: string) => {
    const editor = readEditor(host, workspace?.projectId ?? null);
    return editor && item("editor", t("Open in {0}", editor.label), "ExternalLink", () =>
      void (editor.url ? openExternalUrl(editor.url(path)) : openLocal({ editorId: editor.id, path: nativePath(path, windows) })).catch(fail));
  };
  const recentItems = (icon: string) => state.recent.map(path => item(path, displayPath(path, home, windows), icon, () => openRoot(path)));

  // Paseo's read-only file actions in its order and groups, plus what this plugin does.
  /** What is done with one of them now and then, and what is known of it. */
  const moreOf = (entry: FolderEntry): Lines[] => {
    const { path, name } = entry, isFolder = entry.kind === "directory", viewer = isFolder ? undefined : viewerFor(extensionOf(path)), pinned = pins.includes(path);
    const project = isFolder && !isServerPath(path) && projectItem(path);
    const openers: Lines = isFolder ? [
      editorItem(path),
      gitItem(path),
      item("pin", pinned ? t("Remove from Quick access") : t("Pin to Quick access"), pinned ? "PinOff" : "Pin", () => {
        update({ pins: pinned ? pins.filter(pin => pin !== path) : [path, ...pins] });
        // A phone has them on another page.
        if (compact) toast.show(pinned ? t("Removed from This PC") : t("Pinned to This PC"));
      }),
    ] : [
      !!viewer && item("plain", t("Open in Paseo viewer"), "FileSearch", () => openFile(path, false, true)),
    ];
    if (searching && name) openers.unshift(item("where", t("Open containing folder"), "FolderSearch", () => { rememberSearch(); void openRoot(parentOf(path), { show: path }); }));
    const reference: Lines = [
      { ...item("copy", t("Copy path"), "Copy", () => copy(nativePath(path, windows))), action: name ? "folders.path" : undefined },
      // Of what is in the folder itself that is no more than its name.
      searching && !!name && item("copy-relative", t("Copy relative path"), "Copy", () => copy(nativePath(relativeTo(path, root), windows))),
      readHostAccess(host).kind === "local" && item("reveal", t("Show in {0}", FILE_MANAGER_NAMES[platform ?? ""] ?? t("file manager")), "FolderOpen",
        () => void openLocal({ editorId: "finder", path: nativePath(path, windows) }).catch(fail)),
    ];
    // The path above the list names folders without saying what else is known of them.
    if (!name || virtual && !searching) return [[project, ...openers], reference];
    if (windows && viewer?.id === "archive") openers.unshift(item("archive", t("View archive · Extract"), "FileArchive", () => openFile(path)));
    return [[project, !isFolder && canShare() && item("share", t("Share"), "Share2", () => void transfers.share(path)), windows && !isFolder && canPreview(name) && ask("preview", t("Preview"), "Eye", entry), ...openers], [...reference, ask("properties", t("Properties"), "Info", entry)]];
  };
  const ask = (kind: DialogAction["kind"], label: string, icon: string, entry: FolderEntry) => item(kind, label, icon, () => setDialog({ kind, entries: [entry] }));
  /** All of it, beside a pointer. A phone has it along the edges once the entry is picked. */
  const entryMenu = (entry: FolderEntry): Lines[] => {
    const { path, name } = entry, isFolder = entry.kind === "directory", own = windows && changeable(entry), more = moreOf(entry);
    if (!name || virtual && !searching) return more;
    return [
      [{ ...item("open", t("Open"), isFolder ? "FolderOpen" : "ExternalLink", () => isFolder ? openRoot(path) : openFile(path)), keys: "Enter" }, !isFolder && item("side", t("Open to the side"), "ArrowRightToLine", () => openFile(path, true))],
      [
        windows && item("copy-to", t("Copy to folder"), "CopyPlus", () => setPicker({ mode: "copy", entries: [entry] })),
        own && item("move-to", t("Move to folder"), "FolderInput", () => setPicker({ mode: "move", entries: [entry] })),
        own && { ...ask("rename", t("Rename"), "PencilLine", entry), action: "folders.rename" },
        item("chat", t("Attach to AI chat"), "MessageSquarePlus", () => attach.mutate([path])),
        ...isFolder ? [] : fileActions.map(action => item(action.label, action.label, action.icon, () => act(action, [path]))),
      ],
      [item("pick", t("Select multiple"), "ListChecks", () => togglePick(entry)), ...more[0]],
      more[1],
      // Away from what is pressed often.
      [windows && removable(entry) && { ...ask("recycle", t("Delete · Move to Recycle Bin"), "Trash2", entry), danger: true, action: "folders.delete" }],
    ];
  };

  const canPaste = windows && !!listing.data && !virtual;
  const newFolder = item("create", t("New folder"), "FolderPlus", () =>
    setDialog({ kind: "create", entries: [itself(root)] }));
  const onRecent = (event: GestureResponderEvent) =>
    showMenu(t("Recent folders"), under(event), [state.recent.length ? recentItems("Folder") : [item("none", t("No recent folders"), "History", () => {})]]);
  /** A folder that is not in a list, as the one that is open. */
  const itself = (path: string) => ({ name: "", path, kind: "directory" as const, size: 0, modifiedAt: 0 });
  const hiddenLabel = state.showHidden ? t("Hide hidden files") : t("Show hidden files"), toggleHidden = () => update({ showHidden: !state.showHidden });
  // What a phone has no room for: here all that can be done, and under the folder's name where to go.
  const onFolderActions = (event: GestureResponderEvent) => { const at = under(event); showMenu(t("Folder menu"), at, [
    compact && root !== THIS_PC ? [item("pick", t("Select"), "ListChecks", () => setStarted(true)), item("views", t("View"), "LayoutGrid", () => showMenu(t("View"), at, [views])), canPaste && newFolder] : [canPaste && newFolder],
    [item("hidden", hiddenLabel, state.showHidden ? "EyeOff" : "Eye", toggleHidden), !compact && { ...item("refresh", t("Refresh"), "RotateCw", () => void refresh()), action: "folders.refresh" }], ...(virtual ? [] : entryMenu(itself(root)))]); };
  const segments = useMemo(() => isAbsolutePath(root) || root === THIS_PC ? breadcrumbSegments(root, home, windows) : [], [root, home, windows]);
  const onPlaceMenu = (path: string, pageX: number, pageY: number) => path !== THIS_PC && !isServerPath(path) && showMenu(nameOf(path), { pageX, pageY }, entryMenu(itself(path)));
  /** What is in it, over a phone's list. */
  const inside = useMemo(() => {
    const entries = listing.data?.entries ?? [], folders = entries.filter(({ kind }) => kind === "directory").length, files = entries.length - folders;
    return virtual ? t("{0} {0|item|items}", entries.length) : [folders && t("{0} {0|folder|folders}##2", folders.toLocaleString()), files && t("{0} {0|file|files}##2", files.toLocaleString())].filter(Boolean).join(" · ");
  }, [listing.data, virtual]);
  const isRoot = (path?: string | null) => !!path && plainCase(path) === plainCase(root);
  /** What else can be done with what is picked. Done with the only one, the picking is over: held, a phone has no other menu of it. */
  const onPicked = (event: GestureResponderEvent) => showMenu(t("Selected items"), under(event), [
    [!searchShown && item("find", t("Search to add more"), "Search", () => setFinding(true)), picked.length > 0 && item("elsewhere", t("Add from another folder"), "FolderOpen", () => openRoot(computer)), picked.length > 1 && item("picked", t("View {0} selected", picked.length), "ListChecks", () => setListingPicks(true))],
    ...picked.length === 1 ? moreOf(picked[0]).map((lines, i) => i ? lines : lines.map(line => line && { ...line, onSelect: () => { release([picked[0].path]); line.onSelect(); } })) : []]);
  const selectSort = useStable((field: Sort) => update({ sort: field, descending: field === sort ? !descending : field === "modified" || field === "size" }));
  const turn = () => update({ descending: !descending });
  const onOrder = (event: GestureResponderEvent) => showMenu(t("Sort"), under(event), [SORTS.map(id => item(id, id === "modified" ? t("Date") : SORT_LABELS[id], "ArrowDownUp", () => id !== sort && selectSort(id), id === sort))]);
  const views = VIEWS.map(id => item(id, VIEW_NAMES[id], VIEW_ICONS[id], () => update({ look: id }), id === view));
  /** Looks for the same words somewhere else. */
  const onSearchPlace = (event: GestureResponderEvent) => {
    const at = under(event);
    const place = (path: string, label: string, icon: string) => item(path, label, icon, () => openRoot(path, { query: typed }));
    const near = [!!desktop && place(desktop, t("Desktop"), "Monitor"),
      ...recent.of("places").filter(path => path !== root && path !== desktop).slice(0, 3).map(path => place(path, nameOf(path), "History"))];
    const above = segments.filter(({ path }) => path !== THIS_PC).reverse()
      .map(({ path, label }) => place(path, label, "Folder"));
    // One folder can be all of these. It is offered once, and the one searched now is not.
    const seen = new Set([root]), once = (lines: Lines) => lines.filter(line => line && !seen.has(line.id) && seen.add(line.id));
    const show = (computer: MenuItem[]) => showMenu(t("Change search location"), at, [near, above, computer].map(once));
    if (!windows) return show([]);
    void queryClient.fetchQuery({ ...folder.listingQuery(THIS_PC, true, "name"), staleTime: 60_000 }).then(({ entries }) =>
      show(entries.map(({ path, name }) => place(path, name, path.startsWith("//") ? "Network" : "HardDrive"))), () => show([]));
  };
  /** Of a search that finds nothing: in all of the drive or share this folder is in, and from there in another one. */
  const wider = () => {
    const top = segments.find(({ path }) => path !== THIS_PC && !isServerPath(path));
    if (top && !isRoot(top.path)) return { label: t("Search all of {0}", top.label), onPress: () => openRoot(top.path, { query: typed }) };
    return windows && { label: t("Search other drives"), onPress: () => openRoot(THIS_PC, { query: typed }) };
  };
  const refresh = async (throwOnError = false) => {
    if (searching) search.again();
    await Promise.all(["folder-thumb", "folders"].map(name => queryClient.invalidateQueries({ queryKey: [name, host] }, { throwOnError })));
  };
  // Files change while the user is elsewhere, as by the AI in the chat. What is behind another tab stays as it was drawn.
  const inSight = useInFront() && onScreen, away = useRef(false);
  useEffect(() => {
    if (inSight && away.current) for (const name of ["folder-thumb", "folders"]) void queryClient.refetchQueries({ queryKey: [name, host], type: "active", stale: true });
    away.current = !inSight;
  }, [inSight]);
  // Only a pull of the finger shows its sign, not every look at the folder. A list that could not be read again says so.
  const [pulled, setPulled] = useState(false);
  const onRefresh = useStable(() => { setPulled(true); void refresh(true).catch(fail).finally(() => setPulled(false)); });
  const pull = useMemo(() => compact ? { refreshing: pulled, onRefresh } : undefined, [compact, pulled, onRefresh]);

  // Each place has a list of its own, which opens where it was left.
  const place = [host, root, now.searched].join("|"), wide = useWidth();
  const explorer = (items: FolderRow[], footer?: ReactElement, empty?: ReactElement) => <Explorer key={place} scroll={place} wide={wide} footer={footer} empty={empty} pull={pull} compact={compact} reveal={searching ? null : folder.reveal} onReveal={folder.onReveal} view={view}
    colors={colors} host={host} windows={windows} rows={items} cursor={compact ? null : selected} picking={picking} isSelected={isSelected} sort={sort} descending={descending} selectSort={selectSort}
    onPress={onRowPress} onMenu={onRowMenu} onSpan={onSpan} />;
  const body = () => {
    if (pathMode) return <Between><ListRow theme={theme} compact={compact} onPress={submitPath} icon={<Icon name="FolderInput" size={compact ? 22 : 16} color={colors.foregroundMuted} />}
      title={typed} lines={2} end={<Text style={{ fontSize: size.small, color: colors.foregroundMuted }}>{t("Open folder")}</Text>} /></Between>;
    if (searching) {
      if (matches?.length) return explorer(matchRows, <MoreMatches search={search} colors={colors} />);
      if (matches) return <Between><Empty theme={theme} icon="SearchX" title={search.data!.left ? t("Not found in folders searched so far") : t("No matching files")} actions={[wider(), { label: t("Search again"), onPress: search.again }]} /></Between>;
      if (search.error) return <Between><ErrorView theme={theme} message={friendlyError(search.error)} onRetry={search.retry} /></Between>;
      return <Between><LoadingView theme={theme} list compact={compact} label={t("Starting search")} /></Between>;
    }
    if (listing.isError && !(listing.data && isTransportError(listing.error))) return <Between><ErrorView theme={theme} message={friendlyError(listing.error)} onRetry={listing.refetch}
      actions={[!!workspaceDirectory && workspaceDirectory !== root && { label: t("Go back"), onPress: () => openRoot(workspaceDirectory) }]} /></Between>;
    if (compact && root === THIS_PC) return <Home colors={colors} home={home} pull={pull} open={path => openRoot(path, { query: waitingQuery })} groups={[
      [t("Quick access"), [workspaceDirectory && { path: workspaceDirectory, label: PROJECT.label, icon: PROJECT.icon }, desktop && { path: desktop, label: t("Desktop"), icon: "Monitor" }, downloadsPath && { path: downloadsPath, label: t("Downloads"), icon: "Download" },
        ...pins.map(path => ({ path, label: nameOf(path), icon: "Pin", onMenu: ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => onPlaceMenu(path, pageX, pageY) }))].filter(place => !!place)],
      [t("Storage"), rows.map(({ entry: { path, name }, place }) => ({ path, label: name, icon: place === "network" ? "Network" : "HardDrive", detail: "", onMenu: ({ nativeEvent: { pageX, pageY } }) => showMenu(name, { pageX, pageY }, entryMenu(itself(path))) }))],
      [t("Recent folders"), state.recent.filter(path => path !== THIS_PC && !isServerPath(path)).slice(0, 6).map(path => ({ path, label: nameOf(path), icon: "Folder" }))]]} />;
    if (!listing.data) return <Between><LoadingView theme={theme} list compact={compact} label={t("Loading files")} /></Between>;
    if (rows.length) return explorer(rows);
    const empty = <Empty theme={theme} icon="FolderOpen" title={state.showHidden ? t("No files") : t("No files to show")}
      actions={[!state.showHidden && { label: hiddenLabel, onPress: toggleHidden }, canPaste && { label: newFolder.label, onPress: newFolder.onSelect }]} />;
    // An empty list can be pulled down as any other.
    return compact ? explorer(rows, undefined, empty) : empty;
  };

  const tool = (icon: string | null, label: string, onPress: (event: GestureResponderEvent) => unknown, disabled = false) =>
    <ToolbarButton key={label} icon={icon} label={label} colors={colors} onPress={onPress} disabled={disabled} />;

  const parent = listing.data?.parent ?? null, title = segments[segments.length - 1]?.label ?? nameOf(root);
  // With a pointer and keys one goes on from the folder that was left.
  const goUp = () => parent && openRoot(parent, compact ? {} : { show: root });
  // Asked once, to show when it is the folder that is open.
  const downloadsPath = useQuery({ queryKey: ["folders-downloads", host], queryFn: () => withRetry(() => downloads({})), staleTime: Infinity, gcTime: Infinity, retry: false }).data;
  // The keys of a computer. What changes files is with Paseo's own shortcuts, where the user can give it other keys.
  const lines = compact || pathMode ? [] : searching ? matches?.length ? matchRows : [] : rows, at = selected === null ? -1 : lines.findIndex(({ entry }) => entry.path === selected), line = at < 0 ? undefined : lines[at];
  const keys = useListKeys({ count: menu ? 0 : lines.length, at, across: () => columnCount(view, wide.current), open: index => onRowPress(lines[index]),
    move: (index, shift) => {
      const { entry } = lines[index];
      setSelected(entry.path);
      if (!shift || !line || line.place) return;
      const way = lines.slice(Math.min(at, index), Math.max(at, index) + 1).map(row => row.entry), over = new Set(way.map(({ path }) => path));
      if (![...over].every(path => pickedPaths.has(path))) return pick(way);
      // Back over what was picked, it is let go again.
      over.delete(entry.path);
      setPicked(current => current.filter(({ path }) => !over.has(path)));
    },
    onKey: key => {
      if (key === "Backspace") void goUp();
      else if (key === "Ctrl+a" && lines.length) choosing.all();
      else if (key === " " && line && !line.place) togglePick(line.entry);
      else return false;
      return true;
    } });
  const panel = useRef<View>(null);
  useEscape(!compact, () => {
    if (!holdsKeys(panel.current) || !picked.length && !query) return false;
    if (picked.length) unpick(); else setQuery("");
  });
  useActionScope(FOLDER_PANEL);
  const searchBox = useRef<TextInput>(null);
  // The chat beside this tab is typed in, and a sheet there has a search of its own.
  const meant = (run: () => void) => () => menu || focusElsewhere(panel.current) ? { handled: false as const } : run();
  useActionHandler("folders.find", meant(() => searchBox.current?.focus()), { enabled: !compact });
  useActionHandler("folders.refresh", meant(() => void refresh()), { enabled: !compact });
  const onChosen = (kind: "rename" | "recycle", may: (entry: FolderEntry) => boolean) => () => {
    const entries = kind === "recycle" && picking ? batch() : line && !line.place ? [line.entry] : [];
    // Elsewhere, as in a box that is typed in, the key is not meant for a file.
    if (menu || !keys.focused() || !windows || virtual && !searching || !entries.length || !entries.every(may)) return { handled: false as const };
    setDialog({ kind, entries });
  };
  /** Where the keys go on when the row they were at is gone: at the next one, or the last. */
  const beside = (gone: string[]) => {
    const lost = withinAny(gone), stays = (row: FolderRow) => !lost(row.entry.path);
    return at < 0 ? null : (lines.slice(at).find(stays) ?? lines.slice(0, at).reverse().find(stays))?.entry.path ?? null;
  };
  useActionHandler("folders.rename", onChosen("rename", changeable), { enabled: !compact });
  useActionHandler("folders.path", () => line && !menu && keys.focused() ? copy(nativePath(line.entry.path, windows)) : { handled: false }, { enabled: !compact });
  useActionHandler("folders.delete", onChosen("recycle", removable), { enabled: !compact });
  const goDownloads = () => goTo(downloadsPath ?? downloads({})), computer = windows ? THIS_PC : "/";
  /** The ways through the folders: along the lower edge of a phone, whose own way back is enough, and in the first two rows of a computer. */
  const steps = [
    { icon: "ArrowUp", label: t("Up"), onPress: () => void goUp(), disabled: parent === null },
    { ...PROJECT, name: t("Current project folder"), onPress: () => workspaceDirectory && goTo(workspaceDirectory), disabled: !workspaceDirectory, on: isRoot(workspaceDirectory) },
    { icon: "Monitor", label: t("Desktop"), onPress: () => desktop && goTo(desktop), disabled: !desktop, on: isRoot(desktop) },
    { icon: "Download", label: t("Downloads"), onPress: goDownloads, on: isRoot(downloadsPath) },
    { icon: "HardDrive", label: windows ? THIS_PC_LABEL : t("Root (/)"), onPress: () => goTo(computer), disabled: platform === undefined, on: isRoot(computer) },
  ];
  const searchField = <SearchBox theme={theme} compact={compact} value={query} label={t("Search or path")} hint={root === THIS_PC ? t("Search or path") : t("Search")} autoFocus={compact && finding && !query} onChangeText={find} onSubmit={submitPath} onFocused={setSearchFocused} onClose={compact ? () => setFinding(false) : undefined}
    field={searchBox} onDown={compact ? undefined : keys.focus} action={compact ? undefined : "folders.find"} />;
  const choosing = { theme, count: picked.length, clear: unpick, all: () => pick((searching ? matchRows : rows).filter(row => !row.place).map(row => row.entry)) };
  const order = <SortButtons theme={theme} compact={compact} label={sort === "modified" ? t("Date") : SORT_LABELS[sort]} down={descending} onPress={onOrder} onTurn={turn} />;
  const heading = compact && (picking ? <PickHeader {...choosing} from={title}>
      {picked.length === 1 && windows && changeable(picked[0]) && <IconButton theme={theme} compact icon="PencilLine" label={t("Rename")} onPress={() => setDialog({ kind: "rename", entries: picked })} />}
      <IconButton theme={theme} compact icon="EllipsisVertical" label={t("Selected items menu")} onPress={onPicked} />
    </PickHeader> : !searchShown && <View style={{ ...horizontal, gap: 8, minHeight: HEAD, paddingHorizontal: blockOf(true).edge }}>
      <Breadcrumbs compact root={root} home={home} windows={windows} colors={colors} onOpen={path => path !== root && void openRoot(path)} />
      <Pills theme={theme}>
        <IconButton theme={theme} compact icon="Search" label={t("Search")} onPress={() => setFinding(true)} />
        <IconButton theme={theme} compact icon="EllipsisVertical" label={t("Folder menu")} onPress={onFolderActions} />
      </Pills>
    </View>);
  const top = compact ? suggesting && <RecentSearches theme={theme} searches={searches} onPress={find} /> : <>
    <View style={{ ...horizontal, height: 36, flexShrink: 0, paddingHorizontal: blockOf(compact).edge }}>
      {tool("ArrowLeft", t("Back"), () => goBack(), !spots.length)}{tool("ArrowRight", t("Forward"), () => goForward(), !state.forward?.length)}{tool(steps[0].icon, steps[0].label, steps[0].onPress, steps[0].disabled)}
      <View style={{ flex: 1, minWidth: 0 }}>{segments.length > 0 && <Breadcrumbs root={root} home={home} windows={windows} colors={colors} onOpen={path => path !== root && void openRoot(path)} onMenu={onPlaceMenu} />}</View>
      {tool(refreshing ? null : "EllipsisVertical", t("Folder menu"), onFolderActions)}
    </View>
    <View style={{ ...horizontal, paddingHorizontal: blockOf(compact).edge }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: 6 }}>
        {steps.slice(1).map(({ icon, label, onPress, disabled }) =>
          <NavButton key={label} icon={icon} label={label} colors={colors} onPress={onPress} disabled={disabled} />)}
        {pins.map(path => <NavButton key={path} icon="Pin" label={nameOf(path)} colors={colors} onPress={() => void openRoot(path)} onMenu={(x, y) => onPlaceMenu(path, x, y)} />)}
      </ScrollView>
      {tool("History", t("Recent folders"), onRecent)}
      {tool(newFolder.icon, newFolder.label, newFolder.onSelect, !canPaste)}
    </View>
    <View style={{ ...horizontal, paddingHorizontal: blockOf(compact).edge, paddingTop: 6, gap: 6 }}>
      {searchField}
      {/* The heads of a table sort it. The other views have none. */}
      {view !== "details" && order}
      <View style={{ flexDirection: "row" }}>{views.map(({ id, label, icon, on, onSelect }) => <ToolbarButton key={id} icon={icon} label={label} on={on} colors={colors} onPress={onSelect} />)}</View>
    </View>
    {suggesting && <RecentSearches theme={theme} searches={searches} onPress={setQuery} />}
  </>;
  const status = searching && <SearchStatus search={search} colors={colors} compact={compact} place={displayPath(root, home, windows).split(/[\\/]/).filter(Boolean).pop()} onPlace={onSearchPlace}>{compact && order}</SearchStatus>;
  const sortRow = compact && root !== THIS_PC && (status || <ListBar theme={theme} text={inside}>{order}</ListBar>);
  // What is still being read comes in once it is there.
  const shown = pathMode || searching || listing.data || listing.isError || root === THIS_PC ? root : "", way = useRef({ root, steps: spots.length, back: false });
  if (way.current.root !== root) way.current = { root, steps: spots.length, back: spots.length < way.current.steps || isWithin(way.current.root, root) };
  const head = <>
    {top}
    {sortRow}
    {!!waitingQuery && <Text style={{ paddingHorizontal: 12, paddingVertical: 8, fontSize: size.text, color: ink(colors) }}>{t("‘{0}’ · Tap a drive or server to search", waitingQuery)}</Text>}
    {!compact && stepsToSearch > 0 && !query && <Press label={t("Back to search results")} onPress={() => goBack(stepsToSearch)} tint={paint.over}
      style={{ ...horizontal, gap: 8, minHeight: TOUCH, marginHorizontal: blockOf(compact).edge, marginVertical: 4, paddingHorizontal: 14, borderRadius: blockOf(compact).outer, backgroundColor: paint.rest }}>
      <Icon name="Undo2" size={16} color={ink(colors)} />
      <Text numberOfLines={1} style={{ flex: 1, fontSize: size.text, fontWeight: "600", color: ink(colors) }}>{t("Back to results for ‘{0}’", spotOf(spots[spots.length - stepsToSearch]).query)}</Text>
    </Press>}
    {!compact && status}
    {searching && <SearchTerms search={search} colors={colors} />}
  </>;
  const said = <>
    <TransferBar theme={theme} transfers={transfers} here={root} open={path => void openRoot(path)} />
    {dropped && !picking && !carrying && <UndoLine key={dropped.entries[0].path} theme={theme} text={t("Deselected {0} {0|item|items}", dropped.entries.length)} undo={() => { setPicks(dropped); setDropped(null); }} gone={() => setDropped(null)} />}
  </>, foot = <Enter up at={picking ? "picked" : carrying ? "carried" : "steps"}>
    {picking ? <PickBar {...choosing} compact={compact} onCount={() => setListingPicks(true)}
      actions={[
        ...(windows ? [
          { icon: "CopyPlus", label: t("Copy"), onPress: () => setPicker({ mode: "copy", entries: batch() }) },
          { icon: "FolderInput", label: t("Move"), onPress: () => setPicker({ mode: "move", entries: batch() }), disabled: !picked.every(changeable) },
        ] : []),
        ...fileActions.map(action => ({ icon: action.icon, label: action.short, onPress: () => {
          // No folder goes along, so one of its own files cannot be left to it.
          const files = picked.filter(entry => entry.kind === "file").map(entry => entry.path);
          act(action, files);
          if (files.length) setPicked(() => []);
        } })),
        { icon: "MessageSquarePlus", label: t("Attach to AI"), onPress: () => attach.mutate(batch().map(entry => entry.path)), disabled: attach.isPending },
        ...(windows ? [{ icon: "Trash2", label: t("Delete"), tone: "danger" as const, disabled: !picked.every(removable),
          onPress: () => setDialog({ kind: "recycle", entries: batch() }) }] : []),
      ]} /> :
    carrying ? <ActionBar theme={theme} compact={compact} text={t("{0} selected", picked.length)} onText={() => setListingPicks(true)} actions={[]}
      side={[
        { icon: "X", label: t("Clear##2"), onPress: unpick },
        { icon: "FolderInput", label: t("Move"), name: t("Move here"), onPress: () => put("move", batch(), root), disabled: !canPaste || !picked.every(changeable) },
        { icon: "ClipboardPaste", label: t("Copy"), name: t("Copy here"), tone: "accent", onPress: () => put("copy", batch(), root), disabled: !canPaste },
      ]} /> : null}
    {/* While words are typed the keyboard leaves little room. */}
    {compact && !picking && !typing && <ActionBar theme={theme} actions={steps} />}
    </Enter>;
  return <View ref={panel} style={{ flex: 1, backgroundColor: paint.ground }} {...suppressContextMenu} onTouchStart={claimBack}>
    <Floating theme={theme} compact={compact} list={[place, view].join("|")} still={picking || !!carrying || typing || suggesting} title={heading} field={compact && searchShown && searchField} head={head} lines={said} foot={foot}>
      <View ref={keys.ref} style={{ flex: 1, minHeight: 0 }}><Enter at={shown} back={way.current.back}>{body()}</Enter></View>
    </Floating>
    {dialog && <FileDialog action={dialog} theme={theme} compact={compact} host={host} close={() => setDialog(null)}
      open={() => { setDialog(null); void openFile(dialog.entries[0].path); }} failed={() => void refresh()}
      changed={(message, gone, made) => {
        forget(gone, made);
        // Renaming or deleting something on the way does not lose what is being carried.
        release(gone);
        setSelected(made ?? (compact ? null : beside(gone)));
        setDialog(null);
        void refresh();
        toast.show(message, { variant: "success" });
        // A folder made while carrying files is where they go.
        if (carrying && made && dialog.kind === "create") void openRoot(made);
      }} />}
    {picker && <Picker theme={theme} host={host} compact={compact} project={workspaceDirectory} near={virtual ? undefined : root} pins={pins} title={picker.mode === "copy" ? t("Copy {0} {0|item|items} to?", picker.entries.length) : t("Move {0} {0|item|items} to?", picker.entries.length)}
      label={picker.mode === "copy" ? t("Copy here") : t("Move here")} close={() => setPicker(null)} onFolder={to => put(picker.mode, picker.entries, to)} />}
    {listingPicks && picked.length > 0 && <PickedList theme={theme} entries={picked} close={() => setListingPicks(false)}
      drop={path => {
        setPicks(picked.length > 1 ? { ...picks, entries: picked.filter(entry => entry.path !== path) } : NO_PICKS);
        if (picked.length === 1) setListingPicks(false);
      }} />}
    {menuView}
  </View>;
}
