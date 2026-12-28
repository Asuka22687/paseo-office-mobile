import type { Area, CellStyle } from "../shared";
import { areasIn } from "./cells";
import { type Block, compare, compile, deviation, Fault, holds, percentile, tally, type Value, type World } from "./formula";
import { bytes, type Colors, type Dress, dressOf, hexOf, mixed, type Worn } from "./looks";
import { type Attributes, element, elements, unescapeXml } from "./xml";

// What conditional formats make of the cells, worked out here for the rows the app asks for. A rule that is not understood is
// left out: a cell without its color is better than one with the wrong color.

/** A point of a scale, a bar or a set of icons. */
interface Point { type: string; value?: string; /** Reaching it is not enough. */ beyond?: boolean }
export interface Rule {
  /** Where it holds, as Excel writes it: `A1:B5 D3`. */
  cells: string;
  /** As in the file: "cellIs", "top10". What is not one of those that look at the other cells asks its first formula. */
  type: string;
  /** The lowest goes first. */
  priority: number;
  /** Rules after it do not count where it holds. */
  stop?: boolean;
  dress?: Dress;
  operator?: string;
  formulas: string[];
  /** Of the largest and smallest: how many, or how many percent. */
  rank?: number; percent?: boolean;
  /** The smallest, or what is below the average. */
  below?: boolean;
  /** How far from the average, in standard deviations, and whether being just there will do. */
  deviations?: number; equal?: boolean;
  points?: Point[];
  /** Of a scale from its lowest point on, of a bar for numbers above and below zero. */
  colors?: string[];
  /** The number that Excel's XlIcon has for each icon, from the lowest on, and none below one. */
  icons?: number[];
  /** Only the bar or the icon shows. */
  alone?: boolean;
  bar?: { gradient?: boolean; /** The color of a line around it. */ line?: string; /** The part of the cell that the smallest and the largest number fill. */ least: number; most: number; /** From the right. */ back?: boolean; axis: "automatic" | "middle" | "none" };
}

// ---- From the file

const SETS: Record<string, number[]> = {
  "3Arrows": [3, 2, 1], "3ArrowsGray": [6, 5, 4], "3Flags": [9, 8, 7], "3TrafficLights1": [12, 11, 10], "3TrafficLights2": [16, 15, 14], "3Signs": [18, 17, 10], "3Symbols": [21, 20, 19], "3Symbols2": [24, 23, 22], "3Stars": [44, 43, 42], "3Triangles": [47, 46, 45],
  "4Arrows": [3, 26, 25, 1], "4ArrowsGray": [6, 28, 27, 4], "4RedToBlack": [32, 31, 30, 29], "4Rating": [38, 39, 40, 41], "4TrafficLights": [13, 12, 11, 10],
  "5Arrows": [3, 26, 2, 25, 1], "5ArrowsGray": [6, 28, 5, 27, 4], "5Rating": [37, 38, 39, 40, 41], "5Quarters": [36, 35, 34, 33, 32], "5Boxes": [52, 51, 50, 49, 48],
};
const on = (value: string | undefined, otherwise = false) => value === undefined ? otherwise : value === "1" || value === "true";

/** The rules below the cells of a sheet. The newer ones stand in another place, some of them as an addition to one of the others. */
export function readRules(xml: string, dresses: Dress[], color: Colors): Rule[] {
  const rules: Rule[] = [], byId = new Map<string, Rule>(), at = xml.indexOf("conditionalFormattings"), [old, added] = at < 0 ? [xml, ""] : [xml.slice(0, at), xml.slice(at)];
  const read = (has: Attributes & { inner: string }, cells: string, newer = false) => {
    const { inner } = has, colors = (name: string) => [...elements(inner, name)].map(each => color(each)), [ownColor] = colors("color"), known = newer ? byId.get(has.id ?? "") : undefined, scale = element(inner, "colorScale"), bar = element(inner, "dataBar"), icons = element(inner, "iconSet");
    const rule: Rule = known ?? {
      cells, type: has.type ?? "", priority: Number(has.priority ?? 1e9), formulas: [...elements(inner.replace(/<(\w+:)?cfvo\b[\s\S]*?<\/\1?cfvo>/g, ""), "formula|f")].map(each => unescapeXml(each.inner)),
      stop: on(has.stopIfTrue), operator: has.operator, dress: has.dxfId ? dresses[Number(has.dxfId)] : dressOf(element(inner, "dxf")?.inner ?? "", color),
      rank: Number(has.rank ?? 10), percent: on(has.percent), below: on(has.bottom) || !on(has.aboveAverage, true), deviations: Number(has.stdDev ?? 0), equal: on(has.equalAverage),
    };
    const points = [...elements(inner, "cfvo")].map(({ type = "", val, gte, inner }): Point => ({ type, value: val ?? (inner && unescapeXml(element(inner, "f")?.inner ?? "")), beyond: !on(gte, true) }));
    if (points.length) rule.points = points;
    if (scale) rule.colors = colors("color").map(each => each ?? "#FFFFFF");
    if (bar) {
      const plus = rule.colors?.[0] ?? colors("fillColor")[0] ?? ownColor ?? "#638EC6", [minus = "#FF0000"] = colors("negativeFillColor");
      rule.colors = [plus, !newer || on(bar.negativeBarColorSameAsPositive) ? plus : minus];
      rule.alone = !on(bar.showValue, !rule.alone);
      // Without the addition it is a bar of Excel 2007, which is never shorter than a tenth.
      rule.bar = newer ? { gradient: on(bar.gradient, true), line: on(bar.border) ? colors("borderColor")[0] ?? plus : undefined, least: Number(bar.minLength ?? 0) / 100, most: Number(bar.maxLength ?? 100) / 100, back: bar.direction === "rightToLeft", axis: bar.axisPosition === "none" || bar.axisPosition === "middle" ? bar.axisPosition : "automatic" }
        : { gradient: true, least: Number(bar.minLength ?? 10) / 100, most: Number(bar.maxLength ?? 90) / 100, axis: "none" };
    }
    if (icons) {
      const own = [...elements(inner, "cfIcon")].map(({ iconSet = "", iconId }) => SETS[iconSet]?.[Number(iconId)] ?? -1), all = own.length ? own : SETS[icons.iconSet ?? "3TrafficLights1"];
      if (!all) return;
      rule.icons = on(icons.reverse) ? all.slice().reverse() : all;
      rule.alone = !on(icons.showValue, true);
    }
    if (known) return;
    rules.push(rule);
    const id = element(inner, "id")?.inner;
    if (id) byId.set(id, rule);
  };
  for (const { sqref = "", inner } of elements(old, "conditionalFormatting")) for (const has of elements(inner, "cfRule")) read(has, sqref);
  for (const { inner } of elements(added, "conditionalFormatting")) for (const has of elements(inner, "cfRule")) read(has, element(inner, "sqref")?.inner ?? "", true);
  return rules;
}

// ---- What they come to

type Test = (row: number, col: number, value: Value) => Worn | undefined;

const HIDDEN = ";;;";
/** Excel's icons in the order of its XlIcon, from letters that every Korean font has: the color, and how far it is turned or, of ○ and □, how full it is. */
const ICONS = "↑g ↑y90 ↑r180 ↑a ↑a90 ↑a180 ⚑g ⚑y ⚑r ○g100 ○y100 ○r100 ○k100 ○g100 ○y100 ○r100 ▲y ◆r √g !y ×r √g !y ×r ↑y45 ↑y135 ↑a45 ↑a135 ○r100 ○p100 ○a100 ○k100 ○k75 ○k50 ○k25 ○k □b □b25 □b50 □b75 □b100 ★y ★l ☆y ▲g ━y ▼r □b100 □b75 □b50 □b25 □b".split(" ");
const INKS: Record<string, string> = { g: "#68A490", y: "#EAC282", l: "#F5E1C1", r: "#D65532", a: "#808080", k: "#505050", p: "#EDB2A3", b: "#4A7DB1" };
const iconOf = (icon: number): CellStyle["icon"] => { const about = ICONS[icon - 1]; return about ? [about[0], INKS[about[1]], Number(about.slice(2))] : undefined; };

/** How a rule tells for each cell. Throws where it has a formula that is not understood. */
function testOf(rule: Rule, areas: Area[], world: World): Test {
  const { type, dress = { style: {} }, below = false, points = [], colors = [], bar, icons = [] } = rule, own: Worn = { ...dress, key: "" }, base: [number, number] = [Math.min(...areas.map(area => area[0])), Math.min(...areas.map(area => area[1]))];
  const asked = rule.formulas.map(formula => compile(formula, base, world)), formula = (row: number, col: number, n = 0) => { const value = asked[n]?.(row, col) ?? null; if (value instanceof Fault) throw value; return value; };
  let known: { sorted: Float64Array; errors: boolean; cells: Block } | undefined;
  /** All numbers it looks at. Worked out once somebody asks for a cell with one. */
  const all = () => {
    if (known) return known;
    const numbers: number[] = [], blocks = areas.map(area => world.cells(area));
    let errors = false;
    const cells: Block = { rows: blocks.reduce((rows, each) => rows + each.rows * each.cols, 0), cols: 1, at: () => null, each: visit => { for (const each of blocks) each.each(visit); } };
    cells.each(value => { if (typeof value === "number") numbers.push(value); else if (value instanceof Fault) errors = true; });
    return known = { sorted: Float64Array.from(numbers).sort(), errors, cells };
  };
  const once = <T>(make: () => T) => { let made: { value: T } | undefined; return () => (made ??= { value: make() }).value; };
  /** The number a point stands for. */
  const limit = ({ type, value = "" }: Point): number => {
    const { sorted } = all(), low = sorted[0], high = sorted[sorted.length - 1];
    if (type === "min") return low;
    if (type === "max") return high;
    if (type === "autoMin") return Math.min(0, low);
    if (type === "autoMax") return Math.max(0, high);
    const given = compile(value, base, world)(...base);
    if (typeof given !== "number") throw new Fault("#VALUE!");
    return type === "percent" ? low + (high - low) * given / 100 : type === "percentile" ? percentile(sorted, given / 100) : given;
  };
  const limits = once(() => points.map(limit));
  switch (type) {
    case "cellIs": {
      const { operator = "equal" } = rule;
      return (row, col, value) => {
        if (operator === "between" || operator === "notBetween") {
          const [a, b] = [formula(row, col), formula(row, col, 1)], [low, high] = compare(a, b) > 0 ? [b, a] : [a, b];
          return (compare(value, low) >= 0 && compare(value, high) <= 0) === (operator === "between") ? own : undefined;
        }
        const way = compare(value, formula(row, col));
        return (operator === "equal" ? way === 0 : operator === "notEqual" ? way !== 0 : operator === "lessThan" ? way < 0 : operator === "greaterThan" ? way > 0 : operator === "lessThanOrEqual" ? way <= 0 : way >= 0) ? own : undefined;
      };
    }
    case "duplicateValues": case "uniqueValues":
      return (_row, _col, value) => value !== null && (tally(all().cells)(value) > 1) === (type === "duplicateValues") ? own : undefined;
    case "top10": {
      const edge = once(() => { const { sorted: { length }, sorted } = all(), { rank = 10 } = rule, count = Math.max(1, Math.min(length, rule.percent ? Math.floor(length * rank / 100) : rank)); return sorted[below ? count - 1 : length - count]; });
      return (_row, _col, value) => typeof value === "number" && (below ? value <= edge() : value >= edge()) ? own : undefined;
    }
    case "aboveAverage": {
      const edge = once(() => {
        const { sorted, errors } = all(), numbers = [...sorted], { deviations = 0 } = rule;
        if (deviations && errors) return Number.NaN;
        return numbers.reduce((sum, value) => sum + value, 0) / numbers.length + (deviations && (below ? -1 : 1) * deviations * deviation(numbers, true));
      });
      return (_row, _col, value) => typeof value === "number" && (below ? value < edge() : value > edge() || rule.equal && value === edge()) || below && rule.equal && value === edge() ? own : undefined;
    }
    case "colorScale": {
      // Points that are in another order are put into the right one. The colors stay.
      const steps = once(() => limits().slice().sort((a, b) => a - b)), inks = colors.map(ink => bytes(ink.slice(1)));
      return (_row, _col, value) => {
        if (typeof value !== "number") return undefined;
        const at = steps(), over = at.findLastIndex(step => value >= step), next = Math.min(over + 1, at.length - 1), part = over < 0 || over === next ? 0 : (value - at[over]) / (at[next] - at[over]);
        const [from, to] = [inks[Math.max(0, over)], inks[next]], bg = "#" + hexOf(from.map((ink, i) => ink + Math.trunc((to[i] - ink) * part)));
        return { key: bg, style: { bg } };
      };
    }
    case "dataBar": {
      const { gradient, line, least, most, back, axis } = bar!, code = rule.alone ? HIDDEN : undefined;
      return (_row, _col, value) => {
        if (typeof value !== "number") return undefined;
        let [low, high] = limits();
        if (low > high) [low, high] = [high, low];
        const at = Math.min(high, Math.max(low, value)), ink = colors[value < 0 ? 1 : 0], range = high - low;
        // Without numbers below zero a bar begins at the left, without any above it at the right, else on a line that stands for zero.
        const zero = axis === "none" || low >= 0 ? 0 : axis === "middle" ? 0.5 : high <= 0 ? 1 : -low / range, scale = axis === "middle" ? 2 * Math.max(-low, high) : range;
        let [from, to] = zero === 0 ? [0, range ? least + (most - least) * (at - low) / range : most] : zero === 1 ? [range ? 1 - (high - at) / range : 0, 1] : [zero, zero + at / scale].sort((a, b) => a - b);
        if (back) [from, to] = [1 - to, 1 - from];
        [from, to] = [from, to].map(part => Math.round(part * 1000) / 1000);
        return { key: `${ink}${from}-${to}`, code, style: to > from ? { bar: [from, to, gradient ? mixed(ink, "#FFFFFF", 0.7) : ink, line] } : {} };
      };
    }
    case "iconSet":
      return (_row, _col, value) => {
        if (typeof value !== "number") return undefined;
        const icon = icons[Math.max(0, limits().findLastIndex((step, i) => points[i].beyond ? value > step : value >= step))] ?? -1;
        return { key: "i" + icon, code: rule.alone ? HIDDEN : undefined, style: { icon: iconOf(icon) } };
      };
    default:
      return (row, col, value) => type === "notContainsBlanks" && value instanceof Fault || holds(formula(row, col)) ? own : undefined;
  }
}

/** What asks for all cells it is about before it can tell of one. */
const needsAll = ({ type, points = [] }: Rule) => /^(?:duplicateValues|uniqueValues|top10|aboveAverage)$/.test(type) || points.some(point => point.type !== "num" && point.type !== "formula");
/** How long one rule may take in all, and for each row on average, in milliseconds. One that takes longer than both is given up. */
const PATIENCE = 3000, ROW_PATIENCE = 10;
const isSlow = ({ spent, rows }: Known) => spent >= Math.max(PATIENCE, rows * ROW_PATIENCE);
interface Known { areas: Area[]; test: Test; stop: boolean; spent: number; rows: number; /** The cells it looks at wherever it is asked, and that they are being read. */ asks: [area: Area, sheet?: string][]; reading?: Promise<void> }

/** The dresses for the cells of a sheet, as far as conditions ask for them. */
export class Conditions {
  private readonly rules: Known[] = [];
  /** How many took too long. */
  lost = 0;
  constructor(rules: Rule[], world: World) {
    for (const [n, rule] of rules.slice().sort((a, b) => a.priority - b.priority).entries()) try {
      const areas = areasIn(rule.cells), asks: Known["asks"] = needsAll(rule) ? areas.map(area => [area]) : [], test = testOf(rule, areas, { ...world, ahead: (...ask) => asks.push(ask) });
      this.rules.push({ areas, asks, spent: 0, rows: 0, stop: !!rule.stop, test: (row, col, value) => { const worn = test(row, col, value); return worn && { ...worn, key: n + worn.key }; } });
    } catch { /* Not understood. */ }
  }
  /** Has `read` get what the rules for these rows ask for. Until then they say nothing. */
  async ready(start: number, end: number, read: (...ask: Known["asks"][number]) => Promise<void>) {
    for (const rule of this.rules) if (rule.asks.length && rule.areas.some(([top, , bottom]) => top < end && bottom >= start))
      await (rule.reading ??= (async () => { for (const ask of rule.asks) await read(...ask); rule.asks = []; })());
  }
  /** What those that a row has something to do with say about its cells, the most important first. */
  of(row: number) {
    const here = this.rules.flatMap(rule => { const cols = rule.areas.filter(([top, , bottom]) => row >= top && row <= bottom).map(([, left, , right]) => [left, right]); return cols.length && !rule.asks.length && !isSlow(rule) ? [{ cols, rule }] : []; });
    for (const { rule } of here) rule.rows++;
    return here.length ? (col: number, value: Value): Worn[] => {
      const found: Worn[] = [];
      for (const { cols, rule } of here) if (cols.some(([left, right]) => col >= left && col <= right)) {
        const from = performance.now(), slow = isSlow(rule);
        let worn: Worn | undefined;
        try { worn = rule.test(row, col, value); } catch { /* An error is no yes. */ }
        rule.spent += performance.now() - from;
        if (!slow && isSlow(rule)) this.lost++;
        if (worn) { found.push(worn); if (rule.stop) break; }
      }
      return found;
    } : undefined;
  }
}
