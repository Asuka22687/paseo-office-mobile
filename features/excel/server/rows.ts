import { columnIndex, columnName } from "../shared";
import { BOOL, type Cells, Draft, ERROR, MAX_COLS, MAX_ROWS, NOTHING, NUMBER, parseArea, STRETCH, TEXT } from "./cells";
import { serialOf } from "../numbers";
import { attributes, fromExcel, plainText, trimmed, unescapeXml } from "./xml";

const LESS = 60, MORE = 62, SLASH = 47, EQUALS = 61, SPACE = 32, C = 99, F = 102, H = 104, I = 105, R = 114, S = 115, T = 116, V = 118;
/** The types of cells whose name in the file is longer than a letter. */
const STR = 1, INLINE = 2;

/** Whether a part of the file says at its beginning that all of its spaces count. */
const keeps = (xml: Buffer) => /^[^<]*(?:<\?[^>]*>\s*)?<\w+\s[^>]*xml:space=.preserve/.test(xml.toString("latin1", 0, 2000));

/** The strings of a workbook by their number: those its cells share, and below zero those that only one of them has. */
export class Texts {
  private readonly own: string[] = [];
  private readonly known: string[] = [];
  private readonly at: number[] = [];
  private readonly kept: boolean;
  constructor(private readonly shared: Buffer) { this.kept = keeps(shared); }
  add(text: string) { return -this.own.push(text); }
  get(index: number): string { return index < 0 ? this.own[-1 - index] : this.known[index] ??= this.read(index); }
  private read(index: number): string {
    const { at, shared } = this, { length } = shared;
    while (at.length <= index + 1 && at[at.length - 1] !== length) {
      let next = at.length ? at[at.length - 1] + 3 : 0;
      while (next < length && !(shared[next] === LESS && shared[next + 1] === S && shared[next + 2] === I && (shared[next + 3] === MORE || shared[next + 3] <= SPACE || shared[next + 3] === SLASH))) next++;
      at.push(next);
    }
    if (index + 1 >= at.length) return "";
    const from = at[index], to = at[index + 1];
    // Nearly all are `<si><t>like this</t></si>`.
    let end = from + 7;
    if (shared[from + 5] === T && shared[from + 6] === MORE) while (end < to && shared[end] !== LESS) end++;
    if (end + 9 !== to || end === from + 7) return plainText(shared.toString("utf8", from, to), this.kept);
    const text = unescapeXml(shared.toString("utf8", from + 7, end));
    return fromExcel(this.kept ? text : trimmed(text));
  }
}

const ROW = Buffer.from("ow"), FORMULA = Buffer.from("<f"), SHARED = Buffer.from('si="');

/** The rows of a sheet, read from the bytes of its XML: there can be millions of cells. */
export class Rows {
  // What the last tag said: where `r` puts it, `s` and `t`, and of a row its height and whether it is hidden.
  private row = 0;
  private col = 0;
  private look = 0;
  private type = 0;
  private closed = false;
  private height = 0;
  private hidden = false;
  private formatted = false;
  /** Somebody gave the row its height, and one of nothing. */
  private chosen = false;
  private flat = false;
  /** Where the cells of each row begin, 0 for a row that is not in the file. */
  private readonly at: number[] = [];
  private readonly known: Cells[] = [];
  private shared?: Map<string, [row: number, col: number, text: string]>;
  /** In pixels, of the rows in the file. */
  readonly heights: (number | undefined)[] = [];
  /** How high the hidden ones would be. */
  readonly unseen = new Map<number, number>();
  readonly looks = new Map<number, number>();
  /** The rows with something in them that the file has no height for, and those whose height somebody chose. */
  readonly loose: number[] = [];
  readonly own: number[] = [];
  /** How far the cells with something in them reach. Of what lies beyond what is shown, only the first is noted. */
  rows = 0;
  cols = 0;

  constructor(private readonly xml: Buffer, from: number, private readonly end: number, private readonly texts: Texts, private readonly late: boolean, usual: number) {
    for (let at = this.next(from), row = -1; at < end; ) {
      const cells = this.tag(at);
      row = this.row ? this.row - 1 : row + 1;
      this.hidden ||= this.flat && this.chosen;
      at = this.next(cells);
      if (row >= MAX_ROWS) {
        if (this.closed || !this.holds(cells, at, 0)) continue;
        this.rows = row + 1;
        break;
      }
      while (this.at.length < row) this.at.push(0);
      this.at[row] = this.closed ? 0 : cells;
      // Where the rows without anything in them are hidden, one that is in the file still shows, and need not say how high it is.
      const height = Math.round((this.height || usual) * 4 / 3);
      this.heights[row] = this.hidden ? 0 : height;
      if (this.hidden) this.unseen.set(row, height);
      if (this.formatted) this.looks.set(row, this.look);
      if (!this.closed && !this.height && !this.hidden) this.loose.push(row);
      if (this.chosen) this.own.push(row);
      const last = this.closed ? -1 : this.lastColumn(cells, at);
      if (last >= 0) { this.rows = row + 1; this.cols = Math.max(this.cols, last < MAX_COLS || this.cols > MAX_COLS || this.holds(cells, at, MAX_COLS) ? last + 1 : MAX_COLS); }
    }
  }
  get length() { return this.at.length; }

  /** Behind the next `<row`. Few other places in a sheet have the letters that are looked for here. */
  private next(at: number): number {
    const { xml, end } = this;
    for (at = xml.indexOf(ROW, at); at >= 0 && at < end; at = xml.indexOf(ROW, at + 2)) if (xml[at - 1] === R && xml[at - 2] === LESS) return at + 2;
    return end;
  }

  /** Reads the tag of a row or a cell from behind its name, and says where it ends. */
  private tag(at: number): number {
    const { xml, end } = this;
    this.row = this.look = this.type = this.height = 0; this.col = -1;
    this.closed = this.hidden = this.formatted = this.chosen = this.flat = false;
    while (at < end) {
      const first = xml[at++];
      if (first === MORE) break;
      if (first === SLASH) this.closed = true;
      if (first <= SPACE || first === SLASH) continue;
      const name = at - 1;
      while (at < end && xml[at] !== EQUALS) at++;
      const length = at - name, quote = xml[at + 1], value = at += 2, on = () => xml[value] === 49 || (xml[value] | 32) === T;
      while (at < end && xml[at] !== quote) at++;
      if (first === R && length === 1) {
        let col = 0, i = value;
        for (; xml[i] > 64; i++) col = col * 26 + (xml[i] & 31);
        this.col = col - 1;
        this.row = this.number(i, at);
      } else if (first === S && length === 1) this.look = this.number(value, at);
      else if (first === T && length === 1) this.type = at - value === 1 ? xml[value] : xml[value] === S ? STR : INLINE;
      else if (first === H && length === 2) this.flat = !(this.height = this.number(value, at));
      else if (first === H && length === 6) this.hidden = on();
      else if (first === C && length === 12) { if (xml[name + 6] === 70) this.formatted = on(); else this.chosen = on(); } // customFormat, customHeight
      at++;
    }
    return at;
  }
  private number(from: number, to: number): number {
    const { xml } = this;
    let at = from, value = 0, scale = 0;
    if (xml[from] === 45) at++;
    if (to - at < 16) for (; at < to; at++) {
      const byte = xml[at];
      if (byte > 47 && byte < 58) { value = value * 10 + byte - 48; scale *= 10; }
      else if (byte === 46 && !scale) scale = 1;
      else break;
    }
    return at < to ? Number(unescapeXml(xml.toString("latin1", from, to))) : (xml[from] === 45 ? -value : value) / (scale || 1);
  }
  private isCell(at: number) { const { xml } = this; return xml[at] === LESS && xml[at + 1] === C && (xml[at + 2] <= SPACE || xml[at + 2] === MORE || xml[at + 2] === SLASH); }
  /** Of the last cell of a row with something in it. A cell that only has a look is a single tag. */
  private lastColumn(from: number, to: number): number {
    const { xml } = this;
    let at = to - 4;
    while (at >= from && !(xml[at] === LESS && xml[at + 1] === SLASH && xml[at + 2] === C && xml[at + 3] === MORE)) at--;
    while (at >= from && !this.isCell(at)) at--;
    if (at < from) return -1;
    this.tag(at + 2);
    let col = this.col;
    // Some programs leave out where a cell is, which then follows the one before.
    if (col < 0) for (; at >= from; at--) if (this.isCell(at)) col++;
    return col;
  }

  /** Whether a cell from the column `first` on has a value or a formula, and not only a look. */
  private holds(at: number, to: number, first: number): boolean {
    for (let col = -1; at < to; ) {
      if (!this.isCell(at)) { at++; continue; }
      const from = at = this.tag(at + 2);
      col = this.col < 0 ? col + 1 : this.col;
      if (this.closed) continue;
      while (at < to && !this.isCell(at)) at++;
      if (col >= first && /<f\b|<[vt]\b[^>]*(?<!\/)>(?!<\/)/.test(this.xml.toString("latin1", from, at))) return true;
    }
    return false;
  }

  private kept?: boolean;
  cells(row: number): Cells {
    const n = Math.floor(row / STRETCH);
    return this.known[n] ??= this.read(n * STRETCH);
  }
  private read(first: number): Cells {
    const { xml, end, texts } = this, kept = this.kept ??= keeps(xml), draft = new Draft();
    for (let row = 0; row < STRETCH; row++) {
      draft.begin(row);
      for (let at = this.at[first + row] || end, col = -1; ; ) {
        while (at < end && xml[at] !== LESS) at++;
        if (at >= end || xml[at + 1] === SLASH) break;
        if (!this.isCell(at)) { at++; continue; }
        at = this.tag(at + 2);
        col = this.col < 0 ? col + 1 : this.col;
        const { look, type, closed } = this;
        let from = 0, to = 0, formula = 0, spaced = kept;
        while (!closed && at < end) {
          while (at < end && xml[at] !== LESS) at++;
          const tag = at, name = xml[at + 1];
          while (at < end && xml[at++] !== MORE);
          if (name === SLASH) break;
          if (name === F) formula = tag;
          if (xml[at - 2] === SLASH) continue;
          if (name === V || name === F) {
            const start = at;
            while (at < end && xml[at] !== LESS) at++;
            if (name === V) { from = start; to = at; spaced ||= start - tag > 3; }
            at += 4;
          } else if (name === I) { from = at; at = this.behind("</is>", at); to = at - 5; }
          else at = this.behind("</extLst>", at);
        }
        if (col >= MAX_COLS) continue;
        if (from === to && !formula) draft.add(col, look, NOTHING, 0, 0);
        else if (from === to || type === STR || type === INLINE || type === 101) { // t="e"
          const raw = xml.toString("utf8", from, to), text = type === INLINE ? "" : unescapeXml(raw);
          draft.add(col, look, type === 101 ? ERROR : TEXT, texts.add(type === INLINE ? plainText(raw, kept) : fromExcel(spaced ? text : trimmed(text))), formula);
        } else {
          const value = type === 100 ? serialOf(xml.toString("latin1", from, to), this.late) : type === 98 && xml[from] > 57 ? Number((xml[from] | 32) === T) : this.number(from, to); // t="d"
          // Some programs write NaN, which is no number to Excel either, and neither is a day before its first.
          if (!Number.isFinite(value) || type === 100 && value < 0) draft.add(col, look, ERROR, texts.add(type === 100 ? "#VALUE!" : "#NUM!"), formula);
          else draft.add(col, look, type === S ? TEXT : type === 98 ? BOOL : NUMBER, value, formula); // t="b"
        }
      }
    }
    return draft.finish();
  }
  private behind(mark: string, at: number) { const found = this.xml.indexOf(mark, at); return found < 0 ? this.end : found + mark.length; }

  formula(at: number, row: number, col: number): string {
    const { xml } = this, open = this.behind(">", at), has = open - at > 3 ? attributes(xml.toString("latin1", at, open)) : {};
    let text = this.written(open);
    // `<f t="shared" ref="C1:C9" si="0">B1*2</f>` in the first cell stands for all of them, which only say `si="0"`.
    if (has.t === "shared" && has.si && !text) {
      const [fromRow, fromCol, first] = this.first(has.si);
      text = moved(first, row - fromRow, col - fromCol);
    }
    // A1# and @A1 have names of their own in the file.
    // Leave quoted text, sheet names and table headers as written.
    return text && "=" + cleanFormula(text);
  }
  /** Whether one formula may fill cells that are not in the file. */
  spills() { return this.xml.includes('t="array"'); }
  /** Whether a formula is without its result, which many programs leave for Excel to work out. With `all`, those in the file count for nothing. */
  unfinished(all: boolean): boolean {
    const { xml, end } = this;
    for (let at = xml.indexOf(FORMULA); at >= 0 && at < end; at = xml.indexOf(FORMULA, at)) {
      at += 2;
      if (xml[at] > SPACE && xml[at] !== MORE && xml[at] !== SLASH) continue;
      if (all) return true;
      while (at < end && xml[at++] !== MORE);
      // Only the first cell of a shared formula has </f>. The others end with />. Read byte by byte: there can be hundreds of thousands.
      if (xml[at - 2] !== SLASH) { while (at < end && xml[at] !== LESS) at++; at += 4; }
      while (at < end && xml[at] <= SPACE) at++;
      if (xml[at] !== LESS || xml[at + 1] !== V || xml[at + 2] > SPACE && xml[at + 2] !== MORE && xml[at + 2] !== SLASH) return true;
      let cell = at - 1;
      while (at < end && xml[at++] !== MORE);
      if (xml[at - 2] !== SLASH && xml[at] !== LESS) continue;
      while (cell >= 0 && !this.isCell(cell)) cell--;
      this.tag(cell + 2);
      // A text may be an empty one.
      if (this.type !== STR) return true;
    }
    return false;
  }
  /** The formula whose tag ends at `open`. */
  private written(open: number) { return this.xml[open - 2] === SLASH ? "" : unescapeXml(this.xml.toString("utf8", open, this.behind("</f>", open) - 4)); }
  /** Where a shared formula is written out. All are noted at once: a sheet can have tens of thousands, and looking for one goes through all of it. */
  private first(id: string): [row: number, col: number, text: string] {
    if (!this.shared) {
      const { xml, end } = this, shared = this.shared = new Map();
      for (let at = xml.indexOf(SHARED); at >= 0 && at < end; at = xml.indexOf(SHARED, at)) {
        const name = at += SHARED.length;
        while (at < end && xml[at] !== MORE) at++;
        if (xml[at - 1] === SLASH) continue;
        const own = xml.toString("latin1", name, xml.indexOf(34, name)), text = shared.has(own) ? "" : this.written(at + 1);
        if (!text) continue;
        this.tag(xml.lastIndexOf("<c", name) + 2);
        // One that does not say where it is has to be the first of those that the formula is for.
        const [row, col] = this.col < 0 && parseArea(attributes(xml.toString("latin1", xml.lastIndexOf("<f", name), at)).ref ?? "") || [this.row - 1, this.col];
        shared.set(own, [row, col, text]);
      }
    }
    return this.shared.get(id) ?? [0, 0, ""];
  }
}

/** A formula as Excel shows it. In the file newer functions have a prefix, and `B1#`, `@B1` and `A:.A` are functions too. Quoted text, sheet names and table headers stay as written. */
function cleanFormula(text: string): string {
  if (!text.includes("_xl")) return text;
  /** For each open bracket the operator it stands for, where that begins, and the last colon in it. */
  const open: [operator: string | undefined, from: number, colon: number][] = [];
  let out = "";
  for (const [part, operator] of text.matchAll(/"(?:[^"]|"")*"|'(?:[^']|'')*'|\[(?:'.|[^\[\]'])*\]|_xlfn\.(ANCHORARRAY|SINGLE|_TRO_[A-Z]+)\(|_xl(?:fn|ws|pm|udf|eta)\.|[^"'[_():]+|[\s\S]/g)) {
    if (operator || part === "(") open.push([operator, out.length, 0]);
    if (operator || part.startsWith("_xl")) continue;
    const [of, from, colon] = part === ")" && open.pop() || [];
    if (of === "ANCHORARRAY") out += "#";
    else if (of === "SINGLE") out = out.slice(0, from) + "@" + out.slice(from);
    else if (of) out = `${out.slice(0, colon)}${of === "_TRO_TRAILING" ? "" : "."}:${of === "_TRO_LEADING" ? "" : "."}${out.slice(colon! + 1)}`;
    else {
      if (part === ":" && open.length) open[open.length - 1][2] = out.length;
      out += part;
    }
  }
  return out;
}

/** What lies beyond these is no cell but a name, as YTD2024 is. */
const LAST_COLUMN = 16_383, LAST_ROW = 1_048_576;
/** The formula as it is `down` rows and `across` columns further: what has no dollar sign moves along. Two names before a `!` are sheets, as in `S1:S3!A1`, but not in `Data1!A1:Data1!B5`. */
export function moved(formula: string, down: number, across: number): string {
  const column = (dollar: string, name: string) => dollar || !across ? dollar + name : columnName(columnIndex(name) + across);
  const row = (dollar: string, number: string) => dollar ? dollar + number : String(Number(number) + down);
  return formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|\[(?:'.|[^\[\]'])*\]|(?<![!\p{L}\w.$\\])[A-Z]{1,3}\d{1,7}:[A-Z]{1,3}\d{1,7}!|(?<![\p{L}\w.$\\])(?:(\$?)([A-Z]{1,3})(\$?)([1-9]\d{0,6})|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})|(\$?)([1-9]\d{0,6}):(\$?)([1-9]\d{0,6}))(?![\p{L}\w.(!])/gu,
    (whole, d1, col, d2, line, d3, left, d4, right, d5, top, d6, bottom) => {
      if (col) return columnIndex(col) > LAST_COLUMN || Number(line) > LAST_ROW ? whole : column(d1, col) + row(d2, line);
      if (left) return columnIndex(left) > LAST_COLUMN || columnIndex(right) > LAST_COLUMN ? whole : `${column(d3, left)}:${column(d4, right)}`;
      if (top) return Number(top) > LAST_ROW || Number(bottom) > LAST_ROW ? whole : `${row(d5, top)}:${row(d6, bottom)}`;
      return whole;
    });
}
