import { type PluginScreenProps, useRpc } from "../../../host/client";
import { FlatList } from "../../../host/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, type FlatList as NativeList, type NativeScrollEvent, type NativeSyntheticEvent, Text, View } from "react-native";
import { type BomOrder, type BomRow, sortBom, wcBom, type WcItem } from "../shared";
import { Badge, blockColors, blockOf, BlockRow, Header, ink, line, ROW, RowBody, rowPlace, type as sizes } from "../../../kit/design/look";
import { useListKeys } from "../../../kit/list-keys";
import { evenRows } from "../../../kit/files/scroll";
import { cursorRow } from "../../../kit/web";
import { withRetry } from "../../../kit/rpc-retry";
import { IconButton } from "../../../kit/design/ui";
import { SearchBox, useFocused } from "../../../kit/design/search";
import { useDrawings, usePickParts, usePicks } from "./drawings";
import { About, Floated, highOf, Lead, Nothing, WcPage, PickMark, Problem } from "./ui";
import { t } from "../../../core/shared/words";

// History holds row positions, not query results, native views or mesh buffers. `at` is the row that was gone into.
export type BomVisit = { item: WcItem; hint?: string; query?: string; offset?: number; at?: number; order?: BomOrder; picks?: WcItem[] | null; parent?: BomVisit };
const itemOf = ([key, number, description, version, vendor]: BomRow): WcItem =>
  ({ key, number, description, version, vendor, kind: "Part", name: description || number, state: "", modified: "" });
/** The columns on a computer, which are the parts of a row by their place in it. */
const COLUMNS = [[1, t("Part number"), { flex: 5 }], [2, t("Part name"), { flex: 6 }], [3, t("Ver."), { width: 52 }], [4, t("Vendor"), { flex: 2 }], [5, t("Qty"), { width: 52, textAlign: "right" }]] as const;

export function BomPanel({ screen, visit, back, close, enter }: {
  screen: PluginScreenProps & { hidden?: boolean }; visit: BomVisit; back(): void; close(): void;
  enter(part: WcItem, from: BomVisit, children: boolean): void;
}) {
  const { theme, host, layout } = screen;
  const c = theme.colors, compact = layout.compact, size = sizes(theme, compact), button = { theme, compact };
  const height = highOf(theme, compact ? ROW : 34), paint = blockColors(c), { edge } = blockOf(compact), inset = edge + (compact ? 14 : 10);
  const get = useRpc(wcBom);
  const { item: current, hint = "" } = visit, source = hint.trim();
  const [query, setQuery] = useState(visit.query ?? ""), [searching, setSearching] = useState(!compact || !!visit.query), [order, setOrder] = useState(visit.order);
  const offset = useRef(visit.offset ?? 0), restore = useRef(offset.current), list = useRef<NativeList<BomRow>>(null), [from, setFrom] = useState(visit.at ?? -1);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["windchill", host.id, "data", "bom", current.key, current.number],
    queryFn: () => withRetry(() => get({ id: current.key, number: current.number })),
    retry: false, staleTime: 120_000, gcTime: 180_000, refetchOnWindowFocus: false,
  });
  const root = data?.root, all = data?.rows;
  const match = useMemo(() => {
    const name = source.replace(/(?:\s*[:#]\d+|\s*\(\d+\))$/, "").replace(/\.(ipt|iam|prt|asm|stp|step)$/i, "").toLowerCase();
    const same = name && all?.filter(([, number]) => number.toLowerCase() === name);
    return same && same.length === 1 ? same[0] : undefined;
  }, [source, all]);
  const q = query.trim().toLowerCase();
  const rows = useMemo(() => {
    const found = q ? all?.filter(([, number, name]) => (number + " " + name).toLowerCase().includes(q)) ?? [] : match ? [match, ...all!.filter(row => row !== match)] : all ?? [];
    return order ? sortBom(found, order) : found;
  }, [q, all, match, order]);
  const muted = { color: c.foregroundMuted, fontSize: size.small };
  const picked = usePicks(screen.hidden, visit.picks), drawings = useDrawings(screen);
  const choosing = usePickParts(screen, picked, (root?.number ?? current.number) + " BOM", rows.map(itemOf), drawings.ask, searching ? undefined : () => setSearching(true));
  const navigate = (row: BomRow, children = false) => enter(itemOf(row), { ...visit, query, order, offset: offset.current, at: rows.indexOf(row), picks: picked.picks }, children);
  const keys = useListKeys({ count: compact ? 0 : rows.length, at: from, open: index => picked.picks ? picked.toggle(itemOf(rows[index])) : navigate(rows[index]),
    onKey: (key, at) => key === "Backspace" ? (back(), true) : key === "ArrowRight" && at >= 0 && (navigate(rows[at], true), true) });
  // Whatever led here, a button or a row of the BOM above it, has gone out of sight with the focus.
  useEffect(() => { if (!compact) keys.focus(); }, []);
  const toTop = () => { restore.current = offset.current = 0; setFrom(-1); list.current?.scrollToOffset({ offset: 0, animated: false }); };
  const filter = (value: string) => { toTop(); setQuery(value); };
  /** Up, down, and as the PC lists them. */
  const sort = (by: BomOrder["by"]) => { toTop(); setOrder(order?.by !== by ? { by, descending: false } : order.descending ? undefined : { by, descending: true }); keys.focus(); };
  const [focused, setFocused] = useFocused();
  const field = searching && <SearchBox {...button} value={query} onChangeText={filter} label={t("Search direct parts")} autoFocus={compact && !query} onFocused={setFocused} onDown={compact ? undefined : keys.focus} style={compact ? undefined : { flex: undefined, width: 200, flexShrink: 1 }} />;
  const problem = error && <Problem {...button} slim={rows.length > 0} host={host.id} error={error} busy={isFetching} onRetry={() => void refetch()} />;
  const title = choosing.header || <Header theme={theme} title={root?.number ?? current.number} detail={["BOM", root?.version || current.version, all && t("{0} direct", all.length)].filter(Boolean).join(" · ")}
      before={<IconButton {...button} icon="ArrowLeft" label={visit.parent ? t("Parent BOM") : t("Back##2")} onPress={back} />}>
      {isFetching && !compact && <ActivityIndicator size="small" color={ink(c)} />}
      {!compact && field}
      {compact && <IconButton {...button} icon={searching ? "SearchX" : "Search"} label={searching ? t("Close search") : t("Search direct part numbers")} disabled={!all?.length} onPress={() => { if (query) filter(""); setSearching(!searching); }} />}
      <IconButton {...button} icon="ListChecks" label={picked.picks ? t("Done selecting") : t("Select multiple")} disabled={!rows.length} onPress={picked.picks ? picked.clear : picked.start} />
      {!compact && <IconButton {...button} icon="RefreshCw" label={t("Refresh BOM")} disabled={isFetching} onPress={() => void refetch()} />}
      {visit.parent && <IconButton {...button} icon="X" label={t("Close BOM")} onPress={close} />}
    </Header>;
  const head = <>
    {!!source && <Text numberOfLines={2} style={{ ...muted, paddingHorizontal: inset, paddingBottom: 6 }}>{t("Selected part · {0}{1}", source, !match && root ? t(" · No single matching part number") : "")}</Text>}
    {rows.length > 0 && problem}
    {!compact && !!all?.length && <View style={{ ...line, height: 28, gap: 12, paddingHorizontal: inset }}>
      {COLUMNS.map(([by, name, box]) => <Text key={by} accessibilityRole="button" accessibilityLabel={name + (order?.by !== by ? t(" sort") : order.descending ? t(" descending") : t(" ascending"))} numberOfLines={1} onPress={() => sort(by)}
        style={{ ...muted, ...box, fontWeight: "600", ...order?.by === by && { color: ink(c) } }}>{name}{order?.by === by ? order.descending ? " ↓" : " ↑" : ""}</Text>)}
      <Text style={{ ...muted, width: 30, textAlign: "center", fontWeight: "600" }}>{t("Child")}</Text>
    </View>}
  </>;
  const own = {
    ref: (view: unknown) => { list.current = view as NativeList<BomRow> | null; }, scrollEventThrottle: 64,
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => { if (!restore.current) offset.current = Math.max(0, event.nativeEvent.contentOffset.y); },
    onContentSizeChange: (_: number, drawn: number) => {
      if (!drawn || !restore.current || !rows.length || !list.current) return;
      offset.current = Math.min(restore.current, (rows.length - 1) * height);
      restore.current = 0;
      list.current.scrollToOffset({ offset: offset.current, animated: false });
    },
  };
  const rowAt = (y: number) => Math.max(0, Math.min(rows.length - 1, Math.floor(y / height)));
  const tells = { row: rowAt, pick: (first: number, last: number) => picked.span(rows.slice(first, last + 1).map(itemOf)), mark: (y: number) => rows[rowAt(y)]?.[1].slice(0, 14) ?? "" };
  return <View style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0, zIndex: 5, backgroundColor: paint.ground }}>
    <WcPage theme={theme} compact={compact} host={host.id} still={!!picked.picks || focused} title={title} field={compact && field} head={head} foot={choosing.bar}>
    <View ref={keys.ref} style={{ flex: 1 }}><Floated own={own} tells={tells}>{({ top, bottom, hold, list }) => <FlatList {...list} data={rows} windowSize={5} keyboardShouldPersistTaps="handled" style={{ flex: 1 }}
      getItemLayout={evenRows(height, top)}
      keyExtractor={(r, i) => r[0] + "-" + i}
      contentContainerStyle={{ flexGrow: 1, paddingTop: top, paddingBottom: (compact ? 16 : 0) + bottom }} ListEmptyComponent={problem || <Nothing theme={theme} busy={isFetching} icon={query ? "SearchX" : "Boxes"} text={isFetching ? t("Loading BOM") : !root ? t("No part number matched this drawing.") : query ? t("No match in {0} direct {0|item|items}. Deeper levels weren't searched.", all?.length ?? 0) : t("No child parts.")} />}
      renderItem={({ item: row, index }) => {
        const [, number, name, version, vendor, quantity] = row, chosen = picked.has(itemOf(row)), pick = () => picked.toggle(itemOf(row)), at = keys.at === index, count = quantity || "—", mine = row === match && <Badge theme={theme} label={t("Select")} tone="accent" />;
        const below = <IconButton {...button} icon="Boxes" label={t("Child BOM")} name={t("{0} child BOM", number)} onPress={() => navigate(row, true)} />;
        return <BlockRow {...cursorRow(at)} colors={c} compact={compact} on={chosen || at && !picked.picks} accessibilityLabel={[number, name !== number && name, quantity && t("{0} {0|item|items}", quantity), picked.picks && t("Select")].filter(Boolean).join(", ")} aria-selected={chosen}
          line={index < rows.length - 1 && 66} onPress={picked.picks ? pick : () => navigate(row)} onLongPress={() => { picked.hold(itemOf(row)); hold?.(index); }} style={{ ...rowPlace(compact, height), paddingVertical: 0, ...at && picked.picks && !chosen && { backgroundColor: paint.over }, ...compact ? { paddingRight: 2 } : { gap: 12 } }}>
          {compact ? <>
            <Lead {...button} picked={picked.picks && chosen}><Text numberOfLines={1} style={{ color: c.foreground, fontSize: count.length > 2 ? size.small : size.text, fontWeight: "600" }}>×{count}</Text></Lead>
            <RowBody theme={theme} strong middle title={number} detail={<About style={muted} name={[(picked.picks || count.length > 3) && "×" + count, name !== number && name].filter(Boolean).join(" · ")} more={[version, vendor]} />} end={<>{mine}{below}</>} />
          </> : <>
            {COLUMNS.map(([by, , box]) => <View key={by} style={{ ...line, ...box, gap: 8, minWidth: 0 }}>
              {by === 1 && picked.picks && <PickMark theme={theme} on={chosen} size={16} />}
              {by === 1 && mine}
              <Text numberOfLines={1} ellipsizeMode={by === 1 ? "middle" : "tail"} style={{ flex: 1, textAlign: by === 5 ? "right" : "left", fontSize: size.text, fontWeight: by === 1 ? "600" : "400", color: by === 3 || by === 4 ? c.foregroundMuted : c.foreground }}>
                {by === 2 && name === number ? "" : by === 5 ? count : row[by]}</Text>
            </View>)}
            {below}
          </>}
        </BlockRow>;
      }} />}</Floated></View>
    </WcPage>
    {drawings.view}
  </View>;
}
