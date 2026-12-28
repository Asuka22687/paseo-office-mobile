import { useRpc } from "../../../host/client";
import { FlatList, Icon } from "../../../host/ui";
import { useQuery } from "@tanstack/react-query";
import { memo, type ReactElement, type RefObject, useMemo, useRef, useState } from "react";
import { Image, PixelRatio, Text, View } from "react-native";
import { canPreview, type FolderEntry, thumbnailsRpc } from "../../../core/shared/folders";
import { blockColors, blockOf, corner, ink, reading, RowBody, RowLine, rowPlace, Tile, type } from "../../../kit/design/look";
import { fileSize } from "../../../kit/design/ui";
import { fileIcon } from "../../../kit/files/icons";
import { modified, columnCount, type FolderView, isGrid, isLong, photoSize, rowHeight, secondLine, type Sort, SORT_LABELS, type FolderRow, typeOf } from "../../../kit/files/model";
import type { NativeColors } from "../../../kit/design/native";
import { horizontal, Press, unmarked } from "../../../kit/files/parts";
import { photoLoader } from "./photos";
import { cursorRow } from "../../../kit/web";
import { evenRows, useKeptScroll } from "../../../kit/files/scroll";
import { itemAt } from "../../../kit/offsets";
import { useFloat } from "../../../kit/design/float";
import { useStable } from "../../../kit/use-stable";
import { t } from "../../../core/shared/words";

/** What every row of a list gets. */
type Shared = {
  colors: NativeColors; compact: boolean; host: string; view: FolderView; windows: boolean;
  /** Several items are being picked: a tap marks this one. */
  picking: boolean;
  onPress(row: FolderRow): void; onMenu(row: FolderRow, x: number, y: number): void;
};
type RowProps = Shared & { row: FolderRow; selected: boolean; height: number; last: boolean; /** For its name. */ lines: number;
  /** The keys of a computer are at it. */
  cursor: boolean };
/** The columns of a table, for the text size the user reads. */
const columnsOf = (theme: NativeColors["theme"]) => ({ name: { flex: 1, minWidth: 0 }, modified: { width: Math.round(96 * reading(theme)) }, size: { width: Math.round(62 * reading(theme)), alignItems: "flex-end" as const } });
const LIST_TOP = 4;

/** Rows are made anew with every listing. What they hold decides whether one is drawn again, so a refresh draws only what changed. */
function same(a: object, b: object): boolean {
  const keys = Object.keys(a) as (keyof typeof a)[];
  return keys.length === Object.keys(b).length && keys.every(key => Object.is(a[key], b[key]) || 
    ["row", "entry"].includes(key) && !!a[key] && !!b[key] && same(a[key], b[key]));
}

/** The row the keys of a computer are at looks like a picked one, until some are picked. */
const marked = (c: NativeColors, { selected, cursor, picking }: Pick<RowProps, "selected" | "cursor" | "picking">) =>
  ({ active: selected || cursor, tint: selected || cursor && !picking ? blockColors(c).on : blockColors(c).over });
const placeIcon = (row: FolderRow) => row.place === "drive" ? "HardDrive" : row.place === "network" ? "Network" : "Folder";

const Mark = ({ colors: c, selected, size }: { colors: NativeColors; selected: boolean; size: number }) =>
  <Icon name={selected ? "CircleCheckBig" : "Circle"} size={size} color={selected ? ink(c) : c.foregroundMuted} />;

type Load = ReturnType<typeof photoLoader>;
function Photo({ host, entry, load, size, row }: { host: string; entry: FolderEntry; load: Load; size: number; /** At the head of a row, which it fills. */ row: boolean }) {
  const { data } = useQuery({
    queryKey: ["folder-thumb", host, entry.path, entry.modifiedAt, entry.size, row],
    queryFn: ({ signal }) => load(entry.path, signal), staleTime: 60000, gcTime: 30000, retry: false, refetchOnWindowFocus: false,
  });
  if (!data) return <Icon icon={fileIcon(entry.name)} size={Math.min(size, row ? 22 : 42)} />;
  return <Image source={{ uri: "data:image/jpeg;base64," + data }} resizeMode={size > 24 && row ? "cover" : "contain"} fadeDuration={0} style={{ width: size, height: size, borderRadius: size > 24 && row ? corner.card : 5 }} />;
}

const Cell = memo(function Cell(props: RowProps & { load: Load; width: number }) {
  const { row, colors: c, compact, host, view, windows, picking, selected, cursor, height, last, lines, width, load, onPress, onMenu } = props;
  const e = row.entry, folder = e.kind === "directory", grid = isGrid(view), phone = compact && !grid, details = view === "details", size = type(c.theme, compact), col = columnsOf(c.theme);
  const photo = !folder && windows && canPreview(e.name), imageSize = grid ? photoSize(width) : compact ? photo ? 40 : 24 : 18, iconSize = !grid ? imageSize - (compact ? 2 : 0) : compact ? Math.min(imageSize * 0.6, 64) : Math.min(imageSize * 0.75, 88), muted = { fontSize: size.small, color: c.foregroundMuted };
  const bytes = folder ? e.count === undefined ? "" : t("{0} {0|item|items}", e.count.toLocaleString()) : e.modifiedAt || e.size ? fileSize(e.size) : "";
  const where = !!row.where && <Text numberOfLines={1} ellipsizeMode="head" style={muted}>{row.where}</Text>;
  const picture = <View style={{ width: imageSize, height: imageSize, alignItems: "center", justifyContent: "center" }}>
    {picking && !grid && !phone ? null : folder ? <Icon name={placeIcon(row)} color={ink(c)} size={iconSize} /> :
      photo ? <Photo host={host} entry={e} size={imageSize} load={load} row={!grid} /> : <Icon icon={fileIcon(e.name)} size={iconSize} />}
    {!folder && /\.lnk$/i.test(e.name) && <View style={{ position: "absolute", bottom: 0, left: 0, backgroundColor: c.surface1, borderRadius: corner.small }}>
      <Icon name="ArrowUpRight" size={14} color={ink(c)} />
    </View>}
    {picking && !phone && <View style={grid && { position: "absolute", top: 0, right: 0, backgroundColor: c.surface1, borderRadius: corner.pill }}><Mark colors={c} selected={selected} size={20} /></View>}
  </View>;
  const press = { ...cursorRow(cursor), label: e.name, "aria-selected": selected, ...marked(c, props), onPress: () => onPress(row), onMenu: (x: number, y: number) => onMenu(row, x, y) };
  // A phone has no room for columns: the date and size go under the name.
  if (phone) return <Press {...press} style={{ ...horizontal, ...rowPlace(true, height), gap: 12, paddingLeft: 8, paddingRight: 14 }}>
    <RowBody theme={c.theme} icon={<Tile colors={c} tint={folder ? ink(c) : undefined}>{picture}</Tile>} title={e.name} middle lines={lines}
      detail={<>{where}{details && !row.place && <View style={{ ...horizontal, gap: 8 }}><Text numberOfLines={1} style={{ ...muted, flex: 1 }}>{e.modifiedAt ? modified(e.modifiedAt) : " "}</Text><Text style={muted}>{bytes}</Text></View>}</>}
      end={picking && !row.place ? <Mark colors={c} selected={selected} size={22} /> : folder && !details && <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />} />
    {!last && <RowLine colors={c} from={60} />}
  </Press>;
  return <Press {...press} style={grid ? { width, padding: 4, borderRadius: corner.card, gap: 4, alignItems: "center", height } : { ...horizontal, ...rowPlace(false, height), paddingHorizontal: 10, gap: 10 }}>
    {picture}
    <View style={grid ? { width: "100%" } : col.name}>
      <Text numberOfLines={grid ? 2 : 1} ellipsizeMode="middle" style={[{ color: c.foreground }, grid ? { fontSize: size.small, textAlign: "center" } : { fontSize: size.name, ...unmarked }]}>{e.name}</Text>
      {!grid && where}
    </View>
    {details && <>
      <Text numberOfLines={1} style={[col.modified, muted]}>{!!e.modifiedAt && modified(e.modifiedAt)}</Text>
      <Text numberOfLines={1} style={[{ width: col.size.width, textAlign: "right" }, muted]}>{bytes}</Text>
    </>}
  </Press>;
}, same);

/** As wide as the last list was, so that a new tab is drawn at once and not only after a layout. */
let lastWidth = 0;
/** How wide the list of one tab is, for as long as the tab is there: each folder has a list of its own. */
export const useWidth = () => useRef(lastWidth);

/** The items of a folder or the matches of a search, in any view. Drawn again only for what it is given, and not for a menu, a copy that goes on or words typed in the chat. */
export const Explorer = memo(function Explorer({ rows, wide, footer, empty, pull, scroll, reveal, onReveal, cursor, onSpan, isSelected, sort, descending, selectSort, ...props }: Shared & {
  rows: FolderRow[]; wide: RefObject<number>; footer?: ReactElement;
  /** What stands where there are no rows. */
  empty?: ReactElement;
  /** Reads the folder again when a phone's list is pulled down. */
  pull?: { refreshing: boolean; onRefresh(): void };
  /** Names this list for the place it was left at. */
  scroll: string;
  /** A row to begin at, until `onReveal`. */
  reveal?: string | null; onReveal?(): void;
  /** The row the keys of a computer are at. */
  cursor?: string | null;
  /** What a finger was pulled over. */
  onSpan(entries: FolderEntry[]): void; isSelected(path: string): boolean; sort: Sort; descending: boolean; selectSort(sort: Sort): void;
}) {
  const { view, colors: c, compact } = props, grid = isGrid(view), row = !grid, col = columnsOf(c.theme);
  const [width, setWidth] = useState(wide.current);
  const read = useRpc(thumbnailsRpc);
  const load = useMemo(() => photoLoader(input => read(row ? { ...input, size: "row" } : input)), [read, row]);
  const columns = columnCount(view, width), cell = Math.floor(width / columns);
  const height = rowHeight(view, cell, PixelRatio.getFontScale() * reading(c.theme), compact, row && rows[0]?.where !== undefined && rows.some(item => item.where));
  // Long names are common, and what tells two files apart is often at their end.
  const font = PixelRatio.getFontScale(), edges = useMemo(() => {
    if (!compact || view !== "details") return null;
    const room = (width - blockOf(true).edge * 2 - 74) / (type(c.theme, true).name * font), more = secondLine(font * reading(c.theme));
    let at = 0;
    return [0, ...rows.map(({ entry }) => at += height + (isLong(entry.name, room) ? more : 0))];
  }, [rows, width, height, compact, view, font, c.theme]);
  const rowAt = (y: number) => edges ? itemAt(edges, y) : Math.floor(y / height) * columns;
  const index = reveal ? rows.findIndex(item => item.entry.path === reveal) : -1;
  const kept = useKeptScroll(scroll + "|" + view, index < 0 ? -1 : Math.floor(index / columns), onReveal, height / columns);
  /** The row that was held, and where it was then: the list may be read again while the finger goes on. */
  const held = useRef({ path: "", at: -1 }), whereOf = (path: string) => rows.findIndex(({ entry }) => entry.path === path);
  const onPull = (first: number, last: number) => {
    const { path, at } = held.current, now = rows[at]?.entry.path === path ? at : whereOf(path), from = now < 0 ? at : now, to = first === at ? last : first;
    onSpan(rows.slice(Math.min(from, to), Math.max(from, to) + 1).filter(row => !row.place).map(row => row.entry));
  };
  const float = useFloat(kept, { mark: y => {
    const entry = rows[Math.max(0, Math.min(rows.length - 1, rowAt(y)))]?.entry;
    return !entry ? "" : sort === "modified" ? modified(entry.modifiedAt) : sort === "size" ? fileSize(entry.size) : sort === "type" ? typeOf(entry).toUpperCase() || (entry.kind === "file" ? t("File") : t("Folder")) : [...entry.name][0].toUpperCase();
  }, row: (y, x) => Math.max(0, Math.min(rows.length - 1, rowAt(y) + Math.min(columns - 1, Math.floor(x / cell)))), pick: onPull }), top = float.top + (grid ? 0 : LIST_TOP);
  // A row that did not change is the one of an earlier reading or order, and is told by its path.
  const onMenu = useStable<Parameters<Shared["onMenu"]>, void>((row, x, y) => { props.onMenu(row, x, y); if (!row.place) float.hold?.((held.current = { path: row.entry.path, at: whereOf(row.entry.path) }).at); });
  return <View style={{ flex: 1, minHeight: 0, paddingTop: compact ? 0 : 6 }} onLayout={({ nativeEvent: { layout } }) => {
    // Behind another tab it has no width. The list stays as it is, or it would begin at the top when the user is back.
    if (layout.width >= 1) setWidth(lastWidth = wide.current = Math.floor(layout.width));
  }}>
    {view === "details" && !compact && <View style={[horizontal, { gap: 10, paddingHorizontal: blockOf(false).edge + 10 }]}>
      {(["name", "modified", "size"] as const).map(field => <Press key={field} label={SORT_LABELS[field] + (sort === field ? descending ? t(" descending") : t(" ascending") : t(" sort"))}
        style={{ ...col[field], height: 28, justifyContent: "center", borderRadius: corner.small }} onPress={() => selectSort(field)}>
        <Text numberOfLines={1} style={{ fontSize: type(c.theme, false).small, fontWeight: "600", color: sort === field ? ink(c) : c.foregroundMuted }}>
          {SORT_LABELS[field]}{sort === field ? descending ? " ↓" : " ↑" : ""}
        </Text>
      </Press>)}
    </View>}
    {width > 0 && <FlatList key={view + columns} {...float.list} data={rows} numColumns={columns} keyExtractor={item => item.entry.path}
      {...pull} ListEmptyComponent={empty} keyboardShouldPersistTaps="handled"
      ListFooterComponent={footer} contentContainerStyle={{ flexGrow: 1, paddingTop: top, paddingBottom: 20 + float.bottom }} getItemLayout={edges ? (_, index) => ({ length: edges[index + 1] - edges[index], offset: top + edges[index], index }) : evenRows(height, top)}
      initialNumToRender={Math.max(10, columns * 3)} windowSize={grid ? 5 : 9}
      maxToRenderPerBatch={grid ? 8 : 30} updateCellsBatchingPeriod={16}
      renderItem={({ item, index }) => {
        const high = edges ? edges[index + 1] - edges[index] : height, own = { ...props, onMenu, row: item, height: high, lines: edges && high === height ? 1 : 2, last: index === rows.length - 1, selected: isSelected(item.entry.path), cursor: cursor === item.entry.path };
        return <Cell {...own} load={load} width={cell} />;
      }} />}
  </View>;
});
