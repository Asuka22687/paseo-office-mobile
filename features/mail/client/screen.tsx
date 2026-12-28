import { useAndroidBack, useBackHistory } from "../../../kit/back";
import { deferred, Empty } from "../../../kit/design/ui";
import type { PluginTheme } from "../../../host/contract";
import type { PageProps } from "../../../kit/pages";
import { OPEN_MS, placesLeft } from "../../../kit/left";
import { forgetScroll, useKeptScroll } from "../../../kit/files/scroll";
import { useRpc } from "../../../host/client";
import { FlatList, Icon, useToast } from "../../../host/ui";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { Enter } from "../../../kit/design/motion";
import { Page } from "../../../kit/design/page";
import { Pressable } from "../../../kit/design/press";
import { type MailListItem, type ReplyMode, mailListRpc, mailSyncRpc } from "../shared";
import { useMenu } from "../../../kit/design/menu";
import { contextMenuProps, item as entry, type Pressed } from "../../../kit/design/menu-state";
import { useSearch } from "../../../kit/design/search";
import { RecentSearches, useRecent } from "../../../kit/recent";
import { blockColors, blockOf, BlockRow, corner, Fab, ink, ListBar, ListHead, ListRow, rowPlace, SwipeRow, TextButton, type, veil } from "../../../kit/design/look";
import { ArrangeNote, DeleteForever, MoveTo, useArrange } from "./arrange";
import { FolderColumn, type FolderRef, FolderPane, INBOX, folderIcon } from "./folders";
import { goOn, mailId, sending, unfinished, useGivenFiles } from "./handoff";
import { MailReader, type OpenedFile, replyActions } from "./reader";
import { useUnread } from "./unread";
import { centeredRow, IconButton, Initial, KEPT, LoadingView, MailError, mailKeys, messageRows, type PageParam, refreshMail, rowAt, rowHeights, rowPlaces, shortDate, withDays } from "./ui";
import { Between, Float } from "../../../kit/design/float";
import { useListKeys } from "../../../kit/list-keys";
import { cursorRow } from "../../../kit/web";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { Split } from "../../../kit/design/split";
import { useStable } from "../../../kit/use-stable";
import { t } from "../../../core/shared/words";

const MailCompose = deferred(async () => (await import("./compose")).MailCompose);
const MailFileScreen = deferred(async () => (await import("./file-screen")).MailFileScreen);
const PAGE_SIZE = 50;
const lists = placesLeft<{ folder: FolderRef; typed: string; unreadOnly: boolean }>(), opened = placesLeft<{ selected: string; file: OpenedFile | null }>(OPEN_MS);

export function MailScreen(props: PageProps) {
  const { theme, layout, host, hidden } = props;
  const colors = theme.colors;
  const compact = layout.compact;
  const toast = useToast();
  const queryClient = useQueryClient();
  const listMail = useRpc(mailListRpc);
  const sync = useRpc(mailSyncRpc);

  const [left] = useState(() => ({ list: lists.of(host.id), open: opened.of(host.id) }));
  const [folder, setFolder] = useState<FolderRef>(left.list?.folder ?? INBOX);
  const [selected, setSelected] = useState<string | null>(left.open?.selected ?? null);
  const [compose, setCompose] = useState(() => unfinished(host.id));
  const search = useSearch(left.list?.typed), typed = search.text, [query, setQuery] = useState(typed.trim());
  const [unreadOnly, setUnreadOnly] = useState(left.list?.unreadOnly ?? false);
  lists.useKept(host.id, useMemo(() => ({ folder, typed, unreadOnly }), [folder, typed, unreadOnly]));
  const arrange = useArrange(host.id), recent = useRecent(host.id), searches = recent.of("mail");
  /** Picked messages, or null while a tap opens one. They stay while the folder or the search changes. */
  const [picks, setPicks] = useState<MailListItem[] | null>(null);
  /** What a dialog is asking about. */
  const [asking, setAsking] = useState<{ what: "move" | "forever"; items: MailListItem[] } | null>(null);

  // Searching starts shortly after typing stops, and is over as soon as nothing is typed.
  useEffect(() => {
    if (hidden || query === typed.trim()) return;
    if (!typed.trim()) return setQuery("");
    const timer = setTimeout(() => setQuery(typed.trim()), 400);
    return () => clearTimeout(timer);
  }, [hidden, query, typed]);

  const listKey = mailKeys.list(host.id, folder.id, query, unreadOnly, folder.storeId);
  const list = useInfiniteQuery({
    queryKey: listKey,
    enabled: !hidden,
    initialPageParam: { offset: 0, limit: PAGE_SIZE } as PageParam,
    queryFn: ({ pageParam }) =>
      withRetry(() => listMail({ folderId: folder.id || undefined, storeId: folder.storeId || undefined, query: query || undefined, unreadOnly, ...pageParam }),
        { attempts: 3, timeoutMs: 45_000 }),
    // As large as the page before, which is larger once the pages were read again.
    getNextPageParam: (last, _pages, { offset, limit }) => {
      const loaded = offset + last.items.length;
      return loaded < last.total && last.items.length > 0 ? { offset: loaded, limit } : undefined;
    },
    ...KEPT,
  });
  const scroll = JSON.stringify(listKey);
  useState(() => { if (!list.data) forgetScroll(scroll); });
  const kept = useKeptScroll(scroll), holding = useRef<((row: number) => void) | undefined>(undefined), before = useRef<MailListItem[]>([]);
  const listed = useMemo(() => messageRows(list.data?.pages), [list.data]);
  const total = list.data?.pages[0]?.total ?? 0;
  const rows = useMemo(() => compact && !query ? withDays(listed) : listed, [compact, query, listed]), heights = rowHeights(theme, compact);
  // The same number as beside Mail in the sidebar.
  const unread = useUnread(host.id, compact && !hidden && folder.kind === "inbox");

  // What was read leaves the unread list. The place it had says what comes next.
  const reading = useRef<{ item?: MailListItem; index: number }>({ index: -1 });
  const at = selected ? listed.findIndex(item => item.id === selected) : -1;
  if (at >= 0) reading.current = { item: listed[at], index: at };
  else if (!selected || reading.current.item?.id !== selected) reading.current = { index: -1 };
  const { index } = reading.current;
  const newer = listed[index - 1]?.id, older = index < 0 ? undefined : listed[at < 0 ? index : index + 1]?.id;
  /** The end is told once: when the list is being read again, the rest is asked for after that. */
  const atEnd = useRef(false);
  const more = () => {
    atEnd.current = list.isFetching && !list.isFetchingNextPage;
    if (list.hasNextPage && !list.isFetching && !list.isFetchNextPageError) void list.fetchNextPage();
  };
  const nearEnd = index >= 0 && index >= listed.length - 5;
  useEffect(() => {
    if ((nearEnd || atEnd.current) && !hidden) more();
  }, [nearEnd, hidden, list.hasNextPage, list.isFetching, list.isFetchNextPageError]);

  const toggle = useCallback((item: MailListItem) => setPicks(current => {
    const rest = (current ?? []).filter(other => other.id !== item.id);
    return current && rest.length < current.length ? rest : [...rest, item];
  }), []);
  /** Held, a message is picked, and all that the finger is pulled over then. */
  const hold = useStable((item: MailListItem) => { before.current = picks ?? []; toggle(item); holding.current?.(rows.indexOf(item)); });
  const leave = (gone: MailListItem[]) => {
    const left = picks?.filter(pick => !gone.some(item => item.id === pick.id));
    setPicks(left?.length ? left : null);
    if (gone.some(item => item.id === selected)) setSelected(null);
  };
  const remove = (items: MailListItem[]) => {
    if (folder.kind === "deleted") return setAsking({ what: "forever", items });
    leave(items);
    arrange.run("delete", items);
  };
  const mark = (items: MailListItem[], action: "read" | "unread") => {
    if (items === picks) setPicks(null);
    arrange.run(action, items);
  };
  const answer = (id: string, mode: ReplyMode) => setCompose({ source: { id, mode }, key: Date.now() });
  /** What was closed comes back, and the line that could throw it away goes. */
  const reopen = (id: string) => {
    arrange.dismiss();
    setCompose(goOn(host.id, id));
  };
  /** What a button of the reader does with its message, which may have left the list. One function for good, or typing in the search would draw the message again. */
  const act = useStable((action: ReplyMode | "goOn" | "unread" | "delete" | "move") => {
    const items = [listed[at] ?? reading.current.item ?? { id: selected! } as MailListItem];
    if (action === "delete") remove(items);
    else if (action === "move") setAsking({ what: "move", items });
    else if (action === "unread") {
      mark(items, "unread");
      setSelected(null);
      toast.show(t("Marked as unread"));
    } else if (action === "goOn") {
      // It is another draft once its form is closed.
      setSelected(null);
      reopen(selected!);
    } else answer(selected!, action);
  });
  const swipe = useStable((item: MailListItem, action: "read" | "unread" | "delete") => action === "delete" ? remove([item]) : mark([item], action));
  const keys = useListKeys({ count: hidden || compact ? 0 : listed.length, at, open: index => (picks ? toggle : press)(listed[index]), follow: () => !picks });
  /** What a right click offers, for all that are picked if it was on one of them. Nothing of it opens the message, which would mark it as read. */
  const menus = useMenu(theme, compact, () => keys.focus());
  const menu = useStable((item: MailListItem, at: Pressed) => {
    const items = picks?.some(({ id }) => id === item.id) ? picks : [item], one = items.length === 1;
    menus.open(one ? item.subject || t("(No subject)") : t("{0} {0|email|emails}", items.length), at, [
      one && folder.kind !== "drafts" && folder.kind !== "outbox" ? replyActions.map(([mode, icon, label]) => entry(mode, label, icon, () => answer(item.id, mode))) : [],
      [items.some(item => item.unread) ? entry("read", t("Mark as read"), "MailOpen", () => mark(items, "read")) : entry("unread", t("Mark as unread"), "Mail", () => mark(items, "unread")),
        entry("move", t("Move to folder##2"), "FolderInput", () => setAsking({ what: "move", items }))],
      [{ ...entry("delete", t("Delete"), "Trash2", () => remove(items)), danger: true }],
    ]);
  });
  const folderName = folder.name || list.data?.pages[0]?.folder.name || "";

  const refresh = useMutation({
    mutationFn: async () => {
      await sync({});
      // SendAndReceive queues the operation. Allow the local store to catch up.
      await new Promise(resolve => setTimeout(resolve, 1800));
      await refreshMail(queryClient, host.id, "all");
      const { data, error } = queryClient.getQueryState(listKey) ?? {};
      if (data && error) throw error;
    },
    onError: (error) => toast.error(friendlyError(error)),
  });

  const history = useBackHistory<FolderRef>();
  const chooseFolder = useCallback((next: FolderRef) => {
    if (next.id !== folder.id || next.storeId !== folder.storeId) history.push(folder);
    setFolder(next);
    setSelected(null);
  }, [folder, history]);

  const press = useCallback((item: MailListItem) => {
    setSelected(item.id);
    if (query && query !== searches[0]) recent.remember({ mail: query });
  }, [query, searches[0]]);
  const [file, openAttachment] = useState<OpenedFile | null>(left.open?.file ?? null);
  opened.useKept(host.id, useMemo(() => selected ? { selected, file } : undefined, [selected, file]));
  const attachment = file && selected && <MailFileScreen {...props} secret={file.secret} params={{ id: selected, index: String(file.index), name: file.name }} onBack={() => openAttachment(null)} />;
  useGivenFiles(host.id, !hidden, files => {
    if (!files.length) return setCompose(current => current ?? unfinished(host.id));
    openAttachment(null);
    // What is on its way takes no more, and its form closes with it.
    setCompose(current => current && !sending.has(mailId(host.id, current)) ? { ...current, files } : { key: Date.now(), files });
  });
  useAndroidBack(!hidden && !!asking, () => setAsking(null));

  const showRecipient = ["sent", "drafts", "outbox"].includes(folder.kind);
  const button = { theme, compact }, { apart } = blockOf(compact);
  const write = () => {
    if (unfinished(host.id)) toast.show(t("Your draft will return after you send or close this email"));
    setCompose({ key: Date.now() });
  };
  const choosing = picks && { count: picks.length, clear: () => setPicks(null), from: query ? t("Results for ‘{0}’", query) : folderName,
    all: listed.length ? () => setPicks([...picks, ...listed.filter(item => !picks.some(pick => pick.id === item.id))]) : undefined, actions: [
      picks.some(item => item.unread) ? { icon: "MailOpen", label: t("Read"), onPress: () => mark(picks, "read") } : { icon: "Mail", label: t("Unread"), onPress: () => mark(picks, "unread") },
      { icon: "FolderInput", label: t("Move"), onPress: () => setAsking({ what: "move" as const, items: picks }) },
      { icon: "Trash2", label: t("Delete"), tone: "danger" as const, onPress: () => remove(picks) },
    ] };
  const filters = !compact ? <TextButton {...button} label={t("Unread")} on={unreadOnly} onPress={() => setUnreadOnly(value => !value)} /> : (places: () => void) => <ListBar theme={theme} start={<>
    <TextButton theme={theme} label={t("All##2")} on={!unreadOnly} onPress={() => setUnreadOnly(false)} />
    <TextButton theme={theme} label={t("Unread")} count={folder.kind === "inbox" ? unread : 0} on={unreadOnly} onPress={() => setUnreadOnly(true)} />
  </>}>{search.open && <View style={{ flexShrink: 1 }}><TextButton theme={theme} icon={folderIcon(folder.kind)} label={folderName} name={t("Open mailbox")} strong onPress={places} /></View>}</ListBar>;
  const adding = compact && !picks && !search.open && !query;

  const note = <ArrangeNote theme={theme} compact={compact} arrange={arrange} />;
  const messageList = (
    <Page theme={theme} compact={compact} hidden={!!(hidden || attachment || compose || selected)} list={scroll} title={folderName} detail={!compact && total > 0 ? total.toLocaleString() : undefined}
      places={compact && { title: t("Folders"), children: shut => <FolderPane theme={theme} compact hostId={host.id} current={folder} onChoose={next => { chooseFolder(next); shut(); }} />,
        foot: props.leave && (() => <ListRow theme={theme} icon={<Icon name="ArrowLeft" size={22} color={colors.foregroundMuted} />} title={t("Exit Mail")} onPress={props.leave} />) }}
      search={{ ...search, hint: t("Subject, sender"), onSubmit: () => { setQuery(typed.trim()); if (typed.trim()) recent.remember({ mail: typed.trim() }); },
        recent: searches.length > 0 && <RecentSearches theme={theme} searches={searches} onPress={text => { search.set(text); setQuery(text); }} /> }}
      buttons={<>
        {!compact && (refresh.isPending ? <View style={{ width: 30, alignItems: "center" }}><ActivityIndicator size="small" color={colors.foregroundMuted} /></View> :
          <IconButton {...button} icon="RefreshCw" label={t("Refresh")} onPress={() => refresh.mutate()} />)}
        <IconButton {...button} icon="ListChecks" label={picks ? t("Done selecting") : t("Select multiple")} onPress={() => setPicks(picks ? null : [])} />
        {!compact && <IconButton {...button} icon="SquarePen" label={t("New mail")} showLabel tone={compose ? undefined : "accent"} onPress={write} />}
      </>}
      picking={choosing} below={filters} lines={!(compact && selected) && note} foot={adding && <Fab theme={theme} icon="SquarePen" label={t("New mail")} onPress={write} />}
      onBack={() => {
        if (unreadOnly) return setUnreadOnly(false);
        const previous = history.pop();
        if (!previous) return props.backToStart?.() ?? false;
        setFolder(previous);
      }}>
      <View ref={keys.ref} style={{ flex: 1 }}>
        {!list.data ? <Between>
          {list.isError ? <MailError theme={theme} hostId={host.id} error={list.error} onRetry={() => void list.refetch()} /> :
            <LoadingView theme={theme} compact={compact} list label={t("Loading emails from Outlook...")} />}
        </Between> : <Float own={kept} tells={{ part: y => rowAt(rows, heights, y).day, row: y => rowAt(rows, heights, y).index, mark: y => { const item = rows.slice(rowAt(rows, heights, y).index).find(row => typeof row !== "string"); return item ? shortDate(item.received) : ""; },
          pick: (first, last) => { const over = rows.slice(first, last + 1).filter(row => typeof row !== "string"); setPicks([...before.current.filter(item => !over.some(({ id }) => id === item.id)), ...over]); } }}>{float => { holding.current = float.hold; return (
          <FlatList
            key={scroll}
            {...float.list}
            data={rows}
            keyExtractor={item => typeof item === "string" ? item : item.id}
            getItemLayout={rowPlaces(rows, heights, float.top)}
            renderItem={({ item, index }) => typeof item === "string" ? <View style={{ height: heights.head, justifyContent: "flex-end" }}><ListHead theme={theme}>{item}</ListHead></View> : (
              <MessageRow theme={theme} compact={compact} item={item} height={heights.row} last={typeof (rows[index + 1] ?? "") === "string"} selected={!compact && item === listed[keys.at]} showRecipient={showRecipient} grouped={rows !== listed}
                picked={picks ? picks.some(pick => pick.id === item.id) : undefined} onPress={picks ? toggle : press} onHold={hold} onSwipe={swipe} onMenu={compact ? undefined : menu} />
            )}
            onEndReached={() => { if (!hidden && !(compact && (selected || compose))) more(); }}
            onEndReachedThreshold={0.5}
            refreshing={refresh.isPending || list.isRefetching && !list.isFetchingNextPage}
            onRefresh={() => { if (!refresh.isPending) refresh.mutate(); }}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ flexGrow: 1, paddingTop: float.top, paddingBottom: float.bottom + apart }}
            ListEmptyComponent={<Empty theme={theme} icon={query ? "SearchX" : "MailOpen"} title={query ? t("No search results") : unreadOnly ? t("No unread emails") : t("No emails")}
              actions={[query ? { label: t("End search"), onPress: search.end } : unreadOnly && { label: t("Show all"), onPress: () => setUnreadOnly(false) }]} />}
            ListFooterComponent={
              list.isFetchingNextPage ? <ActivityIndicator style={{ padding: 16 }} color={colors.foregroundMuted} /> :
                list.isFetchNextPageError ? <IconButton theme={theme} compact showLabel icon="RefreshCw" label={t("Couldn't load more · Retry")} onPress={() => void list.fetchNextPage()} /> : null
            }
          />); }}</Float>}
      </View>
    </Page>
  );
  const dialog = asking && !hidden && (asking.what === "forever" ?
    <DeleteForever theme={theme} count={asking.items.length} close={() => setAsking(null)} confirm={() => {
      leave(asking.items);
      arrange.run("delete", asking.items, undefined, true);
    }} /> :
    <MoveTo theme={theme} hostId={host.id} compact={compact} count={asking.items.length} current={folder} close={() => setAsking(null)} choose={to => {
      leave(asking.items);
      arrange.run("move", asking.items, to);
    }} />);

  // What can be done with a draft is known once it is here.
  const reader = selected && <MailReader key={selected} theme={theme} compact={compact} hostId={host.id} id={selected} item={folder.kind === "drafts" ? undefined : listed[at] ?? reading.current.item}
    hidden={!!(hidden || compose || attachment || asking)} newer={newer} older={older} show={setSelected} act={act} note={compact && note} leave={props.leave} onOpenAttachment={openAttachment} />;
  const composer = compose && <MailCompose key={compose.key} hidden={hidden} theme={theme} compact={compact} hostId={host.id} target={compose} onGoOn={reopen}
    onClose={() => setCompose(current => current?.key === compose.key ? unfinished(host.id) : current)}
    onSaved={id => arrange.tell(t("Saved to Drafts"), id ? { label: t("Discard"), run: () => arrange.run("delete", [{ id }]) } : undefined)} />;
  const covered = (by: unknown) => by ? { display: "none" as const } : { flex: 1 };

  if (compact) {
    return (
      <View style={{ flex: 1, backgroundColor: blockColors(colors).ground }}>
        <Enter at={compose ? "write" + compose.key : attachment ? "file" : selected ?? "list"} depth={compose ? 3 : attachment ? 2 : selected ? 1 : 0}>
          <View style={covered(selected || compose)}>{messageList}</View>
          {reader && <View style={covered(attachment || compose)}>{reader}</View>}
          {attachment || composer}
        </Enter>
        {dialog}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: blockColors(colors).ground }}>
      {attachment}
      {/* The list and the message stay where they were. */}
      <View style={[covered(attachment), { flexDirection: "row" }]}>
        <FolderColumn theme={theme} hostId={host.id} current={folder} onChoose={chooseFolder} />
        <Split theme={theme} id="mail" first={370} left={messageList} right={composer || reader || <Empty theme={theme} icon="Mail" title={t("Select an email to read")} />} />
      </View>
      {dialog}
      {menus.view}
    </View>
  );
}

const MessageRow = memo(function MessageRow({ theme, compact, item, height, last, selected, showRecipient, grouped, picked, onPress, onHold, onSwipe, onMenu }: {
  theme: PluginTheme; compact: boolean; item: MailListItem; height: number; last: boolean; selected: boolean; showRecipient: boolean; grouped: boolean;
  /** Undefined while nothing is being picked. */
  picked?: boolean;
  onPress(item: MailListItem): void; onHold(item: MailListItem): void; onSwipe(item: MailListItem, action: "read" | "unread" | "delete"): void;
  onMenu?(item: MailListItem, at: Pressed): void;
}) {
  const colors = theme.colors, size = type(theme, compact), on = picked ?? selected, muted = on ? colors.foreground : colors.foregroundMuted, tint = ink(colors), place = rowPlace(compact, height);
  const who = showRecipient ? item.to || t("(No recipient)") : item.from || t("(No sender)");
  const mark = (name: string, color = muted) => <Icon name={name} size={compact ? 14 : 12} color={color} />, subject = item.subject || t("(No subject)"), when = shortDate(item.received, grouped ? "under" : undefined);
  // What its marks and its weight tell the eye.
  const told = [item.unread && t("Unread"), who, subject, when, item.hasAttachments && t("Has attachment"), item.importance === 2 && t("Important")].filter(Boolean).join(", ");
  // While some are picked only those have the color. The row that the keys are at is told by a gray one.
  const row = <BlockRow {...cursorRow(selected)} accessibilityLabel={told} accessibilityRole={picked === undefined ? "button" : "checkbox"} aria-checked={picked} aria-selected={selected} onPress={() => onPress(item)} onLongPress={() => onHold(item)}
    {...onMenu && contextMenuProps(event => { event.preventDefault(); onMenu(item, { nativeEvent: event.nativeEvent }); })}
    {...{ colors, compact, on }} line={!last && 66} style={{ paddingVertical: 0, ...compact ? { flexGrow: 1 } : place, /* What a push to the side uncovers must not be seen through it. */ ...!on && { backgroundColor: selected ? blockColors(colors).over : compact ? blockColors(colors).ground : undefined } }}>
    {compact ? <Pressable accessibilityRole="checkbox" accessibilityLabel={t("Select {0}", subject)} aria-checked={!!picked} onPress={() => onHold(item)}
      style={{ alignSelf: "stretch", justifyContent: "center", paddingLeft: 14, marginLeft: -14 }}>
      {picked ? <View style={{ width: 40, height: 40, borderRadius: corner.pill, alignItems: "center", justifyContent: "center", backgroundColor: veil(tint, 0.22) }}><Icon name="Check" size={22} color={tint} /></View> :
        <Initial theme={theme} name={who} />}
    </Pressable> : picked !== undefined && <Icon name={picked ? "CircleCheckBig" : "Circle"} size={18} color={picked ? tint : colors.foregroundMuted} />}
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <View style={{ ...centeredRow, gap: 6 }}>
        {item.unread && <View style={{ width: 7, height: 7, borderRadius: corner.pill, backgroundColor: tint }} />}
        <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: size.name, fontWeight: item.unread ? "700" : "400" }}>{who}</Text>
        <Text style={{ color: muted, fontSize: size.small }}>{when}</Text>
      </View>
      <View style={{ ...centeredRow, gap: 5 }}>
        {item.kind.startsWith("IPM.Schedule.Meeting") && mark("CalendarDays")}
        <Text numberOfLines={1} style={{ flex: 1, color: item.unread ? colors.foreground : muted, fontSize: size.text, fontWeight: item.unread ? "600" : "400" }}>{subject}</Text>
        {item.importance === 2 && mark("CircleAlert", colors.statusWarning)}
        {item.hasAttachments && mark("Paperclip")}
      </View>
      {!!item.preview && <Text numberOfLines={1} style={{ color: muted, fontSize: size.small }}>{item.preview}</Text>}
    </View>
  </BlockRow>;
  const turn = item.unread ? "read" : "unread";
  return !compact ? row : <SwipeRow theme={theme} style={place} disabled={picked !== undefined} right={{ icon: item.unread ? "MailOpen" : "Mail", label: item.unread ? t("Read") : t("Unread"), color: colors.accent, run: () => onSwipe(item, turn) }}
    left={{ icon: "Trash2", label: t("Delete"), color: colors.statusDanger, leaves: true, run: () => onSwipe(item, "delete") }}>{row}</SwipeRow>;
});
