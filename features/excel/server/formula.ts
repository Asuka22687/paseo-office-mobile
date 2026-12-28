import { type Area, columnIndex } from "../shared";
import { dayOf, formatOf } from "../format";
import { numberIn, plain } from "../numbers";

// The formulas that conditional formats ask, about cells that Excel has worked out already. It is not all of Excel: `compile`
// throws for what is not here, and the format is left out then rather than put on the wrong cells. What Excel itself makes of
// each function is in scripts/fixtures/formulas.json.

/** An error such as #N/A. */
export class Fault { constructor(readonly code: string) {} }
/** The errors Excel has. Anything else that begins the same way, as #태그 or #abc!, is a text. */
export const FAULTS = String.raw`#(?:N\/A|(?:NULL|DIV\/0|VALUE|REF|NUM|SPILL|CALC|FIELD|BLOCKED|CONNECT|BUSY|UNKNOWN|PYTHON|EXTERNAL|TIMEOUT)!|NAME\?|GETTING_DATA)`;
const FAULT = new RegExp(`^${FAULTS}$`, "i");
export const faultIn = (text: string) => FAULT.test(text) ? new Fault(text.toUpperCase()) : undefined;
/** What a cell holds, null for nothing. */
export type Value = number | string | boolean | null | Fault;
/** The cells a reference names, or an array. */
export interface Block {
  rows: number; cols: number;
  /** Where on its sheet it begins. */
  top?: number; left?: number;
  at(row: number, col: number): Value;
  /** Tells of the cells that hold something, row by row. */
  each(visit: (value: Value, row: number, col: number) => void): void;
}
type Result = Value | Block;
/** What a formula knows of its workbook. */
export interface World {
  cells(area: Area, sheet?: string): Block;
  /** Tells of cells that every answer will ask for. */
  ahead?(area: Area, sheet?: string): void;
  /** What a name stands for, if it is one of the workbook's. Excel takes no arrays in curly brackets here. */
  name(name: string): string | undefined;
  /** Days are counted from 1904. */
  late: boolean;
}

const NO_VALUE = new Fault("#VALUE!"), NO_MATCH = new Fault("#N/A"), NO_NUMBER = new Fault("#NUM!"), BY_ZERO = new Fault("#DIV/0!"), NO_CELL = new Fault("#REF!");
const isBlock = (value: Result): value is Block => typeof value === "object" && value !== null && "at" in value;
const one = (value: Result = null): Value => isBlock(value) ? value.at(0, 0) : value;
const table = (values: Value[][]): Block => ({
  rows: values.length, cols: values[0].length, at: (row, col) => values[row]?.[col] ?? null,
  each: visit => values.forEach((row, r) => row.forEach((value, c) => visit(value, r, c))),
});

function num(value: Value | undefined): number {
  if (typeof value === "number") return value;
  if (value instanceof Fault) throw value;
  if (typeof value !== "string") return value ? 1 : 0;
  const found = numberIn(value);
  // A time or a sum of money, of which Excel may know more.
  if (found === undefined) throw /^[- +\d.,:/()$₩€년월일시분초]+$/.test(value) ? new Error("what number is " + value) : NO_VALUE;
  return found;
}
function str(value: Value | undefined): string {
  if (value instanceof Fault) throw value;
  return typeof value === "number" ? plain(value) : typeof value === "boolean" ? value ? "TRUE" : "FALSE" : value ?? "";
}
function yes(value: Value): boolean {
  if (typeof value !== "string") return num(value) !== 0;
  if (/^(true|false)$/i.test(value)) return value.length === 4;
  throw NO_VALUE;
}
/** Whether a condition with this answer holds. */
export const holds = (value: Value) => value !== null && !(value instanceof Fault) && (typeof value !== "string" ? !!value : /^true$/i.test(value));

// Hangul comes behind the Latin letters, though not to a Korean collator.
const collator = new Intl.Collator("en"), rank = (value: Value) => typeof value === "number" ? 0 : typeof value === "string" ? 1 : 2;
/** Numbers come before texts, and those before FALSE and TRUE. An empty cell is as good as 0, as "" and as FALSE. */
export function compare(a: Value, b: Value): number {
  if (a instanceof Fault) throw a;
  if (b instanceof Fault) throw b;
  a ??= typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  b ??= typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === "string") {
    const [first, second] = [a, String(b)].map(text => text.toLowerCase());
    // Hyphens only count between texts that are the same without them.
    return first === second ? 0 : collator.compare(first.replace(/['-]/g, ""), second.replace(/['-]/g, "")) || first.length - second.length || (first < second ? -1 : 1);
  }
  const way = Number(a) - Number(b);
  // 0.1 + 0.2 is 0.3 to Excel, which has 15 digits.
  return way && Math.abs(way) < Math.abs(Number(a)) * 1e-14 && Number(a).toPrecision(15) === Number(b).toPrecision(15) ? 0 : way;
}
const finite = (value: number) => { if (!Number.isFinite(value)) throw NO_NUMBER; return value; };
const power = (value: number, by: number) => { if (!value && by <= 0) throw by ? BY_ZERO : NO_NUMBER; return finite(value ** by); };
const OPERATORS: Record<string, (a: Value, b: Value) => Value> = {
  "=": (a, b) => compare(a, b) === 0, "<>": (a, b) => compare(a, b) !== 0, "<": (a, b) => compare(a, b) < 0, ">": (a, b) => compare(a, b) > 0, "<=": (a, b) => compare(a, b) <= 0, ">=": (a, b) => compare(a, b) >= 0,
  "&": (a, b) => str(a) + str(b), "+": (a, b) => num(a) + num(b), "-": (a, b) => num(a) - num(b), "*": (a, b) => num(a) * num(b), "^": (a, b) => power(num(a), num(b)),
  "/": (a, b) => { const by = num(b), above = num(a); if (!by) throw BY_ZERO; return above / by; },
};
/** From the last to be worked out to the first. */
const LEVELS = [["=", "<>", "<", ">", "<=", ">="], ["&"], ["+", "-"], ["*", "/"], ["^"]];

// ---- Functions

const wild = (text: string) => text.replace(/~([?*~])|([?*])|([\\^$.|+()[\]{}])/g, (_, kept, any, special) => kept ? "\\" + kept : any ? any === "?" ? "[\\s\\S]" : "[\\s\\S]*" : "\\" + special);
/** The numbers among cells and arrays, and all that is given by itself. */
function numbers(given: Result[]): number[] {
  const found: number[] = [];
  for (const value of given) {
    if (isBlock(value)) value.each(each => { if (each instanceof Fault) throw each; if (typeof each === "number") found.push(each); });
    else found.push(num(value));
  }
  return found;
}
const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);
const some = (values: number[], otherwise: Fault) => { if (!values.length) throw otherwise; return values; };
const sorted = (values: number[]) => values.sort((a, b) => a - b);
/** The value that so large a part of the sorted ones is not above, between two of them where it has to be. */
export function percentile(values: ArrayLike<number>, part: number): number {
  const at = part * (values.length - 1), low = Math.floor(at + 1e-9), high = Math.min(low + 1, values.length - 1);
  if (!(part >= 0 && part <= 1) || !values.length) throw NO_NUMBER;
  return values[low] + (values[high] - values[low]) * Math.max(0, at - low);
}
export function deviation(values: number[], whole: boolean): number {
  const mean = sum(values) / values.length, by = values.length - (whole ? 0 : 1);
  if (by < 1) throw BY_ZERO;
  return Math.sqrt(sum(values.map(value => (value - mean) ** 2)) / by);
}
const block = (value: Result): Block => isBlock(value) ? value : table([[value]]);

/** What COUNTIF looks for: a number, a text with wildcards, or either after a comparison. */
function wanted(given: Value): (value: Value) => boolean {
  const [, how = "", what = ""] = typeof given === "string" ? /^(<>|<=|>=|=|<|>)?([\s\S]*)$/.exec(given)! : [], limit = typeof given === "string" ? numberIn(what) : given ?? 0;
  if (limit instanceof Fault) return value => value instanceof Fault && value.code === limit.code;
  if (how && how !== "=" && how !== "<>") return value => what !== "" && typeof value === (limit === undefined ? "string" : "number") && OPERATORS[how](value, limit ?? what) === true;
  if (FAULT.test(what)) return value => (value instanceof Fault && value.code === what.toUpperCase()) === (how !== "<>");
  // What is not a number may be a text that reads like it.
  if (how === "<>" && limit !== undefined) return value => value !== limit;
  const pattern = new RegExp(`^${wild(what)}$`, "i"), truth = /^(true|false)$/i.test(what) ? what.length === 4 : undefined;
  const same = (value: Value) => limit !== undefined ? value === limit || typeof value === "string" && typeof limit === "number" && numberIn(value) === limit
    : truth !== undefined ? value === truth : what ? typeof value === "string" && pattern.test(value) : value === null || !how && value === "";
  return how === "<>" ? value => !same(value) : same;
}
/** What is found out about a block once, as every cell with a format asks for it again. */
const kept = <T extends object>(make: (cells: Block) => T) => { const known = new WeakMap<Block, T>(); return (cells: Block) => { let found = known.get(cells); if (!found) known.set(cells, found = make(cells)); return found; }; };
/** The number a text reads as is the same to Excel here, and so are small and capital letters. An empty text is like no text. */
const kind = (value: Value) => typeof value === "string" ? numberIn(value) ?? value.toLowerCase() : value instanceof Fault ? value.code : value;
/** How often each value is in a block. Duplicates are looked for by asking this about every cell of it. */
export const tally = kept(cells => {
  const counts = new Map<Value, number>();
  let left = cells.rows * cells.cols;
  cells.each(value => { if (value === null) return; left--; counts.set(kind(value), (counts.get(kind(value)) ?? 0) + 1); });
  counts.set("", (counts.get("") ?? 0) + left);
  return (value: Value) => counts.get(kind(value)) ?? 0;
});
/** The same, but where in the block they are, row by row. */
const places = kept(cells => {
  const found = new Map<Value, [row: number, col: number][]>();
  cells.each((value, row, col) => { const at = found.get(kind(value)); if (at) at.push([row, col]); else found.set(kind(value), [[row, col]]); });
  return found;
});
/** Whether COUNTIF looks for just this, without a comparison or wildcards. */
const isPlain = (by: Value) => typeof by === "number" || typeof by === "string" && !/^[<>=#]|[?*~]|^(?:true|false)$/i.test(by);
const countIf = (cells: Block, by: Value) => isPlain(by) ? tally(cells)(by) : pick([cells, by]).length;
/** The places in the first block where all pairs of a block and what is looked for in it agree. */
function pick(pairs: Result[]): [row: number, col: number][] {
  const [first] = pairs, tests: [Block, (value: Value) => boolean][] = [];
  for (let i = 0; i + 1 < pairs.length; i += 2) tests.push([block(pairs[i]), wanted(one(pairs[i + 1]))]);
  const { rows, cols, each } = block(first), found: [number, number][] = [];
  if (tests.some(([cells]) => cells.rows !== rows || cells.cols !== cols)) throw NO_VALUE;
  const agree = (row: number, col: number) => tests.slice(1).every(([cells, test]) => test(cells.at(row, col)));
  const by = one(pairs[1]);
  if (by !== "" && isPlain(by)) return (places(tests[0][0]).get(kind(by)) ?? []).filter(([row, col]) => agree(row, col));
  let there = 0;
  each((value, row, col) => { if (value !== null) there++; if (value !== null && tests[0][1](value) && agree(row, col)) found.push([row, col]); });
  // Empty cells count only where they are looked for.
  if (there < rows * cols && tests[0][1](null)) for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) if (tests[0][0].at(row, col) === null && agree(row, col)) found.push([row, col]);
  return found;
}
/** The first place of each value in a row or column, by what makes two values the same. */
const alike = (value: Value) => typeof value === "string" ? "'" + value.toLowerCase() : typeof value === "number" ? Number(value.toPrecision(15)) : value;
const firsts = kept(cells => {
  const found = new Map<Value, number>();
  cells.each((value, row, col) => { if (value !== null && !(value instanceof Fault)) found.set(alike(value), Math.min(row + col, found.get(alike(value)) ?? Infinity)); });
  return found;
});
/** What VLOOKUP and HLOOKUP look through. */
const firstColumn = kept((all): Block => ({ ...all, cols: 1, each: visit => all.each((value, row, col) => { if (!col) visit(value, row, col); }) })), firstRow = kept((all): Block => ({ ...all, rows: 1, each: visit => all.each((value, row, col) => { if (!row) visit(value, row, col); }) }));
/** Where in a row or column a value is, from 0, as MATCH and the lookups go about it. */
function position(value: Value, cells: Block, way: number): number {
  const length = Math.max(cells.rows, cells.cols), at = (i: number) => cells.cols > 1 ? cells.at(0, i) : cells.at(i, 0);
  if (value instanceof Fault) throw value;
  let found = -1;
  if (way === 0) {
    const pattern = typeof value === "string" && /[?*~]/.test(value) ? new RegExp(`^${wild(value)}$`, "i") : undefined;
    if (!pattern) found = firsts(cells).get(alike(value ?? 0)) ?? -1;
    else cells.each((each, row, col) => { if ((found < 0 || row + col < found) && typeof each === "string" && pattern.test(each)) found = row + col; });
  } else for (let i = 0; i < length; i++) {
    const each = at(i);
    if (each === null || each instanceof Fault || rank(each) !== rank(value ?? 0)) continue;
    if (compare(each, value) * way > 0) break;
    found = i;
  }
  if (found < 0) throw NO_MATCH;
  return found;
}
const average = (values: number[]) => sum(some(values, BY_ZERO)) / values.length;
/** Rounds the way Excel does, for whom 1.005 is what it says. */
const rounded = (value: number, places: number, how: (value: number) => number) => { const by = 10 ** Math.trunc(places), scaled = Number((Math.abs(value) * by).toPrecision(15)); return Math.sign(value) * how(scaled) / by; };
const today = () => { const now = new Date(); return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()) / 86_400_000 + 25_569; };

const steps = (value: Value, by: Value) => { if (num(value) > 0 && num(by) < 0) throw NO_NUMBER; return num(by); };
/** How many letters, one where nothing is said. */
const letters = (n: Value | undefined, least = 0) => { const count = n === undefined ? 1 : num(n); if (count < least) throw NO_VALUE; return count; };
/** Excel's days end with the year 9999. */
const within = (day: number) => { if (!(day >= 0 && day < 2_958_466)) throw NO_NUMBER; return day; };
/** The day is a real one from March 1900 on: Excel believes in a February 29 before that. */
const serial = (year: number, month: number, day: number) => { const found = year < 1900 || year >= 10_000 ? Number.NaN : Date.UTC(year, month - 1, day) / 86_400_000 + 25_569; return within(found < 61 ? found - 1 : found); };
const dateOf = (value: Value) => dayOf(within(Math.floor(num(value))));
/** Those that take single values. For cells or an array they answer with an array. */
const SINGLE: Record<string, (...given: Value[]) => Value> = {
  ABS: a => Math.abs(num(a)), INT: a => Math.floor(num(a)), SIGN: a => Math.sign(num(a)), SQRT: a => finite(Math.sqrt(num(a))), POWER: (a, b) => power(num(a), num(b)), PI: () => Math.PI,
  ROUND: (a, b) => rounded(num(a), num(b), Math.round), ROUNDUP: (a, b) => rounded(num(a), num(b), Math.ceil), ROUNDDOWN: (a, b) => rounded(num(a), num(b), Math.floor), TRUNC: (a, b) => rounded(num(a), num(b), Math.floor),
  MOD: (a, b) => { const by = num(b), value = num(a); if (!by) throw BY_ZERO; const rest = value % by; return rest && rest < 0 !== by < 0 ? rest + by : rest; },
  FLOOR: (a, b) => { const by = steps(a, b); if (!by) throw BY_ZERO; return Math.floor(num(a) / by + 1e-12) * by; }, CEILING: (a, b) => { const by = steps(a, b); return by && Math.ceil(num(a) / by - 1e-12) * by; },
  ISEVEN: a => Math.trunc(num(a)) % 2 === 0, ISODD: a => Math.trunc(num(a)) % 2 !== 0, N: a => typeof a === "string" ? 0 : num(a), TRUE: () => true, FALSE: () => false, NA: () => NO_MATCH, NOT: a => !yes(a),
  LEN: a => str(a).length, LEFT: (a, n) => str(a).slice(0, letters(n)), RIGHT: (a, n) => { const text = str(a); return text.slice(Math.max(0, text.length - letters(n))); }, MID: (a, from, n) => { const at = letters(from, 1) - 1; return str(a).slice(at, at + letters(n)); },
  TRIM: a => str(a).replace(/ +/g, " ").replace(/^ | $/g, ""), UPPER: a => str(a).toUpperCase(), LOWER: a => str(a).toLowerCase(), EXACT: (a, b) => str(a) === str(b), CONCATENATE: (...all) => all.map(str).join(""), CHAR: a => String.fromCharCode(num(a)),
  SUBSTITUTE: (a, old, by, nth) => { let seen = 0; return str(old) ? str(a).replaceAll(str(old), found => nth === undefined || ++seen === num(nth) ? str(by) : found) : str(a); },
  FIND: (what, a, from) => { const at = str(a).indexOf(str(what), from === undefined ? 0 : num(from) - 1); if (at < 0) throw NO_VALUE; return at + 1; },
  SEARCH: (what, a, from) => { const before = from === undefined ? 0 : num(from) - 1, at = str(a).slice(before).search(new RegExp(wild(str(what)), "i")); if (at < 0) throw NO_VALUE; return before + at + 1; },
  VALUE: a => num(a), TEXT: (a, code) => { const known = typeof a === "string" ? numberIn(a) : a; return formatOf(str(code)).show(known === undefined ? str(a) : typeof known === "boolean" ? known : num(known)); },
  ISBLANK: a => a === null, ISNUMBER: a => typeof a === "number", ISTEXT: a => typeof a === "string", ISNONTEXT: a => typeof a !== "string", ISLOGICAL: a => typeof a === "boolean", ISERROR: a => a instanceof Fault, ISNA: a => a instanceof Fault && a.code === "#N/A", ISERR: a => a instanceof Fault && a.code !== "#N/A",
  IF: (is, then, other = false) => yes(is) ? then ?? 0 : other ?? 0, IFERROR: (a, other) => (a instanceof Fault ? other : a) ?? 0, IFNA: (a, other) => (a instanceof Fault && a.code === "#N/A" ? other : a) ?? 0, CHOOSE: (n, ...all) => { const found = all[Math.trunc(num(n)) - 1]; if (found === undefined) throw NO_VALUE; return found; },
  TODAY: () => Math.floor(today()), NOW: today, DATE: (y, m, d) => serial(num(y) + (num(y) < 1900 ? 1900 : 0), num(m), num(d)),
  YEAR: a => dateOf(a)[0], MONTH: a => dateOf(a)[1], DAY: a => dateOf(a)[2], DAYS: (a, b) => Math.floor(num(a)) - Math.floor(num(b)),
  HOUR: a => Math.floor(Math.round(num(a) % 1 * 86_400) / 3600) % 24, MINUTE: a => Math.floor(Math.round(num(a) % 1 * 86_400) / 60) % 60,
  // The second one says which day is the first of a week: 1 Sunday, 2 Monday, and from 11 on Monday, Tuesday and so on.
  WEEKDAY: (a, way) => { const from = way === undefined ? 1 : num(way), first = from > 10 && from < 18 ? from - 10 : [0, 0, 1, 1][from]; if (first === undefined || !from) throw NO_NUMBER; return (within(Math.floor(num(a))) + 13 - first) % 7 + (from === 3 ? 0 : 1); },
  EDATE: (a, by) => { const [year, month, day] = dateOf(a), to = month + Math.trunc(num(by)); return Math.min(serial(year, to, day), serial(year, to + 1, 0)); },
  EOMONTH: (a, by) => { const [year, month] = dateOf(a); return serial(year, month + Math.trunc(num(by)) + 1, 0); },
};
/** Those that look at whole blocks. */
const WHOLE: Record<string, (...given: Result[]) => Result> = {
  SUM: (...all) => sum(numbers(all)), AVERAGE: (...all) => average(numbers(all)), MIN: (...all) => numbers(all).reduce((a, b) => Math.min(a, b), Infinity) % Infinity || 0, MAX: (...all) => numbers(all).reduce((a, b) => Math.max(a, b), -Infinity) % Infinity || 0,
  MEDIAN: (...all) => percentile(sorted(numbers(all)), 0.5), PERCENTILE: (all, part) => percentile(sorted(numbers([all])), num(one(part))), QUARTILE: (all, part) => percentile(sorted(numbers([all])), num(one(part)) / 4), STDEV: (...all) => deviation(numbers(all), false), STDEVP: (...all) => deviation(numbers(all), true),
  LARGE: (all, n) => { const values = sorted(numbers([all])), found = values[values.length - Math.ceil(num(one(n)))]; if (found === undefined) throw NO_NUMBER; return found; }, SMALL: (all, n) => { const found = sorted(numbers([all]))[Math.floor(num(one(n))) - 1]; if (found === undefined) throw NO_NUMBER; return found; },
  RANK: (a, all, up) => { const value = num(one(a)), values = numbers([all]); if (!values.includes(value)) throw NO_MATCH; return values.filter(each => up !== undefined && num(one(up)) ? each < value : each > value).length + 1; },
  COUNT: (...all) => { let count = 0; for (const each of all) if (isBlock(each)) each.each(value => { if (typeof value === "number") count++; }); else if (typeof each === "string" ? numberIn(each) !== undefined : !(each instanceof Fault)) count++; return count; },
  COUNTA: (...all) => { let count = 0; for (const each of all) if (isBlock(each)) each.each(value => { if (value !== null) count++; }); else count++; return count; },
  COUNTBLANK: all => { const { rows, cols, each } = block(all); let count = rows * cols; each(value => { if (value !== null && value !== "") count--; }); return count; },
  COUNTIF: (all, by) => countIf(block(all), one(by)), COUNTIFS: (...pairs) => pairs.length === 2 ? countIf(block(pairs[0]), one(pairs[1])) : pick(pairs).length,
  SUMIF: (all, by, from = all) => sum(pick([all, by]).map(([row, col]) => block(from).at(row, col)).filter(value => typeof value === "number")), SUMIFS: (from, ...pairs) => sum(pick(pairs).map(([row, col]) => block(from).at(row, col)).filter(value => typeof value === "number")),
  AVERAGEIF: (all, by, from = all) => average(pick([all, by]).map(([row, col]) => block(from).at(row, col)).filter(value => typeof value === "number")),
  SUMPRODUCT: (first, ...others) => { const { rows, cols, each } = block(first); if (others.some(other => block(other).rows !== rows || block(other).cols !== cols)) throw NO_VALUE; let all = 0;
    each((value, row, col) => { all += [value, ...others.map(other => block(other).at(row, col))].reduce<number>((part, each) => part * (typeof each === "number" ? each : each instanceof Fault ? num(each) : 0), 1); }); return all; },
  AND: (...all) => truths(all).every(Boolean), OR: (...all) => truths(all).some(Boolean),
  MATCH: (value, cells, way = 1) => position(one(value), block(cells), Math.sign(num(one(way)))) + 1,
  VLOOKUP: (value, cells, col, near = true) => { const all = block(cells), at = num(one(col)) - 1; if (at >= all.cols) throw NO_CELL; return all.at(position(one(value), firstColumn(all), yes(one(near)) ? 1 : 0), at); },
  HLOOKUP: (value, cells, row, near = true) => { const all = block(cells), at = num(one(row)) - 1; if (at >= all.rows) throw NO_CELL; return all.at(at, position(one(value), firstRow(all), yes(one(near)) ? 1 : 0)); },
  INDEX: (cells, row, col) => { const all = block(cells), flat = all.rows === 1 && col === undefined, r = flat ? 1 : num(one(row)), c = flat ? num(one(row)) : col === undefined ? 1 : num(one(col)); if (r < 1 || c < 1 || r > all.rows || c > all.cols) throw NO_CELL; return all.at(r - 1, c - 1); },
  ROWS: all => block(all).rows, COLUMNS: all => block(all).cols,
};
function truths(all: Result[]): boolean[] {
  const found: boolean[] = [];
  for (const each of all) if (isBlock(each)) each.each(value => { if (value !== null && typeof value !== "string") found.push(yes(value)); }); else found.push(yes(each));
  return some(found.map(Number), NO_VALUE).map(Boolean);
}
for (const [name, same] of [["CONCAT", "CONCATENATE"], ["CEILING.MATH", "CEILING"], ["FLOOR.MATH", "FLOOR"], ["DATEVALUE", "VALUE"]]) SINGLE[name] = SINGLE[same];
for (const [name, same] of [["RANK.EQ", "RANK"], ["STDEV.S", "STDEV"], ["STDEV.P", "STDEVP"], ["PERCENTILE.INC", "PERCENTILE"], ["QUARTILE.INC", "QUARTILE"]]) WHOLE[name] = WHOLE[same];

// ---- From text to an answer for each cell

/** What a part of a formula comes to for a cell, and which of its places that depends on: 1 the row, 2 the column. */
interface Part { by: number; run(row: number, col: number): Result }
const part = (by: number, make: (row: number, col: number) => Result): Part => {
  const run = (row: number, col: number) => { try { return make(row, col); } catch (error) { if (error instanceof Fault) return error; throw error; } };
  if (by === 3) return { by, run };
  // The same for a whole row, a column or all cells: so an average over thousands of rows is only made once.
  let known = -1, last: Result = null;
  return { by, run(row, col) { const key = (by & 1 ? row * 32_768 : 0) + (by & 2 ? col : 0); if (key !== known) { last = run(row, col); known = key; } return last; } };
};
/** Works out `make` for single values, or for each place of an array. */
function spread(given: Result[], make: (...values: Value[]) => Value): Result {
  const blocks = given.filter(isBlock), rows = Math.max(1, ...blocks.map(each => each.rows)), cols = Math.max(1, ...blocks.map(each => each.cols));
  if (rows * cols === 1) return make(...given.map(one));
  if (rows * cols > 200_000) throw new Error("too much for each cell");
  const from = (value: Result, row: number, col: number) => !isBlock(value) ? value : value.rows > 1 && row >= value.rows || value.cols > 1 && col >= value.cols ? NO_MATCH : value.at(value.rows > 1 ? row : 0, value.cols > 1 ? col : 0);
  return table(Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_, col) => { try { return make(...given.map(value => from(value, row, col))); } catch (error) { if (error instanceof Fault) return error; throw error; } })));
}

const SHEET = String.raw`(?:('(?:[^']|'')+'|[\p{L}\w.]+)!)?`, CELL = String.raw`(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![\p{L}\w(.!])`;
const TOKEN = new RegExp(String.raw`\s*(?:"((?:[^"]|"")*)"|(${FAULTS})|${SHEET}(?:${CELL}(?::${CELL})?|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})(?![\p{L}\w(.!])|(\$?)(\d{1,7}):(\$?)(\d{1,7}))|(\d+\.?\d*(?:E[-+]?\d+)?|\.\d+(?:E[-+]?\d+)?)|([\p{L}_\\][\p{L}\w.\\]*)|(<>|<=|>=|[-+*\/^&=<>%(),]))`, "iuy");
const LAST_ROW = 1_048_575, LAST_COL = 16_383;

/** What `formula` says for each cell, when it is written for the one at `base`. Throws for one that is not understood. */
export function compile(formula: string, base: [row: number, col: number], world: World): (row: number, col: number) => Value {
  const all = partOf(formula, base, world);
  return (row, col) => one(all.run(row, col));
}
function partOf(formula: string, [baseRow, baseCol]: [row: number, col: number], world: World): Part {
  const tokens: RegExpExecArray[] = [];
  for (TOKEN.lastIndex = 0; TOKEN.lastIndex < formula.trimEnd().length; ) {
    const token = TOKEN.exec(formula);
    if (!token) throw new Error("not understood: " + formula);
    tokens.push(token);
  }
  let at = 0;
  const mark = () => tokens[at]?.at(-1), take = (wanted: string) => mark() === wanted && !!++at, need = (wanted: string) => { if (!take(wanted)) throw new Error("not understood: " + formula); };
  /** Relative places go around the end of the sheet, as from the first row to the one above. */
  const place = (dollar: string, there: number, base: number, last: number) => dollar || there > last ? () => there : (here: number) => (here - base + there + last + 1) % (last + 1);
  const cells = (sheet: string | undefined, rows: [string, string, string, string] | null, cols: [string, string, string, string] | null): Part => {
    const name = sheet?.replace(/^'|'$/g, "").replaceAll("''", "'"), of = (four: typeof rows, base: number, last: number, read: (text: string) => number) => {
      if (!four) return { by: 0, first: () => 0, second: () => last };
      const [d1, from, d2, to] = four, first = place(d1, read(from), base, last);
      return { by: d1 && d2 ? 0 : 1, first, second: to === undefined ? first : place(d2, read(to), base, last) };
    };
    const row = of(rows, baseRow, LAST_ROW, text => Number(text) - 1), col = of(cols, baseCol, LAST_COL, columnIndex);
    if (!row.by) world.ahead?.([row.first(0), 0, row.second(0), 0], name);
    return part(row.by | col.by << 1, (r, c) => {
      const [r1, r2, c1, c2] = [row.first(r), row.second(r), col.first(c), col.second(c)];
      return world.cells([Math.min(r1, r2), Math.min(c1, c2), Math.max(r1, r2), Math.max(c1, c2)], name);
    });
  };
  const level = (n: number): Part => {
    if (n === LEVELS.length) return signed();
    let left = level(n + 1);
    for (let sign = mark(); sign && LEVELS[n].includes(sign); sign = mark()) {
      at++;
      const a = left, b = level(n + 1), work = OPERATORS[sign];
      left = part(a.by | b.by, (r, c) => spread([a.run(r, c), b.run(r, c)], work));
    }
    return left;
  };
  const signed = (): Part => {
    // Closer than a power: -2^2 is 4.
    if (take("+")) return signed();
    if (take("-")) { const of = signed(); return part(of.by, (r, c) => spread([of.run(r, c)], value => -num(value))); }
    let value = single();
    while (take("%")) { const of = value; value = part(of.by, (r, c) => spread([of.run(r, c)], value => num(value) / 100)); }
    return value;
  };
  const single = (): Part => {
    const token = tokens[at++];
    if (!token) throw new Error("not understood: " + formula);
    const [, text, error, sheet, d1, c1, d2, r1, d3, c2, d4, r2, d5, left, d6, right, d7, top, d8, bottom, number, name, sign] = token, plain = (value: Value) => part(0, () => value);
    if (text !== undefined) return plain(text.replaceAll('""', '"'));
    if (error) return plain(new Fault(error.toUpperCase()));
    if (c1) return cells(sheet, [d2, r1, d4, r2], [d1, c1, d3, c2]);
    if (left) return cells(sheet, null, [d5, left, d6, right]);
    if (top) return cells(sheet, [d7, top, d8, bottom], null);
    if (number) return plain(Number(number));
    if (name) return take("(") ? call(name.toUpperCase().replace(/^_XL(?:FN|WS)\./, "")) : called(name);
    if (sign === "(") { const inside = level(0); need(")"); return inside; }
    throw new Error("not understood: " + formula);
  };
  const called = (name: string): Part => {
    if (/^(true|false)$/i.test(name)) return part(0, () => name.length === 4);
    const meant = world.name(name);
    // A name that moves along with the cell is one for Excel.
    if (!meant || /(?<![$\p{L}\w'])[A-Z]{1,3}\$?\d|(?<=\$[A-Z]{1,3})(?<!\$)\d/iu.test(meant.replace(/"[^"]*"/g, ""))) throw new Error("a name: " + name);
    return partOf(meant, [0, 0], { ...world, name: () => undefined });
  };
  const call = (name: string): Part => {
    const given: Part[] = [];
    if (!take(")")) do given.push([",", ")"].includes(mark() ?? "") ? part(0, () => null) : level(0)); while (take(",") || (need(")"), false));
    const by = given.reduce((all, each) => all | each.by, 0), run = (r: number, c: number) => given.map(each => each.run(r, c));
    if (name === "ROW" || name === "COLUMN") {
      const row = name === "ROW", [of] = given;
      return part(of ? of.by : row ? 1 : 2, (r, c) => { if (!of) return (row ? r : c) + 1; const { top, left } = block(of.run(r, c)); if (top === undefined) throw NO_VALUE; return (row ? top : left!) + 1; });
    }
    const whole = WHOLE[name], each = SINGLE[name];
    if (whole) return part(by, (r, c) => whole(...run(r, c)));
    if (!each || world.late && /^(TODAY|NOW|DATE|YEAR|MONTH|DAY|WEEKDAY|EDATE|EOMONTH|TEXT|VALUE|DATEVALUE)$/.test(name)) throw new Error("a function: " + name);
    return part(by, (r, c) => spread(run(r, c), each));
  };
  const all = level(0);
  if (at < tokens.length) throw new Error("not understood: " + formula);
  return all;
}
