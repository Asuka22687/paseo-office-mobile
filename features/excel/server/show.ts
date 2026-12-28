import { type CellEntry, type CellRow, type CellStyle, Holds, LOOK_STEP, OWN_LOOKS, packCell } from "../shared";
import { BOOL, type Cells, ERROR, NOTHING, NUMBER, type Sheet, STRETCH, TEXT } from "./cells";
import { breathe, type Dresser, type Outfit, valueOf } from "./dresser";
import { formatOf } from "../format";
import { numberIn, plain } from "../numbers";
import { FAULTS, faultIn, type Value } from "./formula";
import { type Look, shows, styleOf } from "./looks";

/** What a cell shows. */
export function shown({ look, text }: Pick<Sheet, "look" | "text">, cells: Cells, i: number, format = look(cells.look[i]).format): string {
  const value = cells.value[i];
  switch (cells.kind[i]) {
    case NUMBER: return format.show(value);
    case TEXT: return format.show(text(value));
    case BOOL: return format.show(value === 1);
    case ERROR: return text(value);
    default: return "";
  }
}

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
const TYPED = new RegExp([
  "^[\\s\\d.,:/%()$₩\\\\€+eE-]*\\d[\\s\\d.,:/%()$₩\\\\€+eE-]*$", // numbers, dates, fractions, 10E5
  "^(?:true|false)$", `^${FAULTS}$`, "^\\d+\\s*[년월시분]", "^(?:오전|오후)\\s*\\d",
  "^\\d[\\s\\d:/-]*[ap]m?$", `^\\d{0,4}[-\\s/]*${MONTH}[-\\s/.,:\\d]*(?:[ap]m?)?$`,
].join("|"), "i");
/** Text as it has to be typed to stay text: Excel turns a bare 00123 into 123 and 10E5 into 1000000. */
export function typedText(text: string): string {
  // To Excel ＝１ and ￦5 are =1 and ₩5.
  return isTyped(/[\uff01-\uffe6]/.test(text) ? text.normalize("NFKC") : text) ? `'${text}` : text;
}
/** The same in a cell made for text, where only a quote at the beginning would be lost. */
const textIn = (text: string) => text.startsWith("'") ? `'${text}` : text;
function isTyped(text: string): boolean {
  // A long number is no date, and trying all the patterns on it takes long.
  const typed = text.length < 256 ? TYPED.test(text) : /^\s*\d[\d.,eE+\-\s%]*$/.test(text);
  return typed || text.startsWith("'") || text.length > 1 && /^[=+@-]/.test(text);
}
/** What an unsaved input will be once it is saved, and undefined where only Excel knows: for a formula, a time, a fraction. */
export function typedValue(input: string): Value | undefined {
  if (input.startsWith("'")) return input.slice(1);
  const text = input.trim();
  if (!text) return input || null;
  if (/^(?:true|false)$/i.test(text)) return text.length === 4;
  return faultIn(text) ?? numberIn(input) ?? (typedText(input) === input ? input : undefined);
}
/** Whether a day or time has a part of a second that typedNumber leaves out. What was worked out is off by a millionth. */
const hides = (value: number, { format: { date, fine } }: Pick<Look, "format">) => !!date && Math.abs(value * 86_400 % 1 - .5) < .4995 && !fine;
/** A number as the formula bar has it. */
export function typedNumber(value: number, { format }: Pick<Look, "format">): string {
  if (format.percent) return plain(value * 100) + "%";
  if (!format.date || value < 0 || value >= 2_958_466 - (format.late ? 1462 : 0)) return plain(value);
  // A time by itself. "1900-01-00 12:00:00" would come back from Excel as text.
  const typed = (time: string) => formatOf(value < 1 ? time : Number.isInteger(value) ? "yyyy-mm-dd" : "yyyy-mm-dd " + time, format.late).show(value), exact = format.fine ? typed("hh:mm:ss.000") : "";
  // Where parts of a second show, as in 01:03.4, they are typed too.
  return exact.includes(".") && !exact.endsWith(".000") ? exact : typed("hh:mm:ss");
}

const PLAIN: Look = { format: formatOf(), text: false, style: {} };
/** The looks the cells of an answer have, by their number: the file's own, and those that tables and conditional formats make of them. */
function wardrobe({ look }: Pick<Sheet, "look">) {
  const used = new Set<number>(), own: Look[] = [], known = new Map<string, number>(), at = (index: number) => index < OWN_LOOKS ? look(index) : own[index - OWN_LOOKS];
  return {
    at,
    use(index: number, holds = 0) { const id = index * LOOK_STEP + holds; used.add(id); return id; },
    /** The look `index`, or that of a cell without one, with what else the cell wears. */
    dressed(index: number | undefined, { key, under, over }: Outfit) {
      const name = `${index}|${key}`, found = known.get(name);
      if (found !== undefined) return found;
      const base = index === undefined ? PLAIN : look(index), chosen = Object.entries(base.style).filter(([, value]) => value !== undefined), code = over.findLast(each => each.code)?.code;
      const style: CellStyle = Object.assign({}, ...under.map(each => each.style), Object.fromEntries(chosen), base.black && { color: "#000000" }, ...over.map(each => each.style));
      known.set(name, OWN_LOOKS + own.length);
      return OWN_LOOKS + own.push({ ...base, style, ...(code && { format: formatOf(code, base.format.late) }) }) - 1;
    },
    styles: (): [number, CellStyle][] => [...used].map(id => [id, styleOf(at, id)]),
  };
}

/**
 * The rows from `start` to before `end`, as far as they show something, and the looks they use. Null where dressing them takes longer than `until`.
 * Of formulas Excel still works out it has the formula, as of one that was typed.
 */
export async function pack(sheet: Sheet, start: number, end: number, dresser?: Dresser, until = Infinity): Promise<{ rows: CellRow[]; styles: [number, CellStyle][] } | null> {
  const rows: CellRow[] = [], { at, use, dressed, styles } = wardrobe(sheet), { info: { cols, rows: last }, rowLooks, columnLooks } = sheet, coloured = columnLooks.some(look => shows(at(look)));
  for (let r = Math.max(0, start); r < Math.min(end, last); r++) {
    // A condition may add up thousands of cells for each of these.
    if (dresser) { await breathe(); if (performance.now() > until) return null; }
    const row: CellEntry[] = [], whole = rowLooks.get(r), dresses = dresser?.of(r), inherits = dresses || (whole === undefined ? coloured : shows(at(whole)));
    let c = 0;
    const wear = (col: number, index: number | undefined, value: Value) => { const outfit = dresses?.worn(col, value); return outfit ? dressed(index, outfit) : index; };
    /** One with nothing in it, which may still have a color. */
    const empty = (col: number, index: number | undefined) => {
      const id = wear(col, index, null);
      if (id !== undefined && (shows(at(id)) || at(id).style.across)) row.push([col, use(id), ""]);
    };
    /** Cells that are not in the file look like their row or column. */
    const between = (to: number) => { if (inherits) for (; c < to; c++) empty(c, whole ?? columnLooks[c]); };
    if (r < sheet.end) {
      const cells = sheet.cells(r);
      for (let i = cells.start[r % STRETCH]; i < cells.start[r % STRETCH + 1] && cells.col[i] < cols; i++) {
        const col = cells.col[i], index = cells.look[i], kind = cells.kind[i], value = cells.value[i];
        between(col);
        c = col + 1;
        if (kind === NOTHING) { empty(col, index); continue; }
        if (sheet.working && cells.formula[i]) { const input = sheet.formula(cells.formula[i], r, col); row.push(packCell(col, use(index, Holds.TEXT), input, input, input)); continue; }
        const id = dresses ? wear(col, index, valueOf(sheet, cells, i))! : index, look = at(index), { format } = at(id), text = shown(sheet, cells, i, format), color = kind === NUMBER ? format.color(value) : -1;
        const raw = kind === NUMBER ? typedNumber(value, look) : kind === TEXT ? typedText(sheet.text(value)) : text;
        const input = cells.formula[i] ? sheet.formula(cells.formula[i], r, col) || raw : kind === TEXT && look.text ? textIn(sheet.text(value)) : raw;
        const holds = color >= 0 ? Holds.COLOR + color : kind === TEXT ? Holds.TEXT : kind !== NUMBER ? Holds.WORD : format.general ? Holds.GENERAL : hides(value, look) ? Holds.FINE : Holds.NUMBER;
        row.push(packCell(col, use(id, holds), text, input, raw));
      }
    }
    between(cols);
    if (row.length) rows.push([r, row]);
  }
  return { rows, styles: styles() };
}
