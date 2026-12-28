import type { Area, CellStyle } from "../shared";
import { parseArea } from "./cells";
import type { Colors, Dress, Worn } from "./looks";
import { element, elements } from "./xml";

// The styles Excel puts on what was made with "Format as Table". A cell's own look goes before them.

/** What a part of a table wears, by the name the file has for the part. Of stripes, `size` rows or columns are one. */
export type Parts = Partial<Record<string, Dress & { size?: number }>>;
export interface Table {
  area: Area;
  /** How many rows are its heading and its totals. */
  head: number; totals: number;
  first: boolean; last: boolean; rows: boolean; columns: boolean;
  parts: Parts;
}

/** The styles a workbook brings along itself. */
export const readTableStyles = (xml: string, dresses: Dress[]) => new Map([...elements(xml, "tableStyle")].map(({ name = "", inner }): [string, Parts] =>
  [name, Object.fromEntries([...elements(inner, "tableStyleElement")].map(({ type = "", dxfId, size }) => [type, { ...(dresses[Number(dxfId ?? -1)] ?? { style: {} }), size: Number(size ?? 1) }]))]));

/** A table from its own part of the file, null for one without a style. */
export function readTable(xml: string, own: Map<string, Parts>, color: Colors): Table | null {
  const about = element(xml, "table"), has = element(xml, "tableStyleInfo"), area = parseArea(about?.ref ?? ""), on = (value: string | undefined) => value === "1" || value === "true";
  const parts = has?.name && (own.get(has.name) ?? presetOf(has.name, color));
  if (!area || !parts) return null;
  return { area, parts, head: Number(about!.headerRowCount ?? 1), totals: Number(about!.totalsRowCount ?? 0), first: on(has!.showFirstColumn), last: on(has!.showLastColumn), rows: on(has!.showRowStripes), columns: on(has!.showColumnStripes) };
}

/**
 * Excel's own styles come in families, one in black and one for each accent color. Of each: the whole table, its heading, its totals, the first
 * and last column, and the stripes. `f` fills, `i` colors the letters, `b` makes them bold, and lines are at the Top, Bottom, Left and Right, or
 * run Horizontally and Vertically inside, so many pixels wide. The colors are the family's `a`, the other one `o`, black and white, lighter or darker.
 */
const FAMILIES: Record<string, string[]> = {
  Light: ["ia-25 T1a B1a|ia-25 b B1a|ia-25 b T1a|ia-25 b|fa+80", "ik T1a B1a L1a R1a|fa iw b|ik b T3a|ik b|T1a L1a", "ik T1a B1a L1a R1a H1a V1a|ik b B2a|ik b T3a|ik b|fa+80"],
  Medium: ["ik T1a+40 B1a+40 L1a+40 R1a+40 H1a+40|fa iw b|ik b T3a|ik b|fa+80", "fa+80 ik H1w V1w|fa iw b B3w|fa iw b T3w|fa iw b|fa+60", "ik T2k B2k|fa iw b B2k|T3k|fa iw b|fw-15", "fa+80 ik T1a+40 B1a+40 L1a+40 R1a+40 H1a+40 V1a+40|ik b|ik b T2a|ik b|fa+60"],
  Dark: ["fa iw|fk iw b B2w|fa-50 iw b T2w|fa-25 iw b R2w L2w|fa-25", "fa+80|fo iw|ik b T3k|ik b|fa+60"],
};
/** What stands for those colors in the black one, for the darkest family on the right. */
const BLACK: Record<string, string> = { a: "k", o: "k", "a-25": "k", "a+40": "k", "a+60": "w-35", "a+80": "w-15" }, DARKEST: Record<string, string> = { a: "k+45", "a-25": "k+25", "a-50": "k+15" };
const LINES: Record<string, string> = { T: "bt", B: "bb", L: "bl", R: "br", H: "horizontal", V: "vertical" };
export function presetOf(name: string, color: Colors): Parts | undefined {
  const [, kind = "", number] = /^TableStyle(Light|Medium|Dark)(\d+)$/.exec(name) ?? [], nth = Number(number) - 1, family = Math.floor(nth / 7), accent = nth % 7, about = FAMILIES[kind]?.[family], pairs = kind === "Dark" && family === 1;
  if (!about || pairs && accent > 3) return undefined;
  const ink = (code: string) => {
    if (!accent) code = (kind === "Dark" && !family ? DARKEST[code] : undefined) ?? BLACK[code] ?? code;
    const [, base, tint] = /^(\w)(.*)$/.exec(code)!;
    return color({ theme: String(base === "w" ? 0 : base === "k" ? 1 : 3 + (!pairs ? accent : base === "a" ? 2 * accent - 1 : 2 * accent)), tint: String(Number(tint) / 100) })!;
  };
  const wear = (code: string, without = ""): Dress => {
    const style: CellStyle = {}, inside: Dress["inside"] = {};
    for (const [mark, ...rest] of code.split(" ")) {
      const said = rest.join("");
      if (mark === "f") style.bg = ink(said); else if (mark === "i") style.color = ink(said); else if (mark === "b") style.bold = true;
      else if (!without.includes(mark)) Object.assign("HV".includes(mark) ? inside : style, { [LINES[mark]]: [Number(said[0]), ink(said.slice(1))] });
    }
    return { style, inside };
  };
  const [whole, head, totals, edge, stripe] = about.split("|"), lines = stripe[0] !== "f", row = wear(stripe, "L"), column = wear(stripe, "T");
  return {
    // The black one among these has lines all around its cells.
    wholeTable: wear(whole + (kind === "Medium" && nth === 14 ? " L1k R1k H1k V1k" : "")), headerRow: wear(head), totalRow: wear(totals), firstColumn: wear(edge, "L"), lastColumn: wear(edge, "R"),
    firstRowStripe: row, firstColumnStripe: column, ...(lines && { secondRowStripe: row, secondColumnStripe: column }),
  };
}

/** What the cells of the tables in a row wear. `hidden` rows have no part in the stripes. */
export function tablesAt(tables: Table[], hidden: (row: number) => boolean) {
  const known = tables.map(() => new Map<string, Worn>()), counts: number[][] = tables.map(() => []);
  return (row: number): { cols: [number, number]; worn(col: number): Worn }[] => tables.flatMap((table, n) => {
    const { area: [top, left, bottom, right], head, totals, parts } = table;
    if (row < top || row > bottom) return [];
    const from = top + head, to = bottom - totals, period = (first: string, second: string) => (parts[first]?.size ?? 1) + (parts[second]?.size ?? 1);
    /** Which of the rows that show it is. */
    const nth = (at: number) => { const all = counts[n]; for (let r = from + all.length; r <= at; r++) all.push((all.at(-1) ?? -1) + (hidden(r) ? 0 : 1)); return Math.max(0, all[at - from]); };
    const kind = row < from ? "h" : row > to ? "t" : table.rows ? nth(row) % period("firstRowStripe", "secondRowStripe") : 0, edges = [row === top, row === from - 1, row === from, row === to, row === to + 1, row === bottom].map(Number).join("");
    return [{ cols: [left, right], worn(col) {
      const key = `${n}${kind}.${edges}${table.columns ? (col - left) % period("firstColumnStripe", "secondColumnStripe") : 0}.${Number(col === left)}${Number(col === right)}`;
      let worn = known[n].get(key);
      if (!worn) known[n].set(key, worn = { key, style: wornIn(table, row, col, Number(kind)) });
      return worn;
    } }];
  });
}
function wornIn({ area: [top, left, bottom, right], head, totals, parts, ...shows }: Table, row: number, col: number, nth: number): CellStyle {
  const worn: CellStyle = {}, from = top + head, to = bottom - totals, inside = row >= from && row <= to;
  /** Lines around a part are only at its edges. */
  const wear = (name: string, r1: number, r2: number, c1: number, c2: number) => {
    const { style, inside: { horizontal, vertical } = {} } = parts[name] ?? {};
    if (!style) return;
    const { bt, bb, bl, br, ...plain } = style, lines = { bt: row === r1 ? bt : horizontal, bb: row === r2 ? bb : horizontal, bl: col === c1 ? bl : vertical, br: col === c2 ? br : vertical };
    Object.assign(worn, plain, Object.fromEntries(Object.entries(lines).filter(([, line]) => line)));
  };
  /** The stripe that is `at` rows or columns from the first, and where that begins and ends. */
  const stripe = (first: string, second: string, at: number): [string, number, number] => {
    const one = parts[first]?.size ?? 1, both = one + (parts[second]?.size ?? 1), into = at % both;
    return into < one ? [first, -into, one - 1 - into] : [second, one - into, both - 1 - into];
  };
  wear("wholeTable", top, bottom, left, right);
  if (shows.columns && inside) { const [name, first, last] = stripe("firstColumnStripe", "secondColumnStripe", col - left); wear(name, from, to, col + first, Math.min(right, col + last)); }
  if (shows.rows && inside) { const [name, first, last] = stripe("firstRowStripe", "secondRowStripe", nth); wear(name, row + first, Math.min(to, row + last), left, right); }
  if (shows.last && col === right) wear("lastColumn", top, bottom, right, right);
  if (shows.first && col === left) wear("firstColumn", top, bottom, left, left);
  if (row < from) wear("headerRow", top, from - 1, left, right);
  if (row > to) wear("totalRow", to + 1, bottom, left, right);
  if (!inside) for (const [corner, column, shown] of [["first", left, shows.first], ["last", right, shows.last]] as const) if (shown && col === column) wear(corner + (row < from ? "HeaderCell" : "TotalCell"), row, row, col, col);
  return worn;
}
