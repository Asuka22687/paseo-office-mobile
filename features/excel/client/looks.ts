import { formatOf } from "../format";
import { numberIn, serialOf } from "../numbers";
import { type Area, type CellStyle, Holds, type Look, LOOK_STEP, type Painted } from "../shared";
import { korean } from "../../../core/shared/words";

// How cells look with what was done to them and is not saved yet. That stays a list, as the PC does it all one after the other, and what
// a cell makes of the list is worked out where it is drawn: so a whole column costs no more than one cell.

const within = ([top, left, bottom, right]: Area, r: number, c: number) => r >= top && r <= bottom && c >= left && c <= right;
/** Whether two areas have a cell in common. */
export const meet = (a: Area, b: Area) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** The changes that reach the cells from `r0` and `c0` to before `r1` and `c1`, or lie beside them, with only those of their areas. Null for none, as in most of a sheet. */
export function nearby(changes: readonly Painted[], r0: number, r1: number, c0: number, c1: number): Painted[] | null {
  const around: Area = [r0 - 1, c0 - 1, r1, c1], near = changes.flatMap(change => {
    if (change.do !== "look" && change.do !== "plain") return [];
    const areas = change.areas.filter(area => meet(area, around));
    return areas.length ? [{ ...change, areas }] : [];
  });
  return near.length ? near : null;
}

/** How contents stand without an alignment: a text at the left, a number at the right, an error or TRUE in the middle. */
const STANDS = [undefined, "right", "center"] as const, standOf = (s: number) => s % LOOK_STEP === Holds.WORD ? 2 : s % LOOK_STEP === Holds.TEXT ? 0 : 1;
const BARE: CellStyle[] = STANDS.map(h => h ? { h } : {});

type Side = "bt" | "bb" | "bl" | "br";
/** The line that a cell above, below, left or right of an area has in common with it, and what that is to the area. */
const BESIDE: [Side, "top" | "bottom" | "left" | "right"][] = [["bb", "top"], ["bt", "bottom"], ["br", "left"], ["bl", "right"]], OUTSIDE = 64;
const TOP = 1, BOTTOM = 2, LEFT = 4, RIGHT = 8, SIDES = ["top", "bottom", "left", "right", "across", "down"] as const, LINELESS: Look = { top: null, bottom: null, left: null, right: null };
/** What a look makes of the style of a cell. `place` says at which edges of the area it lies and what it holds, or else on which side of the area. */
function wear(style: CellStyle, { top, bottom, left, right, across, down, ...look }: Look, place: number): CellStyle {
  if (place >= OUTSIDE) { const [side, edge] = BESIDE[place - OUTSIDE]; return { ...style, [side]: { top, bottom, left, right }[edge] ?? undefined }; }
  const made: CellStyle = { ...style, ...Object.fromEntries(Object.entries(look).map(([name, value]) => [name, value ?? undefined])) };
  if (look.h !== undefined) { made.across = undefined; if (look.h === null) made.h = STANDS[place >> 4]; if (look.h !== "left" && look.h !== "right") made.indent = undefined; }
  const draw = (side: Side, line: Look["top"]) => { if (line !== undefined) made[side] = line ?? undefined; };
  draw("bt", place & TOP ? top : across); draw("bb", place & BOTTOM ? bottom : across); draw("bl", place & LEFT ? left : down); draw("br", place & RIGHT ? right : down);
  return made;
}
/** The same, made once for as long as both are there: the styles of texts are kept by the object that a style is. */
const made = new WeakMap<CellStyle, WeakMap<Look, CellStyle[]>>();
function worn(style: CellStyle, look: Look, place: number): CellStyle {
  const looks = made.get(style) ?? new WeakMap<Look, CellStyle[]>(), places = looks.get(look) ?? [];
  if (!places.length) made.set(style, looks.set(look, places));
  return places[place] ??= wear(style, look, place);
}
/** The look of a cell with these changes, from the one it has in the file. `s` is the number of that one, which says what the cell holds. */
export function changed(changes: readonly Painted[], r: number, c: number, style: CellStyle, s = 0): CellStyle {
  // A line between two cells belongs to both, so what is drawn around an area is drawn on the cells beside it too.
  const lent: Partial<Record<Side, Look["top"]>> = {};
  for (const change of changes) {
    if (change.do !== "look" && change.do !== "plain") continue;
    const area = change.areas.find(area => within(area, r, c)), plain = change.do === "plain";
    if (plain && area) { style = BARE[standOf(s)]; continue; }
    const look = plain ? LINELESS : change.look, lines = plain || SIDES.some(side => look[side] !== undefined);
    if (area) {
      const edges = lines ? (r === area[0] ? TOP : 0) | (r === area[2] ? BOTTOM : 0) | (c === area[1] ? LEFT : 0) | (c === area[3] ? RIGHT : 0) : 0;
      style = worn(style, look, edges | standOf(s) << 4);
    } else if (lines) for (const area of change.areas) {
      const at = sideOf(area, r, c);
      if (at < 0) continue;
      const [side, edge] = BESIDE[at];
      // With all its looks a cell loses the lines it lent, and not those that the one beside it was given itself.
      if (plain ? style[side] && style[side] === lent[side] : look[edge] !== undefined) lent[side] = (style = worn(style, look, OUTSIDE + at))[side];
    }
  }
  return style;
}
/** On which side of an area a cell lies right beside it, by its place in BESIDE, or -1. */
function sideOf([top, left, bottom, right]: Area, r: number, c: number): number {
  const level = r >= top && r <= bottom, below = c >= left && c <= right;
  return below ? r === top - 1 ? 0 : r === bottom + 1 ? 1 : -1 : !level ? -1 : c === left - 1 ? 2 : c === right + 1 ? 3 : -1;
}

/** The number in a cell, or in what was typed into it, and undefined for all else. What is copied of a cell tells: 12.5, 30%, or a day with its time. */
export function numberOf(cell: { s: number; raw: string } | undefined, edit: string | undefined): number | undefined {
  const holds = (cell?.s ?? 0) % LOOK_STEP;
  if (edit !== undefined) return /^['=]/.test(edit) ? undefined : numberIn(edit);
  const value = !cell || holds === Holds.TEXT || holds === Holds.WORD ? Number.NaN : numberIn(cell.raw) ?? serialOf(cell.raw.replace(" ", "T"));
  return Number.isNaN(value) ? undefined : value;
}
/**
 * What a cell shows in the number format it was given, and what it holds then. Null where that is what it shows already: a text, a formula
 * whose value is not known before it is saved. `typedIn` is the format it had when `edit` was typed into it: 30 is 30% there, and a text stays one.
 */
export function written(code = "General", cell: { s: number; raw: string } | undefined, edit: string | undefined, typedIn?: string): { text: string; s: number } | null {
  const format = formatOf(code);
  let value = edit !== undefined && (code === "@" || typedIn === "@") ? undefined : numberOf(cell, edit);
  if (value !== undefined && edit !== undefined && formatOf(typedIn).percent && Math.abs(value) >= 1 && !edit.includes("%")) value /= 100;
  return value === undefined ? null : { text: format.show(value), s: format.general ? Holds.GENERAL : Holds.NUMBER };
}

/** The money of whoever reads Korean, and dollars for all others. */
const MONEY = korean() ? '"₩"#,##0' : '"$"#,##0';
/** What a number is written as, by the names Excel has for it, and the format each stands for here. */
export const KINDS = { general: "General", number: "#,##0", money: MONEY, percent: "0%", date: "yyyy-mm-dd", time: "h:mm", text: "@" } as const;
export type Kind = keyof typeof KINDS;
/** Which of them a format is, whoever chose it. Undefined for one that is something else. */
export function kindOf(code = "General"): Kind | undefined {
  const { general, percent, date } = formatOf(code), bare = code.replace(/"[^"]*"|\\.|\[(?!\$)[^\]]*\]/g, "");
  return general ? "general" : code === "@" ? "text" : date ? /[yd]/i.test(bare) ? "date" : "time" : percent ? "percent" : /[₩$€£¥]|\\\\/.test(code.replace(/\[\$-[^\]]*\]/g, "")) ? "money" : /[0#]/.test(bare) ? "number" : undefined;
}

/** The same style, standing at the right, as numbers do that are typed. */
export const atRight = (style: CellStyle) => worn(style, RIGHTWARDS, 0);
const RIGHTWARDS: Look = { h: "right" };

/** The parts of a number format. What stands in quotes, behind a mark or in brackets is one, as is the power of ten. */
const PART = /"[^"]*"?|\\[\s\S]?|\[[^\]]*\]|[_*][\s\S]?|E[+-][0#?]+|[\s\S]/gi;
/** A number format with one decimal more or less. One of days or fractions stays as it is, and General becomes one with as many as `value` shows, and one more or less. */
export function decimals(code: string | undefined, by: 1 | -1, value = 0): string {
  if (!code || /^general$/i.test(code)) {
    const places = Math.max(0, (/^-?\d*\.(\d+)$/.exec(formatOf().show(value))?.[1].length ?? 0) + by);
    return places ? "0." + "0".repeat(places) : "0";
  }
  const sections: string[][] = [[]];
  for (const part of code.match(PART) ?? []) if (part === ";") sections.push([]); else sections[sections.length - 1].push(part);
  return sections.map(parts => {
    let last = parts.length - 1;
    while (last >= 0 && !/^[0#?]$/.test(parts[last])) last--;
    if (last < 0 || parts.some(part => /^[a-z/]$/i.test(part))) return parts.join("");
    const point = parts.indexOf(".");
    if (by > 0) parts.splice(Math.max(last, point) + 1, 0, ...(point < 0 ? [".", "0"] : ["0"]));
    else if (point >= 0) { if (last > point) parts.splice(last, 1); if (last <= point + 1) parts.splice(point, 1); }
    return parts.join("");
  }).join(";");
}
