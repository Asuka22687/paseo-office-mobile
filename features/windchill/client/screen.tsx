import { useAndroidBack, useBackHistory } from "../../../kit/back";
import { CadTimeline } from "../../../kit/viewer/timeline";
import { viewerKindOf } from "../../../core/shared/viewers";
import { ViewerProgress } from "../../../kit/design/progress";
import { BomPanel, type BomVisit } from "./bom";
import { type Crumb, enterFolder, inProducts, startTrail } from "./order";
import type { PageProps as ScreenProps } from "../../../kit/pages";
import { OPEN_MS, placesLeft } from "../../../kit/left";
import { useKeptScroll } from "../../../kit/files/scroll";
import { useRpc } from "../../../host/client";
import { copyText, FlatList, Icon, ScrollView, useToast } from "../../../host/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, type ReactElement, type ReactNode, type Ref, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, type GestureResponderEvent, Text, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { columns, FILE_LIMIT, isCad, leaf, MOST, pairRows, parent, type Row, eachOf, searchInput, type Sort, sortRows, wcTree, wcFind, wcSearch, wcPreview, wcFolder, wcAsset, wcCancel, wcTransfer, type WcItem } from "../shared";
import { extensionOf } from "../../../core/shared/file-types";
import { useFileActions } from "../../../kit/file-actions";
import { EmbeddedViewer } from "../../../kit/viewer/for-file";
import { viewerFor } from "../../../kit/viewer/registry";
import { deferred, Empty, IconButton, fileSize } from "../../../kit/design/ui";
import { ActionBar, Badge, blockColors, blockOf, BlockRow, corner, Group, HEAD, Header, hoveredOf, ink, line, ListBar, ListRow, Pills, reachOf, ROW, rowPlace, SortButtons, TOUCH, type as sizes } from "../../../kit/design/look";
import { useMenu } from "../../../kit/design/menu";
import { Split } from "../../../kit/design/split";
import { useListKeys } from "../../../kit/list-keys";
import { cursorRow, tip } from "../../../kit/web";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { TransferBar, useTransfers } from "../../../kit/transfers";
import { SearchBox, useFocused } from "../../../kit/design/search";
import { RecentSearches, useRecent } from "../../../kit/recent";
import { useDrawings, usePickParts, usePicks } from "./drawings";
import { Float } from "../../../kit/design/float";
import { About, highOf, Lead, Nothing, WcPage, Problem, Trail } from "./ui";
import { monthDay } from "../../../core/shared/dates";
import { t } from "../../../core/shared/words";

const WindchillSurface = deferred(async () => (await import("./surface")).WindchillSurface);
const cache = { gcTime: 120_000, staleTime: 120_000, retry: false, refetchOnWindowFocus: false };
// The first folder tree can take the PC ten minutes, and Paseo waits for 30 seconds. Asking again joins the same work.
const PATIENT = { attempts: 20, longestMs: 3_000 };
// Every letter typed asks for as many. The rest follows when the list gets there.
const FOUND = 40;
/** Tells the PC which of its devices is the one that cancels. */
const device = Math.random().toString(36).slice(2);
const places = placesLeft<{ trail: Crumb[]; input: string; sort: Sort }>(), opened = placesLeft<Visit>(OPEN_MS);

type Asset = { id: string; file: string; name: string; size: number; stale?: boolean; preview?: ReactNode };

type Visit = { item: WcItem; asset?: Asset; bom?: BomVisit; previous?: Visit; restored?: boolean };
type Controls = { screen: ScreenProps; close(): void; showBom(hint: string): void };

// A drawing belongs to its item. A child item returns to the exact BOM row it came from.
function previousPage(page: Visit): Visit | null {
  if (page.bom) return { ...page, bom: page.bom.parent };
  if (page.asset) return { ...page, asset: undefined };
  return page.previous ?? null;
}

export function WindchillScreen(props: ScreenProps) {
  const [page, set] = useState<Visit | null>(() => opened.of(props.host.id) ?? null);
  // Without the loading preview, which can hold an entire mesh.
  opened.useKept(props.host.id, useMemo(() => !page ? undefined : page.asset ? { ...page, asset: { ...page.asset, preview: undefined } } : page, [page]));
  const select = useCallback((item: WcItem | null) => set(item && { item }), []);
  // What is open in a model closes before the model, unless a BOM lies over both.
  const inModel = useRef<() => boolean>(null), bom = !!page?.bom;
  const back = useCallback(() => { if (bom || !inModel.current?.()) set(p => p && previousPage(p)); }, [bom]);
  const showBom = useCallback((hint: string) => set(p => p && { ...p, restored: false, bom: { item: p.item, hint } }), []);
  useAndroidBack(!!page && !props.hidden, back);
  const { theme, layout } = props, transfers = useTransfers(props.host.id), { ground } = blockColors(theme.colors);
  const controls = { screen: props, close: back, showBom };
  const covered = !!page && (!!page.asset || layout.compact);
  const detail = page && <View style={{ flex: 1 }}>
    {!(page.bom && page.restored) && (page.asset ?
      <Model {...controls} backRef={inModel} asset={page.asset} /> :
      <Preview key={page.item.key + page.item.number} {...controls} item={page.item} fromBom={!!page.previous}
        open={asset => set({ ...page, asset })} />)}
    {page.bom && <BomPanel key={JSON.stringify([page.bom.item.key, page.bom.item.number])}
      screen={props} visit={page.bom} back={back} close={() => set({ ...page, bom: undefined })}
      enter={(item, from, children) => {
        if (children) return set({ ...page, bom: { item, parent: from } });
        // Drop the loading preview, which can hold an entire mesh, before saving history.
        const asset = page.asset && { ...page.asset, preview: undefined };
        set({ item, previous: { ...page, asset, bom: from, restored: true } });
      }} />}
  </View>;
  const browser = <Browser screen={props} browsing={!covered && !props.hidden} beside={!!page?.bom || !!page?.previous} selected={covered ? null : page?.item ?? null} select={select} />;
  return <View style={{ flex: 1, backgroundColor: ground }}>
    <View style={covered ? { display: "none" } : { flex: 1 }}>
      {layout.compact ? browser : <Split theme={theme} id="windchill" first={400} left={browser} right={!covered && detail || <Empty theme={theme} icon="Box" title={t("Select a part to view its model and drawings")} />} />}
    </View>
    {covered && detail}
    {/* On a phone the pages that scroll have it over their foot. */}
    {(!layout.compact || !!page?.asset && !page.bom) && <TransferBar theme={theme} transfers={transfers} />}
  </View>;
}

/** Only words that surely mean it get a color: "미승인" or "승인 대기" must not look approved. */
const State = ({ theme, state }: { theme: ScreenProps["theme"]; state: string }) => <Badge theme={theme} label={state}
  tone={/^(승인(됨|완료)?|released)$/i.test(state) ? "success" : /취소|폐기|obsolete|cancel/i.test(state) ? "danger" : /^(작업 ?중|in ?work)$/i.test(state) ? "warning" : undefined} />;
const isItem = (row: Row): row is WcItem => !("path" in row), titleOf = (row: Row) => isItem(row) ? row.number : leaf(row.path);
/** Nov 3, or the whole date of another year. */
const day = (date: string) => date.startsWith(new Date().getFullYear() + "-") && /^\d+-\d+-\d+$/.test(date) ? monthDay(new Date(date + "T00:00")) : date;

/** `beside`: a BOM, or an item out of one, has the keys of a computer until it is closed. */
const Browser = memo(function Browser({ screen: props, browsing, beside, selected, select }: {
  screen: ScreenProps; browsing: boolean; beside: boolean; selected: WcItem | null; select(item: WcItem | null): void;
}) {
  const { theme, layout, host } = props;
  const c = theme.colors, compact = layout.compact, size = sizes(theme, compact), button = { theme, compact }, { edge, gap, apart } = blockOf(compact), high = highOf(theme, compact ? ROW : 40);
  const toast = useToast(), client = useQueryClient();
  const readTree = useRpc(wcTree), list = useRpc(wcFolder), search = useRpc(wcSearch), find = useRpc(wcFind);
  const [left] = useState(() => places.of(host.id) ?? { trail: startTrail, input: "", sort: { field: "name", descending: false } as Sort });
  const [sort, setSort] = useState(left.sort);
  const [trail, setTrail] = useState(left.trail);
  const { path, id: known } = trail[trail.length - 1];
  const [input, setInput] = useState(left.input), [query, setQuery] = useState(() => searchInput(left.input).q);
  places.useKept(host.id, useMemo(() => ({ trail, input, sort }), [trail, input, sort]));
  const { q, exact, numbers, warning } = useMemo(() => searchInput(input), [input]);
  useEffect(() => {
    if (!browsing || warning || q === query) return;
    const timer = setTimeout(() => setQuery(q), 320);
    return () => clearTimeout(timer);
  }, [browsing, q, query, warning]);
  const data = ["windchill", host.id, "data"];
  // What the PC remembers shows at once. The live list, which knows today's folders, replaces it.
  const tree = useQuery({ ...cache, queryKey: [...data, "tree", path], enabled: browsing && !q && inProducts(path),
    queryFn: () => withRetry(() => readTree({ path, refresh: false }), PATIENT) });
  // The first folder goes by its path all along: its ID comes with the tree, and would only have the same list read once more.
  const id = known ?? (path === startTrail[1].path ? path : tree.data?.id);
  const live = useQuery({ ...cache, queryKey: [...data, "folder", id], enabled: browsing && !!id && !q, queryFn: () => withRetry(() => list({ id: id! })) });
  const results = useQuery({ ...cache, queryKey: [...data, "search", query], enabled: browsing && !!q && !warning && q === query,
    queryFn: () => withRetry(() => search({ q: query })) });
  const [more, setMore] = useState({ q, limit: FOUND }), limit = more.q === q ? more.limit : FOUND;
  const found = useQuery({ ...cache, queryKey: [...data, "find", q, sort, limit], enabled: browsing && !!q && !exact && !warning,
    queryFn: () => withRetry(() => find({ q, sort, limit }), PATIENT),
    // While a word is typed, its folders stay until the next ones are here.
    placeholderData: (old, before) => {
      const typed = before?.queryKey[4] as string;
      return typed && q && (q.startsWith(typed) || typed.startsWith(q)) ? old : undefined;
    } });
  /** All folders again, which takes the PC far longer than the list that is shown, and can fail by itself. */
  const renew = async () => {
    try {
      if (!await withRetry(() => readTree({ path, refresh: true }), PATIENT)) setTrail(active => active === trail ? startTrail : active);
      await Promise.all(["tree", "find"].map(part => client.invalidateQueries({ queryKey: [...data, part] })));
    } catch (error) { toast.error(friendlyError(error)); }
  };
  const refresh = useMutation({ mutationFn: () => {
    if (!q && inProducts(path)) void renew();
    return client.invalidateQueries({ queryKey: data, predicate: ({ queryKey }) => queryKey[3] !== "tree" || !id });
  } });
  const rows = useMemo<Row[]>(() => {
    if (q) return [...(q === query && results.data) || [], ...(!exact && !warning && found.data?.folders) || []];
    const folders = live.data?.folders.map(({ name, ...folder }) => ({ ...folder, path: path + "/" + name })) ?? tree.data?.folders ?? [];
    return sortRows([...folders, ...live.data?.items ?? []], sort);
  }, [q, query, exact, warning, results.data, found.data, live.data, tree.data, path, sort]);
  // A part and its drawing share one line. All else, such as picking and counting, goes by the rows themselves.
  const pairs = useMemo(() => pairRows(rows), [rows]);
  const lines = useMemo(() => { const beside = new Set<Row>(pairs.values()); return rows.filter(row => !beside.has(row)); }, [rows, pairs]);
  // Folders stand in one block and items in another: where the second begins.
  const turn = lines.findIndex((line, i) => i > 0 && "path" in line !== "path" in lines[i - 1]);
  const hiddenRows = q && !exact && !warning && found.data ? found.data.total - found.data.folders.length : 0;
  const missing = useMemo(() => {
    if (!exact || q !== query || !results.data || results.isFetching || results.error) return [];
    // Found however many spaces it has.
    const same = (number: string) => number.toLowerCase().replace(/\s+/g, " "), have = new Set(results.data.map(item => same(item.number)));
    return numbers.filter(value => !have.has(same(value)));
  }, [exact, numbers, q, query, results.data, results.isFetching, results.error]);
  const recent = useRecent(host.id), searches = recent.of("windchill"), [focused, setFocused] = useFocused();
  const open = (item: WcItem) => {
    if (q && q === query && q !== searches[0]) recent.remember({ windchill: q });
    select(item);
  };
  const type = (text: string) => { setInput(text); setQuery(searchInput(text).q); };
  const history = useBackHistory<{ trail: Crumb[]; input: string }>();
  const go = (next: Crumb[]) => {
    if (next[next.length - 1].path !== path) history.push({ trail, input });
    type("");
    setTrail(next);
    select(null);
  };
  useAndroidBack(browsing && !selected, () => {
    if (input || query) return go(trail);
    const previous = history.pop();
    if (!previous) return props.backToStart?.() ?? false;
    setTrail(previous.trail);
    type(previous.input);
  });
  // After the screen's own way back, so that theirs comes first.
  const picked = usePicks(!browsing), drawings = useDrawings(props);
  const [seeking, setSeeking] = useState(false);
  const choosing = usePickParts(props, picked, q ? t("Results for ‘{0}’", q) : leaf(path), useMemo(() => lines.filter(isItem), [lines]), drawings.ask, seeking ? undefined : () => setSeeking(true));
  // On a phone the picks have the header, and more are looked for below it.
  useEffect(() => { if (!picked.picks) setSeeking(false); }, [!picked.picks]);
  const menus = useMenu(theme, compact, () => { if (!compact) keys.focus(); });
  // The first tree ever takes minutes. Once the list has come, or has not, that is no reason to wait.
  const waiting = live.isFetching || (tree.isFetching && !live.data && !live.error);
  const busy = refresh.isPending || (q ? !warning && (q !== query || results.isFetching || found.isFetching) : waiting);
  const error = warning || (q ? (q === query && results.error) || (!exact && found.error) : live.error || (inProducts(path) && !live.data && !waiting && (tree.error || !id && tree.data === null && t("Folder not found. It may have been moved or deleted.##2"))));
  const again = () => { if (!busy && !warning) refresh.mutate(); };
  const muted = { color: c.foregroundMuted, fontSize: size.small }, paint = blockColors(c);
  const problem = error && <Problem {...button} slim={rows.length > 0} host={host.id} error={error} busy={busy} onRetry={warning ? undefined : again} />;
  const pickButton = <IconButton {...button} icon="ListChecks" label={picked.picks ? t("Done selecting") : t("Select multiple")} onPress={picked.picks ? picked.clear : picked.start} />;
  const chooseOrder = (event: GestureResponderEvent) => menus.open(t("Sort"), event, [(Object.keys(columns()) as Sort["field"][]).map(field => {
    const on = sort.field === field;
    return { id: field, label: columns()[field], on, icon: "ArrowDownUp", onSelect: () => { if (!on) setSort({ field, descending: field === "modified" }); } };
  })]);
  const order = !q && <SortButtons {...button} label={columns()[sort.field]} down={sort.descending} onPress={chooseOrder} onTurn={() => setSort({ ...sort, descending: !sort.descending })} />;
  // The list may have been read again since the item was opened.
  const isOpen = (row?: Row) => !!selected && !!row && "key" in row && row.key === selected.key && row.number === selected.number;
  const shown = (line: Row) => isOpen(line) || isOpen(pairs.get(line));
  // It may also have become shorter while the keys rested.
  const keys = useListKeys({ count: compact || !browsing ? 0 : lines.length, at: selected ? lines.findIndex(shown) : -1, follow: index => !picked.picks && !!lines[index] && "key" in lines[index],
    open: index => lines[index] && press(lines[index]), onKey: key => key === "Backspace" && !q && trail.length > 1 && (go(trail.slice(0, -1)), true) });
  useEffect(() => { if (browsing && !beside && selected) keys.focus(); }, [browsing, beside]);
  /** What a tap on a line does. */
  const press = (line: Row) => {
    if ("path" in line) { go(enterFolder(trail, line)); if (!compact) keys.focus(); }
    else if (picked.picks) picked.toggle(line);
    else open(line);
  };
  const listKey = [path, query, sort.field, sort.descending].join("|"), listName = ["windchill", host.id, listKey].join("|"), kept = useKeptScroll(listName);
  const items = lines.filter(isItem).length, folders = lines.length - items + hiddenRows;
  const cads = rows.filter(row => isItem(row) && isCad(row)).length, cut = !!q && !exact && (cads >= MOST.cads || items + pairs.size - cads >= MOST.parts);
  const count = [q && t("Results"), folders && t("{0} {0|folder|folders}##2", folders.toLocaleString()), items && t("{0}{1} {0|part|parts}", items, cut ? t("+") : ""), pairs.size && t("{0} {0|drawing|drawings}##2", pairs.size)].filter(Boolean).join(" · ");
  const between = apart - gap, lineAt = (y: number) => Math.max(0, Math.min(lines.length - 1, Math.floor((turn > 0 && y >= high * turn ? y - between : y) / high)));
  const tells = { row: lineAt, pick: (first: number, last: number) => picked.span(lines.slice(first, last + 1).filter(isItem)), mark: (y: number) => {
    const line = lines[lineAt(y)];
    return !line ? "" : !q && sort.field === "modified" && line.modified ? day(line.modified) : [...titleOf(line)].slice(0, 14).join("");
  } };
  const row = (item: Row, index: number, hold?: (row: number) => void) => {
    const folder = "path" in item, beside = pairs.get(item), at = keys.at === index, picking = !!picked.picks && !folder, chosen = !folder && picked.has(item), title = titleOf(item), pick = folder ? undefined : () => { picked.hold(item); hold?.(index); };
    const state = !folder && !!item.state && <State theme={theme} state={item.state} />;
    const other = beside && !folder && [beside.version !== item.version && beside.version, beside.state !== item.state && beside.state].filter(Boolean).join(" · ");
    const next = lines[index + 1], last = !next || index === turn - 1;
    const icon = folder ? "Folder" : /\.(idw|dwg)$/i.test(title) ? "FileText" : "Box", tint = folder ? ink(c) : undefined;
    return <BlockRow {...cursorRow(at)} colors={c} compact={compact} on={chosen || !compact && !picked.picks && (at || shown(item))} accessibilityRole={picking ? "checkbox" : "button"} aria-checked={picking ? chosen : undefined}
      line={!last && 66} onPress={() => press(item)} onLongPress={pick} style={{ ...rowPlace(compact, high), paddingVertical: 0, ...at && picked.picks && !chosen && { backgroundColor: paint.over }, ...last && next && { marginBottom: apart }, ...beside && { paddingRight: compact ? 4 : 6 } }}>
      <Lead {...button} picked={picking ? chosen : null} tint={tint}><Icon name={icon} size={compact ? 22 : 18} color={tint ?? c.foregroundMuted} /></Lead>
      <View style={{ flex: 1, minWidth: 0, gap: compact ? 2 : 0 }}>
        <View style={{ ...line, gap: 8 }}>
          <Text numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, color: c.foreground, fontSize: size.name, fontWeight: folder ? "400" : "600" }}>{title}</Text>
          {compact && state}
        </View>
        {folder ? <Text numberOfLines={1} style={muted}>{[item.description, item.info, q && parent(item.path), day(item.modified)].filter(Boolean).join(" · ")}</Text> :
          <About style={muted} name={item.name !== item.number && item.name} more={[isCad(item) && "CAD", item.version, other && <Text style={{ color: c.statusWarning }}>{t("Drawing {0}", other)}</Text>, day(item.modified)]} />}
      </View>
      {!compact && state}
      {folder ? <Icon name="ChevronRight" color={c.foregroundMuted} size={compact ? 16 : 14} /> : beside ?
        // While some are picked it only says that there is a drawing, which comes with its part.
        <Pressable {...tip(t("Drawing"))} accessibilityLabel={t("{0} drawing: {1}", beside.number, picking ? t("available") : t("Open"))} disabled={picking} onPress={() => open(beside)} onLongPress={pick} hitSlop={reachOf(compact)}
          style={state => ({ ...line, justifyContent: "center", width: compact ? TOUCH : 28, height: compact ? TOUCH : 28, borderRadius: corner.pill, backgroundColor: state.pressed || hoveredOf(state) ? paint.fill : "transparent" })}>
          <Icon name="FileText" size={compact ? 20 : 15} color={picking ? c.foregroundMuted : isOpen(beside) ? ink(c) : c.foreground} />
        </Pressable> : pairs.size > 0 && <View style={{ width: compact ? TOUCH - 10 : 24 }} />}
    </BlockRow>;
  };
  const lift = (it: ReactElement) => compact ? <Pills theme={theme}>{it}</Pills> : it;
  const way = <Trail {...button} trail={trail} go={go} />;
  const above = rows.length && problem ? problem : missing.length ? <Text selectable style={{ ...muted, paddingHorizontal: compact ? 24 : 16, paddingBottom: 8 }}>{t("{0} not found · {1}", missing.length, missing.join(", "))}</Text> : null;
  const head = <View style={compact ? {} : { padding: edge, paddingBottom: 4, gap: 4 }}>
    {choosing.header}
    {(seeking || !choosing.header) && <View style={{ ...line, minHeight: compact ? HEAD : 0, gap: compact ? 8 : 0, paddingHorizontal: compact ? edge : 0 }}>
      {props.leave && lift(<IconButton {...button} icon="ArrowLeft" label={t("Close##2")} onPress={props.leave} />)}
      <SearchBox {...button} value={input} onChangeText={text => { if (!text) return go(trail); setInput(text); select(null); }} label={t("Part number, name, or project")} hint={!compact ? t("Part number, name, project, or =P1,P2") : focused ? t("Multiple: =P1,P2") : undefined}
        onFocused={setFocused} onDown={compact ? undefined : keys.focus} autoFocus={seeking} />
      {compact && !seeking && lift(pickButton)}
    </View>}
    {focused && !input && searches.length > 0 && <RecentSearches theme={theme} searches={searches} onPress={type} />}
    {compact && !q && <View style={{ ...line, paddingTop: 4, paddingHorizontal: edge }}>{way}</View>}
    <ListBar {...button} text={count} start={compact || q ? undefined : <View style={{ ...line, flex: 1 }}><IconButton {...button} icon="ArrowUp" label={t("Parent folder")} disabled={trail.length === 1} onPress={() => go(trail.slice(0, -1))} />{way}</View>}>
      {busy && rows.length > 0 && <ActivityIndicator size="small" color={c.foregroundMuted} />}
      {order}
      {!compact && <>
        {pickButton}
        <IconButton {...button} icon="RefreshCw" label={t("Refresh")} disabled={busy || !!warning} onPress={again} />
      </>}
    </ListBar>
  </View>;
  return (
    <View style={{ flex: 1 }}>
      <WcPage theme={theme} compact={compact} host={host.id} list={listName} still={!!picked.picks || focused} head={head} foot={choosing.bar}>
        <View ref={keys.ref} style={{ flex: 1 }}><Float own={kept} tells={tells}>{({ top, bottom, hold, list }) =>
          <FlatList key={listKey} {...list} contentContainerStyle={{ flexGrow: 1, paddingTop: top, paddingBottom: (compact ? 16 : 0) + bottom }} data={lines} keyboardShouldPersistTaps="handled" windowSize={7}
            onEndReached={() => { if (hiddenRows && !found.isFetching) setMore({ q, limit: limit * 5 }); }}
            ListHeaderComponent={above}
            getItemLayout={above ? undefined : (_, index) => ({ length: high + (index === turn - 1 ? between : 0), offset: top + high * index + (turn > 0 && index >= turn ? between : 0), index })}
            keyExtractor={(r,i) => "path" in r ? r.path : r.key + i}
            ListEmptyComponent={problem || <Nothing theme={theme} busy={busy} icon={q ? "SearchX" : "FolderOpen"} text={q ? busy ? t("Searching Windchill") : t("No results found.") :
              busy ? t("Loading folder\nThis may take a few minutes the first time.") : t("This folder is empty.")}
              actions={[eachOf(q).length > 0 && { label: t("Search {0} {0|part number|part numbers}", eachOf(q).length), onPress: () => type("=" + eachOf(q).join(",")) }]} />}
            ListFooterComponent={cut ? <Text style={{ ...muted, paddingHorizontal: compact ? 24 : 16, paddingVertical: compact ? 14 : 8 }}>{t("More matches may exist. Refine your search.")}</Text> : null}
            renderItem={({ item, index }) => row(item, index, hold)} />}</Float></View>
      </WcPage>
      {drawings.view}
      {menus.view}
    </View>
  );
});

const isStep = (name: string) => /\.ste?p$/i.test(name);
function Preview({ screen, item, close, open, showBom, fromBom }: Controls & {
  item: WcItem; fromBom: boolean; open(a: Asset): void;
}) {
  const { theme, layout, host } = screen, compact = layout.compact, button = { theme, compact };
  const c = theme.colors, size = sizes(theme, compact), muted = { color: c.foregroundMuted, fontSize: size.small };
  const [rotating, setRotating] = useState(false), toast = useToast();
  const drawings = useDrawings(screen), fileActions = useFileActions(), get = useRpc(wcPreview);
  const info = useQuery({ ...cache, queryKey: ["windchill", host.id, "data", "preview", item.key, item.number],
    enabled: !screen.hidden, gcTime: 30_000, queryFn: () => withRetry(() => get({ id: item.key, number: item.number })) });
  const files = info.data?.flatMap(rep => rep.files.map(file => ({ ...file, id: rep.id, file: file.id, stale: rep.stale }))) ?? [];
  const copy = () => void copyText(item.number).then(() => toast.show(t("Part number copied"), { variant: "success" }), e => toast.error(friendlyError(e)));
  // Out of a BOM, whose keys led here: they lead back as well.
  const keys = useListKeys({ count: 0, at: -1, open() {}, onKey: key => key === "Backspace" && fromBom && (close(), true) });
  useEffect(() => { if (fromBom && !compact) keys.focus(); }, []);
  const facts = [item.kind && t(item.kind), item.version, item.vendor, day(item.modified)].filter(Boolean), title = item.name !== item.number ? item.name : facts.shift();
  const { edge, apart } = blockOf(compact), part = { gap: 4, paddingHorizontal: compact ? 14 : 10, paddingVertical: compact ? 12 : 8};
  const head = <Header theme={theme} title={item.number} before={<IconButton {...button} icon={compact || fromBom ? "ArrowLeft" : "X"} label={fromBom ? t("Back to BOM") : t("List")} onPress={close} />}>
      <IconButton {...button} icon="Copy" label={t("Copy part number")} onPress={copy} />
      {screen.leave && <IconButton {...button} icon="X" label={t("Close##2")} onPress={screen.leave} />}
      {!compact && <>
        {files.length > 0 && <IconButton {...button} icon="Download" label={t("Get drawings")} onPress={() => drawings.ask({ files })} />}
        <IconButton {...button} icon="Boxes" label="BOM" showLabel onPress={() => showBom("")} />
        <IconButton {...button} icon="RefreshCw" label={t("Refresh drawings")} disabled={info.isFetching} onPress={() => void info.refetch()} />
      </>}
    </Header>;
  return <View ref={keys.ref} style={{ flex: 1 }}>
    <WcPage theme={theme} compact={compact} host={host.id} head={head}><Float>{({ top, bottom, list }) => <ScrollView {...list} scrollEnabled={!rotating} style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, paddingTop: top, paddingBottom: 16 + bottom, gap: apart }}>
      {(!!title || !!item.state) && <Group compact={compact}><View style={part}>
        <View style={{ ...line, gap: 8 }}>
          <Text selectable style={{ flex: 1, color: c.foreground, fontSize: size.title, fontWeight: "600" }}>{title}</Text>
          {!!item.state && <State theme={theme} state={item.state} />}
        </View>
        {facts.length > 0 && <Text selectable style={muted}>{facts.join(" · ")}</Text>}
      </View></Group>}
      {info.isFetching && !(compact && info.data) && <View style={{ marginHorizontal: edge }}><ViewerProgress theme={theme} label={t("Preparing Windchill preview")} seconds={3} /></View>}
      {info.isError && <Problem {...button} host={host.id} error={info.error} busy={info.isFetching} onRetry={() => void info.refetch()} />}
      {info.data?.length === 0 && <Nothing theme={theme} icon="Box" text={t("No PDF, DWG, or STEP files in Windchill.")} />}
      {info.data?.map(rep => (
        <Group key={rep.id} compact={compact}>
          <View style={part}>
            <Text selectable style={{ color: c.foreground, fontSize: size.name, fontWeight: "600" }}>{rep.name} · {rep.version}</Text>
            {rep.failed && <View style={line}><Badge theme={theme} tone="warning" icon="TriangleAlert" label={t("Couldn't check files")} /></View>}
            {(rep.stale || !!item.version && item.version !== rep.version) && <View style={{ ...line, flexWrap: "wrap", gap: 8 }}>
              {!!item.version && item.version !== rep.version && <Text style={muted}>{t("Selected {0} · CAD {1}", item.version, rep.version)}</Text>}
              {rep.stale && <Badge theme={theme} tone="warning" icon="TriangleAlert" label={t("May differ from latest design")} />}
            </View>}
          </View>
          <WindchillSurface key={rep.id + ":" + info.dataUpdatedAt} theme={theme} compact={compact} picture={rep.picture} mesh={rep.mesh} lockScroll={setRotating} />
          {rep.files.map(file => {
            const model = isStep(file.name), large = file.size > FILE_LIMIT;
            // No limit of lines: the end of a drawing's name is what tells it from the next.
            return <ListRow key={file.id} {...button} lines={0} title={file.name} detail={(large ? t("Over 200 MB · ") : "") + fileSize(file.size)} disabled={large} style={large && { opacity: 0.45 }}
              icon={<Lead {...button} picked={null}><Icon name={model ? "Box" : "FileText"} size={compact ? 22 : 18} color={c.foregroundMuted} /></Lead>}
              end={!large && <Icon name="Maximize2" size={compact ? 16 : 14} color={c.foregroundMuted} />}
              onPress={() => open({ id: rep.id, file: file.id, name: file.name, size: file.size, stale: rep.stale,
                preview: model && rep.mesh ? <View style={{ width: "100%", maxWidth: 750 }}>
                  <Group compact={compact} edge={0}><WindchillSurface theme={theme} compact={compact} mesh={rep.mesh} picture={rep.picture} /></Group>
                </View> : null })} />;
          })}
        </Group>
      ))}
    </ScrollView>}</Float></WcPage>
    {compact && <ActionBar theme={theme} actions={[
      { icon: "Boxes", label: "BOM", onPress: () => showBom("") },
      { icon: "Download", label: t("Get drawings"), disabled: !files.length, onPress: () => drawings.ask({ files }) },
      ...fileActions.map(action => ({ icon: action.icon, label: action.label, disabled: !files.length, onPress: () => drawings.ask({ files, action }) })),
    ]} />}
    {drawings.view}
  </View>;
}

function Model({ screen, asset, backRef, close, showBom }: Controls & { asset: Asset; backRef: Ref<() => boolean> }) {
  const { theme, host, layout } = screen, button = { theme, compact: layout.compact };
  const get = useRpc(wcAsset), stop = useRpc(wcCancel), check = useRpc(wcTransfer), source = { id: asset.id, file: asset.file, device };
  // A large host download can outlive a relay request. Retries join the same job.
  const file = useQuery({
    ...cache, queryKey: ["windchill", host.id, "asset", asset.id, asset.file],
    enabled: !screen.hidden, staleTime: 45_000, gcTime: 60_000,
    queryFn: () => withRetry(() => get(source), { attempts: 4 }),
  });
  const cancel = () => void stop(source).catch(() => {});
  const transfer = useQuery({
    queryKey: ["windchill", host.id, "transfer", asset.id, asset.file],
    enabled: !screen.hidden && file.isFetching && !file.data, gcTime: 0, retry: false, refetchInterval: 650,
    queryFn: () => check(source),
  });
  const drawings = useDrawings(screen);
  const extension = extensionOf(asset.name);
  const viewer = viewerFor(extension);
  const kind = viewerKindOf(extension);
  const timeline = useMemo(() => kind && new CadTimeline(host.id, kind, asset.size, t("Checking Windchill file"), t("Downloading from Windchill to PC")),
    [host.id, kind, asset]);
  useEffect(() => {
    if (transfer.data && !file.data) timeline?.source(transfer.data);
  }, [timeline, transfer.data, file.data]);
  return <View style={{ flex: 1 }}>
    <Header theme={theme} middle title={asset.name} detail={fileSize(asset.size)} before={<IconButton {...button} icon="ArrowLeft" label={t("Back to part")} onPress={close} />}>
      <IconButton {...button} icon="Download" label={t("Save / Email")} showLabel={!layout.compact} onPress={() => drawings.ask({ files: [{ id: asset.id, file: asset.file, name: asset.name, size: asset.size, stale: asset.stale }] })} />
      {kind === "step" && <IconButton {...button} icon="Boxes" label="BOM" showLabel onPress={() => showBom("")} />}
      {screen.leave && <IconButton {...button} icon="X" label={t("Close##2")} onPress={screen.leave} />}
    </Header>
    {!viewer ? <Nothing theme={theme} icon="FileX" text={t("Unsupported drawing format.")} /> :
      file.isError && !file.data ? <Problem {...button} host={host.id} error={file.error} busy={file.isFetching} onRetry={() => void file.refetch()} /> :
      file.data || timeline ? <EmbeddedViewer backRef={backRef} timeline={timeline} viewer={viewer} screen={screen} path={file.data ?? ""}
        id={"wc-" + asset.id + "-" + asset.file} preview={asset.preview} onBom={kind === "step" ? showBom : undefined} onCancel={cancel} /> :
          <ViewerProgress centered theme={theme} transfer={transfer.data ?? { received: 0, total: asset.size }}
            seconds={Math.max(3, Math.ceil(asset.size / (5 * 1024 * 1024)))} label={t("Fetching Windchill file")} onCancel={cancel} />}
    {drawings.view}
  </View>;
}

