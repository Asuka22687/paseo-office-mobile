import { korean } from "../../core/shared/words";
// Numbers, dates and text as Excel shows them on a Korean PC. scripts/fixtures/formats.json is what Excel itself shows. The PC shows cells with it,
// and the app those whose format was changed and is not saved yet: so nothing here is newer than what a phone knows.

const enum Is { Words, Digit, Point, Comma, Percent, Exponent, Slash, General, Typed, Date, Elapsed, Half }
interface Token { is: Is; text: string }
interface Section {
  tokens: Token[];
  test?: (value: number) => boolean;
  /** A negative number shows here without its sign: the section is only for those. */
  bare?: boolean;
  color?: number;
  korean?: boolean;
  /** Which digits instead of 0 to 9: `[DBNum4]` spells a sum out. */
  spelled?: number;
}
export interface Format {
  /** In Excel's own letters. */
  code: string;
  /** Whether the number is a day or a time, which the formula bar shows as one. */
  date: boolean;
  /** A time with parts of its seconds. */
  fine: boolean;
  percent: boolean;
  /** Nobody chose a format, so Excel shows as many decimals as the column has room for. */
  general: boolean;
  /** The workbook counts days from 1904. */
  late: boolean;
  /** Every letter a number can show with it. */
  letters: string;
  show(value: number | string | boolean): string;
  /** Which of COLORS the format gives the number, as many do to negative ones, or -1. */
  color(value: number): number;
}

export const COLORS = Object.entries({ black: "#000000", blue: "#0000FF", cyan: "#00FFFF", green: "#00FF00", magenta: "#FF00FF", red: "#FF0000", white: "#FFFFFF", yellow: "#FFFF00" });
const DAYS = ["일", "월", "화", "수", "목", "금", "토"], WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const TOO_WIDE = "#######";

const TOKEN = /"([^"]*)"?|\\([\s\S]?)|([_*])[\s\S]?|\[([^\]]*)\]|(General)|(AM\/PM|A\/P)|(E[+-])|(y+|m+|d+|h+|s+|a{3,}|e+|g+)|([0#?])|([\s\S])/gi;

function parse(code: string): Section[] {
  // The PC's own long date and time.
  code = code.replace(/^\[\$-(?:F800|x-sysdate)\][^;]*/i, korean() ? '[$-412]yyyy"년" m"월" d"일" dddd' : "dddd, mmmm d, yyyy").replace(/^\[\$-(?:F400|x-systime)\][^;]*/i, korean() ? "[$-412]AM/PM h:mm:ss" : "h:mm:ss AM/PM").replace(/^B[12](?=[a-z])/i, "");
  let section: Section = { tokens: [] };
  const sections = [section], add = (is: Is, text: string) => section.tokens.push({ is, text });
  code.replace(TOKEN, (mark, quoted, escaped, space, bracket, general, half, exponent, date, digit) => {
    if (quoted !== undefined || escaped !== undefined) add(Is.Words, quoted ?? escaped);
    // `_)` leaves the room of a bracket, `*-` fills the cell, whose width is not known here.
    else if (space) { if (space === "_") add(Is.Words, " "); }
    else if (bracket !== undefined) {
      const [, compare, limit] = /^([<>=]+)\s*(-?[\d.]+(?:E[+-]?\d+)?)$/i.exec(bracket) ?? [], [, symbol, place] = /^\$([^-]*)(?:-(.*))?$/.exec(bracket) ?? [], n = Number(limit);
      if (compare) section.test = v => compare === ">=" ? v >= n : compare === "<=" ? v <= n : compare === ">" ? v > n : compare === "<" ? v < n : compare === "=" ? v === n : v !== n;
      if (compare) section.bare = compare[0] === "<" && n <= 0 && compare !== "<>" || compare === "=" && n < 0;
      else if (symbol !== undefined) { if (symbol) add(Is.Words, symbol); if (/412$|^ko/i.test(place ?? "")) section.korean = true; }
      else if (/^(h+|m+|s+)$/i.test(bracket)) add(Is.Elapsed, bracket.toLowerCase());
      else if (/^DBNum\d$/i.test(bracket)) section.spelled = Number(bracket[5]);
      else section.color ??= COLORS.findIndex(([name]) => name === bracket.toLowerCase());
    } else if (general) add(Is.General, "");
    else if (half) add(Is.Half, half);
    else if (exponent) add(Is.Exponent, exponent[1]);
    else if (date) add(Is.Date, date.toLowerCase());
    else if (digit) add(Is.Digit, digit);
    else if (mark === ";") sections.push(section = { tokens: [] });
    else add(({ ".": Is.Point, ",": Is.Comma, "%": Is.Percent, "/": Is.Slash, "@": Is.Typed } as Record<string, Is>)[mark] ?? Is.Words, mark);
    return "";
  });
  return sections;
}

/** A number as digits and where its point is: 0.0123 is "123" and -1. Excel knows 15 digits, and rounds those. */
function digitsOf(value: number): [digits: string, point: number] {
  const plain = value ? String(value) : "", dot = plain.indexOf(".");
  // At most 15 digits as they are, by far the most common.
  if (plain.length < (dot < 0 ? 16 : 17) && !plain.includes("e")) {
    let zeros = 0;
    while (plain[zeros] === "0" || zeros === dot) zeros++;
    return dot < 0 ? [plain, plain.length] : dot === 1 && zeros ? [plain.slice(zeros), 2 - zeros] : [plain.slice(0, dot) + plain.slice(dot + 1), dot];
  }
  const [, first, rest, power] = /^(\d)\.?(\d*)e([+-]\d+)$/.exec(value.toExponential(14))!;
  return [(first + rest).replace(/0+$/, ""), Number(power) + 1];
}
/** The number behind the one with these digits. */
function after(digits: string): string {
  const at = digits.length - 1 - /9*$/.exec(digits)![0].length;
  return (at < 0 ? "1" : digits.slice(0, at) + (Number(digits[at]) + 1)) + "0".repeat(digits.length - 1 - at);
}
/** What is before the point and the `places` digits behind it. */
function round([digits, point]: [string, number], places: number): [whole: string, fraction: string] {
  const keep = point + places;
  let kept = keep > 0 ? digits.slice(0, keep).padEnd(keep, "0") : "";
  if (keep >= 0 && digits[keep] >= "5") kept = after(kept);
  const cut = kept.length - places;
  return cut > 0 ? [kept.slice(0, cut), kept.slice(cut)] : ["", kept.padStart(places, "0")];
}
const power = (value: number) => (value < 0 ? "-" : "+") + String(Math.abs(value)).padStart(2, "0");

/** As a cell without a format shows a number: in at most eleven characters. */
function general(value: number): string {
  if (Number.isInteger(value) && value < 1e11) return String(value);
  const parts = digitsOf(value), [digits, point] = parts, join = ([whole, fraction]: [string, string]) => (whole || "0") + `.${fraction}`.replace(/\.?0*$/, "");
  if (point <= 0 && 2 - point + digits.length <= 11) return join(round(parts, digits.length - point));
  if (point > -4 && point < 12) {
    const text = join(round(parts, point > 0 ? Math.max(0, 10 - point) : 9));
    if (text.length < 12) return text;
  }
  const places = Math.abs(point - 1) > 99 ? 4 : 5, mantissa = join(round([digits, 1], places));
  return mantissa === "10" ? `1E${power(point)}` : `${mantissa}E${power(point - 1)}`;
}

/** Puts digits where the format has room for them, from the right. Those that are left over go before the first. */
function fill(tokens: Token[], digits: string, group = false): string {
  let text = "", at = digits.length, written = 0, left = 0;
  for (const token of tokens) if (token.is === Is.Digit) left++;
  const put = (digit: string) => { if (group && written && written % 3 === 0) text = "," + text; text = digit + text; written++; };
  for (let i = tokens.length - 1; i >= 0; i--) {
    const { is, text: mark } = tokens[i];
    if (is !== Is.Digit) { text = (is === Is.Percent ? "%" : mark) + text; continue; }
    left--;
    if (at > 0) do put(digits[--at]); while (!left && at > 0);
    else if (mark === "0") put("0");
    else if (mark === "?") text = " " + text;
  }
  return text;
}
function fillFraction(tokens: Token[], digits: string): string {
  const used = digits.replace(/0+$/, "").length;
  let text = "", i = 0;
  for (const { is, text: mark } of tokens) {
    if (is !== Is.Digit) text += mark;
    else { text += i < used || mark === "0" ? digits[i] : mark === "?" ? " " : ""; i++; }
  }
  return text;
}

const isDigit = (token: Token | undefined) => token?.is === Is.Digit;
const lastDigitOf = (tokens: Token[]) => { let at = tokens.length - 1; while (at >= 0 && !isDigit(tokens[at])) at--; return at; };
/** Shows the size of a number. Its sign goes before everything else, and is left out where only a zero is left of it. */
type Show = (value: number, sign: string) => string;

function numbers({ tokens }: Section): Show {
  const dot = tokens.findIndex(token => token.is === Is.Point), lastInt = lastDigitOf(tokens.slice(0, Math.max(0, dot))), lastDigit = lastDigitOf(tokens);
  // A comma between digits groups them. Behind the last one, or the last before the point, it leaves out three digits, as each percent sign adds two.
  let shift = 0, group = false;
  tokens = tokens.filter((token, i) => {
    if (token.is === Is.Percent) shift += 2;
    if (token.is !== Is.Comma || i === 0 || !isDigit(tokens[i - 1]) && tokens[i - 1].is !== Is.Comma) return true;
    if (i > lastDigit || i > lastInt && i < dot) shift -= 3; else group = true;
    return false;
  });
  const slash = tokens.findIndex(token => token.is === Is.Slash);
  if (slash > 0 && isDigit(tokens[slash - 1])) return fractions(tokens, slash);
  const exponent = tokens.findIndex(token => token.is === Is.Exponent), end = exponent < 0 ? tokens.length : exponent;
  let point = tokens.findIndex(token => token.is === Is.Point);
  if (point < 0 || point > end) point = end;
  const before = tokens.slice(0, point), behind = tokens.slice(point, end), places = behind.filter(isDigit).length, room = before.filter(isDigit).length || 1;
  if (exponent < 0) return (value, sign) => {
    const [digits, at] = digitsOf(value), [whole, fraction] = round([digits, digits ? at + shift : 0], places);
    return (lastDigit < 0 || /[1-9]/.test(whole + fraction) ? sign : "") + fill(before, whole.replace(/^0+/, ""), group) + fillFraction(behind, fraction);
  };
  return (value, sign) => {
    const [digits, at] = digitsOf(value), split = (at: number, digits: string) => { const more = ((at - 1) % room + room) % room; return [more, ...round([digits, more + 1], places)] as const; };
    let last = digits ? at : 1, [more, whole, fraction] = split(last, digits);
    if (whole.length > more + 1) [more, whole, fraction] = split(++last, "1");
    const by = digits ? last - 1 - more : 0;
    return sign + fill(before, digits ? whole : "0".repeat(room), group) + fillFraction(behind, fraction) + "E" + (by < 0 ? "-" : tokens[exponent].text === "+" ? "+" : "") + fill(tokens.slice(exponent + 1), String(Math.abs(by)).replace(/^0$/, ""));
  };
}
/** The upper and lower number of the closest fraction, the lower one up to `most`. */
function nearest(value: number, most: number): [number, number] {
  let [above, below, lastAbove, lastBelow] = [1, 0, 0, 1];
  for (let rest = value; ; ) {
    const next = Math.floor(rest);
    if (next * below + lastBelow > most) return [above, below];
    [above, below, lastAbove, lastBelow] = [next * above + lastAbove, next * below + lastBelow, above, below];
    if (rest - next < 5e-8) return [above, below];
    rest = 1 / (rest - next);
  }
}
function fractions(tokens: Token[], slash: number): Show {
  let top = slash - 1, bottom = slash + 1;
  while (isDigit(tokens[top - 1])) top--;
  while (isDigit(tokens[bottom]) || /^\d$/.test(tokens[bottom]?.text)) bottom++;
  const under = tokens.slice(slash + 1, bottom).map(token => token.text).join(""), fixed = /[1-9]/.test(under) ? Number(under.replace(/\D/g, "0")) : 0, most = 10 ** under.length - 1;
  const whole = tokens.slice(0, top), above = tokens.slice(top, slash), mixed = whole.some(isDigit), blank = " ".repeat(slash - top + 1 + under.length);
  return (value, sign) => {
    let full = mixed ? Math.floor(value) : 0, [count, by] = fixed ? [Math.round((value - full) * fixed + 1e-9), fixed] : nearest(value - full, most);
    if (mixed && count === by) { full++; count = 0; }
    if (!count) by = fixed || 1;
    const part = mixed && !count && above.every(token => token.text !== "0") ? blank : fill(above, count ? String(count) : mixed ? "" : "0") + "/" + String(by).padEnd(under.length);
    return (mixed || count ? sign : "") + fill(whole, full || !count && mixed ? String(full) : "") + part + tokens.slice(bottom).map(token => token.text).join("");
  };
}

/** The day `serial` as [year, month, day]. Excel believes in a February 29, 1900, and calls the day before that year a 0th. */
export function dayOf(serial: number): [year: number, month: number, day: number] {
  if (serial === 0 || serial === 60) return serial ? [1900, 2, 29] : [1900, 1, 0];
  const day = new Date((serial - (serial < 60 ? 25568 : 25569)) * 86_400_000);
  return [day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()];
}
function dates({ tokens, korean }: Section, late: boolean): Show {
  const marks = tokens.filter(({ is }) => is === Is.Date || is === Is.Elapsed), only = marks.every(mark => mark.is === Is.Elapsed), half = tokens.some(({ is }) => is === Is.Half);
  // An m next to hours or seconds counts minutes.
  const minutes = new Set(marks.filter(({ text }, i) => /^mm?$/.test(text) && (marks[i - 1]?.text[0] === "h" || marks[i + 1]?.text[0] === "s")));
  let parts = 0;
  const decimal = new Set<Token>();
  tokens = tokens.filter((_, i) => {
    let from = i;
    while (isDigit(tokens[from])) from--;
    if (from === i) return true;
    if (tokens[from].is === Is.Point) { decimal.add(tokens[from]); parts = Math.max(parts, i - from); return false; }
    return true;
  });
  const steps = 10 ** parts, last = 2_958_466 - (late ? 1462 : 0);
  return (value, sign) => {
    if (sign && !only && !late || value >= last && !(only && marks.length === 1)) return TOO_WIDE;
    // The day by itself, as half a second is lost in a number that large.
    const total = Math.floor(value) * 86400 * steps + Math.round(value % 1 * 86400 * steps), seconds = Math.floor(total / steps), days = Math.floor(seconds / 86400);
    const [year, month, day] = value < last ? dayOf(days + (late ? 1462 : 0)) : [0, 0, 0], hour = Math.floor(seconds / 3600) % 24, week = (days + (late ? 5 : 6)) % 7;
    return sign + tokens.map(token => {
      const { is, text } = token, two = (n: number) => String(n).padStart(Math.min(text.length, 2), "0");
      if (is === Is.Half) return korean ? hour < 12 ? "오전" : "오후" : hour < 12 ? text.split("/")[0] : text.split("/")[1];
      if (is === Is.Elapsed) return String(Math.floor(seconds / (text[0] === "h" ? 3600 : text[0] === "m" ? 60 : 1))).padStart(text.length, "0");
      if (is === Is.Slash) return "-";
      if (is === Is.Point) return decimal.has(token) ? "." + String(total % steps).padStart(parts, "0") : ".";
      if (is !== Is.Date) return text;
      if (minutes.has(token)) return two(Math.floor(seconds / 60) % 60);
      switch (text[0]) {
        case "y": return text.length < 3 ? String(year % 100).padStart(2, "0") : String(year);
        case "e": return String(year);
        case "g": return ""; // The name of an era, which Korea has none of.
        case "m": return text.length < 3 ? two(month) : korean ? month + (text.length === 4 ? "월" : "") : MONTHS[month - 1].slice(0, text.length === 4 ? 99 : text.length === 3 ? 3 : 1);
        case "d": return text.length < 3 ? two(day) : korean ? DAYS[week] + (text.length > 3 ? "요일" : "") : WEEKDAYS[week].slice(0, text.length > 3 ? 99 : 3);
        case "a": return DAYS[week] + (text.length > 3 ? "요일" : "");
        case "h": return two(half ? (hour + 11) % 12 + 1 : hour);
        default: return two(seconds % 60);
      }
    }).join("");
  };
}

/** The same few hundred days fill whole columns. */
function remembered(show: Show): Show {
  const known = new Map<number, string>();
  return (value, sign) => {
    let text = sign ? undefined : known.get(value);
    if (text === undefined) {
      text = show(value, sign);
      if (known.size > 5000) known.clear();
      if (!sign) known.set(value, text);
    }
    return text;
  };
}

const SPELLED = [["０一二三四五六七八九", "十百千", "万億兆"], ["零壹貳參四伍六七八九", "拾百阡", "萬億兆"], ["０１２３４５６７８９", "十百千", "万億兆"], ["영일이삼사오육칠팔구", "십백천", "만억조"]];
/** 1234 as 一千二百三十四. The third way leaves out a one before ten, a hundred and a thousand. */
function spell(value: number, how: number): string {
  const [digits, small, large] = SPELLED[how - 1] ?? SPELLED[0], [text, point] = digitsOf(value), [whole, fraction] = round([text, point], Math.max(0, text.length - point));
  let said = "";
  whole.split("").forEach((digit, i) => {
    const place = whole.length - 1 - i, four = place % 4;
    if (digit !== "0") said += (how === 3 && digit === "1" && four ? "" : digits[+digit]) + (four ? small[four - 1] : "");
    if (!four && place && Number(whole.slice(Math.max(0, i - 3), i + 1))) said += large[place / 4 - 1] ?? "";
  });
  return (said || digits[0]) + (fraction ? "." + [...fraction].map(digit => digits[+digit]).join("") : "");
}

function make(code: string, late: boolean): Format {
  const sections = parse(code), typed = sections.length > 3 ? sections[3] : sections.at(-1)!.tokens.some(token => token.is === Is.Typed) ? sections.at(-1) : undefined;
  const forNumbers = sections.filter((section, i) => section !== typed && i < 3), dated = new Set<Section>();
  const shows = new Map(forNumbers.map(section => {
    const has = (...kinds: Is[]) => section.tokens.some(token => kinds.includes(token.is));
    if (has(Is.General)) return [section, (value, sign) => sign + section.tokens.map(token => token.is === Is.General ? section.spelled ? spell(value, section.spelled) : general(value) : token.text).join("")] as [Section, Show];
    // Excel does not open a workbook with `0 g` or `0 s`, which other programs write for a unit.
    if (has(Is.Date, Is.Elapsed, Is.Half) && !isDigit(section.tokens.find(({ is }) => [Is.Digit, Is.Date, Is.Elapsed, Is.Half].includes(is)))) return dated.add(section), [section, remembered(dates(section, late))] as [Section, Show];
    return [section, numbers(section)] as [Section, Show];
  }));
  const [first, second, third] = forNumbers, conditions = !!(first?.test || second?.test);
  if (second && !conditions) second.bare = true;
  const pick = (value: number) => {
    if (!second) return first;
    if (first.test ? first.test(value) : third || conditions ? value > 0 : value >= 0) return first;
    return !third || (second.test ? second.test(value) : value < 0) ? second : third;
  };
  return {
    code, late, general: /^general$/i.test(code), letters: "0123456789.,-+e%:/# " + code.toLowerCase() + (dated.size ? [...MONTHS, ...WEEKDAYS, ...DAYS, "년요일월오전오후ap"].join("").toLowerCase() : "") + (/dbnum/i.test(code) ? SPELLED.flat().join("") : ""),
    date: dated.has(first), fine: dated.has(first) && first.tokens.some(({ is }, i, all) => is === Is.Point && isDigit(all[i + 1])), percent: !!first && !dated.has(first) && first.tokens.some(token => token.is === Is.Percent),
    show(value) {
      if (typeof value !== "number") {
        const text = typeof value === "string" ? value : value ? "TRUE" : "FALSE";
        return typed ? typed.tokens.map(token => token.is === Is.Typed ? text : token.text).join("") : text;
      }
      const section = pick(value), sign = value < 0 && !section?.bare ? "-" : "";
      return section ? shows.get(section)!(Math.abs(value), sign) : sign + general(Math.abs(value));
    },
    color: value => pick(value)?.color ?? -1,
  };
}

const known = new Map<string, Format>();
/** What `code`, such as `#,##0;[Red]-#,##0`, makes of a value. Workbooks from old Macs count days from 1904. */
export function formatOf(code = "General", late = false): Format {
  const key = late ? code + "|1904" : code;
  let format = known.get(key);
  if (!format) {
    if (known.size > 2000) known.clear();
    known.set(key, format = make(code, late));
  }
  return format;
}

/** The formats a workbook only has the numbers of, as a Korean Excel shows them. */
const BUILT_IN: Record<number, string> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 5: '"₩"#,##0;-"₩"#,##0', 6: '"₩"#,##0;[Red]-"₩"#,##0', 7: '"₩"#,##0.00;-"₩"#,##0.00', 8: '"₩"#,##0.00;[Red]-"₩"#,##0.00',
  9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??", 14: "yyyy-mm-dd", 15: "dd-mmm-yy", 16: "dd-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "yyyy-mm-dd h:mm",
  27: 'yyyy"年" mm"月" dd"日"', 28: "mm-dd", 29: "mm-dd", 30: "mm-dd-yy", 31: 'yyyy"년" mm"월" dd"일"', 32: 'h"시" mm"분"', 33: 'h"시" mm"분" ss"초"', 34: "yyyy-mm-dd", 35: "yyyy-mm-dd", 36: 'yyyy"年" mm"月" dd"日"',
  37: "#,##0;-#,##0", 38: "#,##0;[Red]-#,##0", 39: "#,##0.00;-#,##0.00", 40: "#,##0.00;[Red]-#,##0.00", 41: '_-* #,##0_-;-* #,##0_-;_-* "-"_-;_-@_-', 42: '_-"₩"* #,##0_-;-"₩"* #,##0_-;_-"₩"* "-"_-;_-@_-',
  43: '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-', 44: '_-"₩"* #,##0.00_-;-"₩"* #,##0.00_-;_-"₩"* "-"??_-;_-@_-', 45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0", 48: "##0.0E+0", 49: "@",
  50: 'yyyy"年" mm"月" dd"日"', 51: "mm-dd", 52: "yyyy-mm-dd", 53: "yyyy-mm-dd", 54: "mm-dd", 55: "yyyy-mm-dd", 56: "yyyy-mm-dd", 57: 'yyyy"年" mm"月" dd"日"', 58: "mm-dd",
};
/** Those that an English Excel shows in another way. */
const DOLLARS = (code: string) => code.replaceAll("₩", "$");
const ENGLISH: Record<number, string> = { 14: "m/d/yyyy", 15: "d-mmm-yy", 16: "d-mmm", 22: "m/d/yyyy h:mm" };
export const builtIn = (id: number): string | undefined => korean() ? BUILT_IN[id] : ENGLISH[id] ?? (BUILT_IN[id] && DOLLARS(BUILT_IN[id]));
