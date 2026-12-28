import { memo, type ReactNode } from "react";
import { Icon } from "../../../host/ui";
import { PanResponder, Platform, Text, type TextStyle, View, type ViewStyle } from "react-native";
import { type CellStyle, columnName, Holds, letterWidth, LOOK_STEP, type SheetInfo } from "../shared";
import { nearby } from "./looks";
import { DrawingLayer, type ImageSource } from "./drawings";
import {
  BLOCK_COLS, BLOCK_ROWS, type CellMap, colOfKey, EXCEL_GREEN, GRID_COLOR, HEADER_BG,
  HEADER_BORDER, keyOf, type Layout, type MergeIndex, firstMerge, mergeAt, type Range, rowOfKey, type SheetData,
} from "./model";
import { corner } from "../../../kit/design/tokens";

const isWeb = Platform.OS === "web";

export interface Hit {
  r: number;
  c: number;
  zone: "cell" | "row" | "col" | "corner";
}

export interface GridSelection {
  active: { r: number; c: number };
  /** Already grown to whole merged areas. */
  range: Range;
}

export interface GridEditing {
  r: number;
  c: number;
  text: string;
  /** Typed right into the cell, which shows the cursor then. */
  inCell?: boolean;
}

export interface BlockSpan {
  br0: number;
  br1: number;
  bc0: number;
  bc1: number;
}

type Edge = [number, string];

const FONT_FALLBACK = "'Malgun Gothic', 'Apple SD Gothic Neo', sans-serif";
const FILL: ViewStyle = { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 };

export type BlockSlots = Map<number, [row: number, col: number]>;

// ---------------------------------------------------------------------------------------------
// Drawing. Every native view costs time to create, so runs of equal fills and borders are merged
// and each text is a single Text view.

export interface DrawContext {
  sheet: SheetInfo;
  layout: Layout;
  styles: Map<number, CellStyle>;
  cells: CellMap;
  pending: Map<number, string>;
  /** Tells how each cell looks. */
  data: Pick<SheetData, "look" | "worn">;
  merges: MergeIndex;
  images: ImageSource;
}

const textStyleCache = new WeakMap<CellStyle, Map<number, TextStyle>>();

function textStyleOf(style: CellStyle, zoom: number): TextStyle {
  const byZoom = textStyleCache.get(style) ?? new Map<number, TextStyle>(), cached = byZoom.get(zoom);
  if (cached) return cached;
  const fontSize = Math.max(3, (style.size ?? 11) * (4 / 3) * zoom), line = [style.underline ? "underline" : "", style.strike ? "line-through" : ""].filter(Boolean).join(" ");
  const result: TextStyle = {
    fontSize,
    lineHeight: Math.max(4, Math.round(fontSize * 1.3)),
    color: style.color ?? "#000000",
    fontWeight: style.bold ? "700" : "400",
    fontStyle: style.italic ? "italic" : "normal",
    textAlign: style.h ?? "left",
    includeFontPadding: false,
    textAlignVertical: "center",
    ...(line && { textDecorationLine: line as TextStyle["textDecorationLine"] }),
    ...(isWeb && { fontFamily: style.font ? `'${style.font}', ${FONT_FALLBACK}` : FONT_FALLBACK, whiteSpace: style.wrap ? "pre-wrap" : "pre", wordBreak: "break-all", overflow: "hidden" } as TextStyle),
  };
  textStyleCache.set(style, byZoom.set(zoom, result));
  return result;
}

/** A place on the sheet, filled with a color or with what is in it. */
const at = (left: number, top: number, width: number, height: number, backgroundColor?: string): ViewStyle => ({ position: "absolute", left, top, width, height, backgroundColor });
const box = (key: string | number, ...place: Parameters<typeof at>) => <View key={key} style={at(...place)} />;
const lineWidth = (value: number, zoom: number) => Math.max(1, Math.round(value * Math.min(zoom, 1.5)));

function justifyOf(style: CellStyle): ViewStyle["justifyContent"] {
  if (style.v === "top") return "flex-start";
  if (style.v === "middle") return "center";
  return "flex-end";
}

/** About how wide a number or a date is, in its font size. */
function numberWidth(text: string, { font = "", bold }: CellStyle): number {
  let width = 0;
  for (const letter of text) width += letterWidth(letter);
  return width * (bold ? 1.04 : 1) * (isWeb && /calibri|narrow|times/i.test(font) ? 0.9 : 1);
}

/** The text of a cell, whose style index is `s` unless what it shows is not saved yet. */
function cellText(key: string, text: string, style: CellStyle, zoom: number, x: number, y: number, width: number, height: number, s = 0): ReactNode {
  let textStyle = textStyleOf(style, zoom);
  const pad = Math.max(1, Math.round(2 * zoom));
  const indent = (style.indent ?? 0) * 9 * zoom;
  const left = x + pad + (style.h !== "right" ? indent : 0);
  const innerWidth = Math.max(0, width - pad * 2 - indent);
  const holds = s % LOOK_STEP, number = holds !== Holds.TEXT && holds !== Holds.WORD;
  if (style.wrap && !number) {
    return (
      <View key={key} style={{ ...at(left, y, innerWidth, height), overflow: "hidden", justifyContent: justifyOf(style) }}>
        <Text style={textStyle}>{text}</Text>
      </View>
    );
  }
  if (number) {
    // Part of a number reads as another one. As in Excel a plain one loses decimals, and what still has no room shows as ####,
    // but smaller letters come first here, as a phone's are wider.
    const size = textStyle.fontSize as number, wide = innerWidth / size, whole = Number(text);
    if (holds === Holds.GENERAL && /^-?\d+\.\d+$/.test(text)) for (let places = text.length - text.indexOf(".") - 1; places > 0 && numberWidth(text, style) > wide;) text = whole.toFixed(--places).replace(/\.0*$|(\.\d*[1-9])0+$/, "$1");
    const room = wide / numberWidth(text, style);
    if (room < 0.6) text = "#".repeat(Math.max(1, Math.floor(innerWidth / (0.65 * size))));
    else if (room < 1) textStyle = { ...textStyle, fontSize: size * room };
  }
  // One line: place the Text itself at its final spot, with a fixed size so it needs no measuring.
  const lineHeight = textStyle.lineHeight ?? height;
  const h = Math.min(lineHeight, height);
  const top = style.v === "top" ? y : style.v === "middle" ? y + Math.round((height - h) / 2) : y + height - h - (height - h >= 2 ? 1 : 0);
  return (
    <Text key={key} numberOfLines={isWeb ? undefined : 1} ellipsizeMode="clip" style={[textStyle, at(left, top, innerWidth, h)]}>
      {text}
    </Text>
  );
}

/** The signs that letters are too thin for. */
const DRAWN: Record<string, string> = { "↑": "ArrowUp", "⚑": "Flag", "√": "Check", "×": "X", "!": "CircleAlert" };
/** The bar and the icon that a conditional format puts into a cell, and how much of its width the icon takes from the text. */
function dressing(key: string, { bar, icon, h, v, size = 11 }: CellStyle, text: boolean, zoom: number, x: number, y: number, width: number, height: number, out: ReactNode[]): number {
  if (bar) {
    const [from, to, color, line] = bar, room = width - 3;
    out.push(<View key={key + "b"} style={{ ...at(x + 1 + Math.round(from * room), y + 1, Math.max(1, Math.round((to - from) * room)), height - 3, color), ...(line && { borderWidth: 1, borderColor: line }) }} />);
  }
  if (!icon) return 0;
  const [sign, color, amount] = icon, side = Math.min(height - 2, Math.round(size * (4 / 3) * zoom)), free = text ? 0 : width - side - 4;
  const place = at(x + 2 + (h === "center" ? free / 2 : h === "right" ? free : 0), v === "top" ? y + 1 : v === "middle" ? y + (height - side) / 2 : y + height - side - 2, side, side);
  const drawn = DRAWN[sign];
  out.push(sign === "○" || sign === "□" ? (
    // So much of it is full.
    <View key={key + "i"} style={{ ...place, borderWidth: 1, borderColor: color, borderRadius: sign === "○" ? side : 1, overflow: "hidden", justifyContent: "flex-end" }}>
      <View style={{ height: `${amount}%`, backgroundColor: color }} />
    </View>
  ) : drawn ? <View key={key + "i"} style={{ ...place, transform: [{ rotate: `${amount}deg` }] }}><Icon name={drawn} size={side} color={color} /></View>
    : <Text key={key + "i"} style={{ ...place, fontSize: side * 0.9, lineHeight: side, color, textAlign: "center", includeFontPadding: false }}>{sign}</Text>);
  return side + 2;
}

/** Borders of one cell, for merged areas. */
function borderViews(key: string, { bt, bl, bb, br }: CellStyle, x: number, y: number, width: number, height: number, zoom: number, out: ReactNode[]) {
  for (const [side, edge] of [["t", bt], ["l", bl], ["b", bb], ["r", br]] as const) if (edge) {
    const w = lineWidth(edge[0], zoom), across = side === "t" || side === "b";
    const left = across ? x - 1 : side === "l" ? x - w : x + width - w, top = !across ? y - 1 : side === "t" ? y - w : y + height - w;
    out.push(box(key + side, left, top, across ? width + 1 : w, across ? w : height + 1, edge[1]));
  }
}

function addEdge(lines: Map<number, Map<number, Edge>>, line: number, index: number, edge: Edge | undefined) {
  if (!edge) return;
  const byIndex = lines.get(line) ?? new Map<number, Edge>(), existing = byIndex.get(index);
  if (!existing || existing[0] < edge[0]) lines.set(line, byIndex.set(index, edge));
}

/** Calls back once per run of consecutive indexes with the same edge. */
function edgeRuns(byIndex: Map<number, Edge>, emit: (first: number, last: number, edge: Edge) => void) {
  let first = 0, last = 0, edge: Edge | undefined;
  for (const index of [...byIndex.keys()].sort((a, b) => a - b)) {
    const next = byIndex.get(index)!;
    if (!edge || index !== last + 1 || next[0] !== edge[0] || next[1] !== edge[1]) {
      if (edge) emit(first, last, edge);
      first = index;
      edge = next;
    }
    last = index;
  }
  if (edge) emit(first, last, edge);
}

function isBlank(ctx: DrawContext, r: number, c: number): boolean {
  const key = keyOf(r, c);
  const pending = ctx.pending.get(key);
  if (pending !== undefined) return pending === "";
  if (mergeAt(ctx.merges, r, c)) return false;
  const cell = ctx.cells.get(key);
  // A formula that shows nothing still takes its cell.
  return !cell?.text && !cell?.input;
}

interface FillRect { x: number; y: number; w: number; h: number; color: string }

interface BlockProps {
  ctx: DrawContext;
  r0: number;
  r1: number;
  c0: number;
  c1: number;
  ox: number;
  oy: number;
  version: number;
}

/**
 * One block of cells. It redraws only when its own data, the layout or the sheet changes. Children
 * are keyed by position, not by cell, so when the grid hands this block a new place on the sheet the
 * existing native views are updated rather than destroyed and created again.
 */
const CellBlock = memo(
  function CellBlock({ ctx, r0, r1, c0, c1, ox, oy }: BlockProps) {
    const { layout, sheet, cells, styles, pending, merges } = ctx, changes = nearby(ctx.data.worn.changes, r0, r1, c0, c1);
    const { colX, rowY, zoom } = layout;
    const rects: FillRect[] = [];
    const texts: ReactNode[] = [];
    const across = new Map<number, Map<number, Edge>>();
    const down = new Map<number, Map<number, Edge>>();
    // Fill runs still open from the row above, by "first|last|color", to grow downwards.
    let open = new Map<string, FillRect>();
    for (let r = r0; r < r1; r++) {
      const height = rowY[r + 1] - rowY[r];
      if (height === 0) continue;
      const y = rowY[r] - oy;
      const next = new Map<string, FillRect>();
      let run: { first: number; last: number; color: string } | null = null;
      const flush = () => {
        if (!run) return;
        const runKey = `${run.first}|${run.last}|${run.color}`;
        const above = open.get(runKey);
        if (above && above.y + above.h === y) {
          above.h += height;
          next.set(runKey, above);
        } else {
          const rect = { x: colX[run.first] - ox, y, w: colX[run.last + 1] - colX[run.first], h: height, color: run.color };
          rects.push(rect);
          next.set(runKey, rect);
        }
        run = null;
      };
      for (let c = c0; c < c1; c++) {
        const width = colX[c + 1] - colX[c];
        if (width === 0) continue;
        const key = keyOf(r, c), edit = pending.get(key);
        if (!changes && !cells.has(key) && edit === undefined || mergeAt(merges, r, c)) {
          flush();
          continue;
        }
        const { style, text, s } = ctx.data.look(r, c, changes);
        if (style.bg) {
          if (run && run.color === style.bg && run.last === c - 1) run.last = c;
          else {
            flush();
            run = { first: c, last: c, color: style.bg };
          }
        } else flush();
        addEdge(across, r, c, style.bt);
        addEdge(across, r + 1, c, style.bb);
        addEdge(down, c, r, style.bl);
        addEdge(down, c + 1, r, style.br);
        const x = colX[c] - ox, icon = dressing(`d${texts.length}`, style, !!text, zoom, x, y, width, height, texts);
        if (text) {
          // Text that is not wrapped runs on over empty neighbours, as in Excel, and a number never does.
          const runs = !style.wrap && s % LOOK_STEP === Holds.TEXT, { across: over } = style;
          // Or it stands in the middle of its cell and the empty ones behind it that are formatted for that.
          const free = (to: number) => isBlank(ctx, r, to) && (!over || !!styles.get(cells.get(keyOf(r, to))?.s ?? -1)?.across);
          let before = 0, behind = 0;
          if (runs && style.h !== "right") for (let to = c + 1; to < sheet.cols && to - c < 40 && free(to); to++) behind = colX[to + 1] - colX[c + 1];
          if (runs && !over && style.h && style.h !== "left") for (let to = c - 1; to >= 0 && c - to < 40 && free(to); to--) before = colX[c] - colX[to];
          // What stands in the middle stays there.
          if (!over && style.h === "center") before = behind = Math.min(before, behind);
          texts.push(cellText(`t${texts.length}`, text, style, zoom, x - before + icon, y, before + width + behind - icon, height, s));
        }
        if (edit !== undefined) {
          // An unsaved cell gets a small green corner, like a comment marker.
          const mark = Math.max(4, Math.round(5 * zoom));
          texts.push(<View key={`m${texts.length}`} style={{ ...at(x + width - mark - 1, y, mark, mark, EXCEL_GREEN), borderBottomLeftRadius: mark }} />);
        }
      }
      flush();
      open = next;
    }
    const borders: ReactNode[] = [];
    for (const [line, byCol] of across) edgeRuns(byCol, (first, last, [width, color]) => {
      const w = lineWidth(width, zoom);
      borders.push(box(`b${borders.length}`, colX[first] - 1 - ox, rowY[line] - w - oy, colX[last + 1] - colX[first] + 1, w, color));
    });
    for (const [line, byRow] of down) edgeRuns(byRow, (first, last, [width, color]) => {
      const w = lineWidth(width, zoom);
      borders.push(box(`b${borders.length}`, colX[line] - w - ox, rowY[first] - 1 - oy, w, rowY[last + 1] - rowY[first] + 1, color));
    });
    // Its own native container, never flattened away, so new cells are plain additions to a view
    // that already exists. Without it Android could miss cells added to a block that mounted empty.
    return (
      <View collapsable={false} pointerEvents="none" style={FILL}>
        {rects.map(({ x, y, w, h, color }, index) => box(`f${index}`, x, y, w, h, color))}
        {borders}
        {texts}
      </View>
    );
  },
  (a, b) =>
    a.ctx === b.ctx && a.r0 === b.r0 && a.r1 === b.r1 && a.c0 === b.c0 && a.c1 === b.c1 && a.ox === b.ox && a.oy === b.oy && a.version === b.version,
);

interface AreaProps {
  layout: Layout;
  r0: number;
  r1: number;
  c0: number;
  c1: number;
  ox: number;
  oy: number;
}

/** Gridlines for the whole visible area, so they show even before a block's cells are drawn. */
const GridLines = memo(function GridLines({ layout, r0, r1, c0, c1, ox, oy }: AreaProps) {
  const { colX, rowY } = layout;
  const left = colX[c0] - ox;
  const width = colX[c1] - colX[c0];
  const top = rowY[r0] - oy;
  const height = rowY[r1] - rowY[r0];
  const out: ReactNode[] = [];
  for (let r = r0; r < r1; r++) if (rowY[r + 1] !== rowY[r]) out.push(box(`h${r}`, left, rowY[r + 1] - 1 - oy, width, 1, GRID_COLOR));
  for (let c = c0; c < c1; c++) if (colX[c + 1] !== colX[c]) out.push(box(`v${c}`, colX[c + 1] - 1 - ox, top, 1, height, GRID_COLOR));
  return <>{out}</>;
});

/** Merged areas, drawn over the blocks so one area can span several. */
const MergeLayer = memo(function MergeLayer({ ctx, r0, r1, c0, c1, ox, oy }: AreaProps & { ctx: DrawContext; revision: number }) {
  const { layout, sheet } = ctx;
  const { list } = ctx.merges;
  if (!list.length) return null;
  const { colX, rowY, zoom } = layout;
  const out: ReactNode[] = [];
  for (let i = firstMerge(ctx.merges, r0); i < list.length; i++) {
    const [mr1, mc1, mr2, mc2] = list[i];
    if (mr1 >= r1) break;
    if (mr2 < r0 || mc2 < c0 || mc1 >= c1) continue;
    const x = colX[mc1] - ox;
    const y = rowY[mr1] - oy;
    const width = colX[mc2 + 1] - colX[mc1];
    const height = rowY[mr2 + 1] - rowY[mr1];
    if (width === 0 || height === 0) continue;
    const key = keyOf(mr1, mc1);
    const { style, text, s } = ctx.data.look(mr1, mc1);
    const edges: CellStyle = { bt: style.bt, bl: style.bl, bb: ctx.data.look(mr2, mc1).style.bb ?? style.bb, br: ctx.data.look(mr1, mc2).style.br ?? style.br };
    out.push(box(`m${key}`, x, y, width, height, style.bg ?? "#FFFFFF"));
    if (sheet.gridLines && !edges.bb) out.push(box(`mgb${key}`, x, y + height - 1, width, 1, GRID_COLOR));
    if (sheet.gridLines && !edges.br) out.push(box(`mgr${key}`, x + width - 1, y, 1, height, GRID_COLOR));
    borderViews(`mb${key}`, edges, x, y, width, height, zoom, out);
    const icon = dressing(`md${key}`, style, !!text, zoom, x, y, width, height, out);
    if (text) out.push(cellText(`mt${key}`, text, style, zoom, x + icon, y, width - icon, height, s));
  }
  return <>{out}</>;
});

/** Find results: a yellow wash on each visible match, orange on the current one. */
function MarkLayer({ layout, marks, r0, r1, c0, c1, ox, oy }: AreaProps & { marks: Map<number, boolean> }) {
  const { colX, rowY } = layout;
  const out: ReactNode[] = [];
  for (const [key, current] of marks) {
    const r = rowOfKey(key), c = colOfKey(key);
    if (r < r0 || r >= r1 || c < c0 || c >= c1) continue;
    out.push(box(key, colX[c] - ox, rowY[r] - oy, colX[c + 1] - colX[c], rowY[r + 1] - rowY[r], current ? "rgba(255, 150, 0, 0.45)" : "rgba(255, 225, 0, 0.38)"));
    if (out.length > 1500) break;
  }
  return <>{out}</>;
}

function SelectionLayer({ ctx: { layout: { colX, rowY, zoom } }, selection: { range }, editing, activeArea: active, editStyle, ox, oy, handles }: Pick<RegionProps, "ctx" | "selection" | "editing" | "activeArea" | "editStyle"> & { ox: number; oy: number; handles: ReactNode }) {
  const edges = ({ r1, c1, r2, c2 }: Range) => [colX[c1] - ox, colX[c2 + 1] - ox, rowY[r1] - oy, rowY[r2 + 1] - oy];
  const [x1, x2, y1, y2] = edges(range), [ax1, ax2, ay1, ay2] = edges(active), multi = ax1 !== x1 || ax2 !== x2 || ay1 !== y1 || ay2 !== y2;
  const shade = (left: number, top: number, right: number, bottom: number) => <View pointerEvents="none" style={at(left, top, right - left, bottom - top, "rgba(33, 115, 70, 0.14)")} />;
  return (
    <View pointerEvents="box-none" style={FILL}>
      {multi ? <>{shade(x1, y1, x2, ay1)}{shade(x1, ay2, x2, y2)}{shade(x1, ay1, ax1, ay2)}{shade(ax2, ay1, x2, ay2)}</> : null}
      {editing ? (
        <View pointerEvents="none" style={{ position: "absolute", left: ax1, top: ay1, minWidth: ax2 - ax1, height: ay2 - ay1, backgroundColor: editStyle.bg ?? "#FFFFFF", justifyContent: justifyOf(editStyle), paddingHorizontal: Math.max(1, Math.round(2 * zoom)) }}>
          <Text numberOfLines={1} style={textStyleOf(editStyle, zoom)}>{editing.text}{editing.inCell ? "\u258f" : ""}</Text>
        </View>
      ) : null}
      <View pointerEvents="none" style={{ ...at(x1 - 1, y1 - 1, x2 - x1 + 2, y2 - y1 + 2), borderWidth: 2, borderColor: EXCEL_GREEN }} />
      {multi ? <View pointerEvents="none" style={{ ...at(ax1, ay1, ax2 - ax1, ay2 - ay1), borderWidth: 1, borderColor: EXCEL_GREEN }} /> : null}
      {handles}
    </View>
  );
}

type Responder = ReturnType<typeof PanResponder.create>;

function Handle({ x, y, responder }: { x: number; y: number; responder: Responder }) {
  const size = 40;
  return (
    <View {...responder.panHandlers} style={{ ...at(x - size / 2, y - size / 2, size, size), alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: 14, height: 14, borderRadius: corner.pill, backgroundColor: "#FFFFFF", borderWidth: 2, borderColor: EXCEL_GREEN }} />
    </View>
  );
}

export function blockSpanOf(start: number, end: number, size: number): [number, number] {
  return [Math.floor(start / size), Math.floor(Math.max(start, end - 1) / size)];
}

interface RegionProps {
  ctx: DrawContext;
  rows: [number, number];
  cols: [number, number];
  /** Blocks to consider; the region draws their overlap with its own rows and columns. */
  span: BlockSpan;
  /** Null draws every block in the span. */
  slots: BlockSlots | null;
  versionOf(row: number): number;
  revision: number;
  selection: GridSelection;
  editing: GridEditing | null;
  activeArea: Range;
  editStyle: CellStyle;
  handles: { start: Responder; end: Responder } | null;
  marks: Map<number, boolean> | null;
}

export function Region({ ctx, rows, cols, span, slots, versionOf, revision, selection, editing, activeArea, editStyle, handles, marks }: RegionProps) {
  const { colX, rowY } = ctx.layout;
  const ox = colX[cols[0]];
  const oy = rowY[rows[0]];
  const [rb0, rb1] = blockSpanOf(rows[0], rows[1], BLOCK_ROWS);
  const [cb0, cb1] = blockSpanOf(cols[0], cols[1], BLOCK_COLS);
  const firstRow = Math.max(rb0, span.br0);
  const lastRow = Math.min(rb1, span.br1);
  const firstCol = Math.max(cb0, span.bc0);
  const lastCol = Math.min(cb1, span.bc1);
  const blocks: ReactNode[] = [];
  const block = (key: number | string, br: number, bc: number) => {
    const r0 = Math.max(br * BLOCK_ROWS, rows[0]);
    const r1 = Math.min((br + 1) * BLOCK_ROWS, rows[1]);
    const c0 = Math.max(bc * BLOCK_COLS, cols[0]);
    const c1 = Math.min((bc + 1) * BLOCK_COLS, cols[1]);
    if (r0 >= r1 || c0 >= c1) return;
    // A block whose rows have not loaded draws nothing; it mounts once its data is there, rather
    // than mounting empty and filling in later.
    const version = versionOf(r0);
    if (version === 0) return;
    blocks.push(<CellBlock key={key} ctx={ctx} r0={r0} r1={r1} c0={c0} c1={c1} ox={ox} oy={oy} version={version} />);
  };
  if (slots) slots.forEach(([br, bc], key) => block(key, br, bc));
  else for (let br = firstRow; br <= lastRow; br++) for (let bc = firstCol; bc <= lastCol; bc++) block(`${br}:${bc}`, br, bc);
  const area: AreaProps = {
    layout: ctx.layout,
    r0: Math.max(rows[0], firstRow * BLOCK_ROWS),
    r1: Math.min(rows[1], (lastRow + 1) * BLOCK_ROWS),
    c0: Math.max(cols[0], firstCol * BLOCK_COLS),
    c1: Math.min(cols[1], (lastCol + 1) * BLOCK_COLS),
    ox,
    oy,
  };
  if (area.r0 >= area.r1 || area.c0 >= area.c1) return null;
  const { range } = selection;
  const inRegion = (r: number, c: number) => r >= rows[0] && r < rows[1] && c >= cols[0] && c < cols[1];
  const handleViews: ReactNode[] = [];
  if (handles && inRegion(range.r1, range.c1)) handleViews.push(<Handle key="hs" x={colX[range.c1] - ox} y={rowY[range.r1] - oy} responder={handles.start} />);
  if (handles && inRegion(range.r2, range.c2)) handleViews.push(<Handle key="he" x={colX[range.c2 + 1] - ox} y={rowY[range.r2 + 1] - oy} responder={handles.end} />);
  const touchesRegion = range.r2 >= rows[0] && range.r1 < rows[1] && range.c2 >= cols[0] && range.c1 < cols[1];
  return (
    <>
      {/* Nothing in here takes touches, which keeps hit testing cheap. */}
      <View pointerEvents="none" style={FILL}>
        {ctx.sheet.gridLines ? <GridLines {...area} /> : null}
        {blocks}
        <MergeLayer {...area} ctx={ctx} revision={revision} />
        {/* Pictures float over the cells, as in Excel. */}
        <DrawingLayer {...area} drawings={ctx.sheet.drawings} images={ctx.images} />
        {marks && marks.size > 0 ? <MarkLayer {...area} marks={marks} /> : null}
      </View>
      {touchesRegion ? (
        <SelectionLayer {...{ ctx, selection, activeArea, editStyle, ox, oy }} editing={editing && inRegion(editing.r, editing.c) ? editing : null} handles={handleViews} />
      ) : null}
    </>
  );
}

interface HeaderProps {
  columns?: boolean;
  layout: Layout;
  from: number;
  to: number;
  /** Height of column headers, width of row headers. */
  size: number;
  selFrom: number;
  selTo: number;
  full: boolean;
}

const headerCell: ViewStyle = { position: "absolute", borderRightWidth: 1, borderBottomWidth: 1, borderColor: HEADER_BORDER, alignItems: "center", justifyContent: "center", overflow: "hidden" };

function headerText(label: string, on: boolean, zoom: number) {
  return (
    <Text numberOfLines={1} style={{ fontSize: Math.max(8, 11 * Math.min(zoom, 1.6)), color: on ? EXCEL_GREEN : "#444444", fontWeight: on ? "700" : "400" }}>
      {label}
    </Text>
  );
}

export const Headers = memo(function Headers({ columns, layout, from, to, size, selFrom, selTo, full }: HeaderProps) {
  const offsets = columns ? layout.colX : layout.rowY;
  const selected = full ? "#BFDCC8" : "#D9EBDF";
  const out: ReactNode[] = [];
  for (let i = from; i < to; i++) {
    const length = offsets[i + 1] - offsets[i];
    if (length === 0) continue;
    const start = offsets[i] - offsets[from];
    const on = i >= selFrom && i <= selTo;
    const backgroundColor = on ? selected : HEADER_BG;
    const style = columns
      ? { left: start, top: 0, width: length, height: size, backgroundColor }
      : { left: 0, top: start, width: size, height: length, backgroundColor };
    out.push(
      <View key={i} style={[headerCell, style]}>
        {headerText(columns ? columnName(i) : String(i + 1), on, layout.zoom)}
      </View>,
    );
  }
  return <>{out}</>;
});
