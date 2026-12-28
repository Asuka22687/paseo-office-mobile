import { type CellStyle, Holds, LOOK_STEP } from "../shared";
import { builtIn, COLORS, type Format, formatOf } from "../format";
import { isMalgun, THEME_FONT } from "../lines";
import { type Attributes, attributes, element, elements } from "./xml";

/** How cells with one format look, but for what depends on their contents. */
export interface Look {
  format: Format;
  /** The cell is formatted as text and keeps whatever is typed into it. */
  text: boolean;
  style: CellStyle;
  /** Somebody chose black for its letters, which the style of a table does not change. */
  black?: boolean;
}
/** It has a fill, a border or a bar, which show even in an empty cell. */
export const shows = ({ style }: Look) => !!(style.bg || style.bt || style.bb || style.bl || style.br || style.bar || style.icon);
/** What a conditional format or the style of a table changes about a cell: undefined for a fill takes away its own. With it come the format it gives a number, and the lines between the cells of a part of a table. */
export interface Dress { style: CellStyle; code?: string; inside?: Partial<Record<"horizontal" | "vertical", Line>> }
/** What a rule or a part of a table gives a cell, by a name that is the same for the same dress. */
export interface Worn extends Dress { key: string }

/**
 * The app knows each look by a number that depends on the file alone: the look's own, and what the contents add.
 * Without an alignment a number stands right, and TRUE or an error in the middle. How numbers are written goes along, for the app to change it.
 */
export function styleOf(looks: (index: number) => Look, id: number): CellStyle {
  const { style, format } = looks(Math.floor(id / LOOK_STEP)), variant = id % LOOK_STEP;
  return { ...style, ...(!format.general && { format: format.code }), ...(!style.h && variant && { h: variant === Holds.WORD ? "center" : "right" }), ...(variant >= Holds.COLOR && { color: COLORS[variant - Holds.COLOR][1] }) };
}

// ---- Colors

// In the order of Excel's theme numbers: lt1, dk1, lt2, dk2, accent1-6, hlink, folHlink.
const THEME = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
const OFFICE_THEME = ["FFFFFF", "000000", "E7E6E6", "44546A", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"];
export function readTheme(xml: string): string[] {
  return THEME.map((name, i) => /(?:srgbClr val|lastClr)="([0-9A-F]{6})"/i.exec(element(xml, name)?.inner ?? "")?.[1].toUpperCase() ?? OFFICE_THEME[i]);
}

const PALETTE: string[] = ("000000FFFFFFFF000000FF000000FFFFFF00FF00FF00FFFF" + "000000FFFFFFFF000000FF000000FFFFFF00FF00FF00FFFF" + "800000008000000080808000800080008080C0C0C0808080" + "9999FF993366FFFFCCCCFFFF660066FF80800066CCCCCCFF" +
  "000080FF00FFFFFF0000FFFF8000808000000080800000FF" + "00CCFFCCFFFFCCFFCCFFFF9999CCFFFF99CCCC99FFFFCC99" + "3366FF33CCCC99CC00FFCC00FF9900FF6600666699969696" + "003366339966003300333300993300993366333399333333" + "000000FFFFFF").match(/.{6}/g)!;

export const bytes = (hex: string) => [0, 2, 4].map(at => Number.parseInt(hex.slice(at, at + 2), 16));
export const hexOf = (rgb: number[]) => rgb.map(value => Math.round(value).toString(16).padStart(2, "0")).join("").toUpperCase();
/** Lighter or darker. Hue, saturation and lightness are whole numbers up to 240 to Excel, and it only gets its own colors with all this rounding. */
function tinted(hex: string, tint: number): string {
  const { floor } = Math, by = floor(Math.abs(tint) * 32_767.01) / 32_767, rgb = bytes(hex), max = Math.max(...rgb), min = Math.min(...rgb), sum = max + min, range = max - min, was = floor((sum * 240 + 255) / 510), room = was > 120 ? 510 - sum : sum;
  const full = range && floor((range * 240 + floor(room / 2)) / room), [red, green, blue] = rgb.map(value => range && floor(((max - value) * 40 + floor(range / 2)) / range));
  const hue = 240 + (rgb[0] === max ? blue - green : rgb[1] === max ? 80 + red - blue : 160 + green - red), light = floor(was * (1 - by)) + (tint > 0 ? 240 - floor(240 * (1 - by)) : 0);
  const high = light > 120 ? light + full - floor((light * full + 120) / 240) : floor((light * (240 + full) + 120) / 240), low = 2 * light - high;
  return hexOf([80, 0, 160].map(turn => { const at = (hue + turn) % 240, part = at < 120 ? Math.min(at, 40) : Math.max(0, 160 - at); return floor(((low + floor(((high - low) * part + 20) / 40)) * 255 + 120) / 240); }));
}

export type Colors = (color: Attributes | undefined) => string | undefined;
export const colorsOf = (theme: string[], palette = PALETTE): Colors => color => {
  const hex = color?.rgb ? color.rgb.slice(-6).toUpperCase() : color?.theme ? theme[Number(color.theme)] : color?.indexed ? palette[Number(color.indexed)] : undefined;
  return hex && /^[0-9A-F]{6}$/.test(hex) ? "#" + (Number(color!.tint) ? tinted(hex, Number(color!.tint)) : hex) : undefined;
};

// ---- xl/styles.xml

const WIDTHS: Record<string, number> = { medium: 2, mediumDashed: 2, mediumDashDot: 2, mediumDashDotDot: 2, slantDashDot: 2, thick: 3, double: 3 };
/** How much of a pattern is its own color, for one color that stands for both. */
const DENSITY: Record<string, number> = { solid: 1, darkGray: 0.75, mediumGray: 0.5, lightGray: 0.25, gray125: 0.125, gray0625: 0.0625 };
/** One color for a pattern of `above` on `below`, black and white where nobody chose any. */
export const mixed = (above = "#000000", below = "#FFFFFF", share: number) => "#" + hexOf(bytes(above.slice(1)).map((value, i) => value * share + bytes(below.slice(1))[i] * (1 - share)));
/** Color and strokes of the letters, those that are said to be off too. */
function lettersOf(font: string, color: Colors): CellStyle {
  const style: CellStyle = {}, ink = color(element(font, "color"));
  if (ink) style.color = ink;
  for (const [tag, key] of [["b", "bold"], ["i", "italic"], ["u", "underline"], ["strike", "strike"]] as const) { const found = element(font, tag); if (found) style[key] = !/^(0|false|none)$/.test(found.val ?? ""); }
  return style;
}
/** One color for a whole fill. In what changes a cell (`over`) a plain one has its color where others have that of the ground, and null says that it changes nothing. */
function groundOf(fill: string, color: Colors, over = false): string | null | undefined {
  const { patternType: pattern = over ? "solid" : "none", inner = "" } = element(fill, "patternFill") ?? { patternType: "none" }, above = color(element(inner, "fgColor")), below = color(element(inner, "bgColor"));
  if (pattern === "none") return color(element(element(fill, "gradientFill")?.inner ?? "", "color"));
  if (pattern === "solid") return over ? below ?? null : above ?? below ?? "#000000";
  return mixed(above, below, DENSITY[pattern] ?? (pattern.startsWith("dark") ? 0.5 : 0.25));
}
const SIDES = { bt: "top", bb: "bottom", bl: "left|start", br: "right|end" }, INSIDE = { horizontal: "horizontal", vertical: "vertical" };
type Line = [width: number, color: string];
const linesOf = <K extends string>(border: string, color: Colors, sides: Record<K, string>) => Object.fromEntries((Object.entries(sides) as [K, string][]).flatMap(([key, side]) => {
  const line = element(border, side);
  return line?.style && line.style !== "none" ? [[key, [WIDTHS[line.style] ?? 1, color(element(line.inner, "color")) ?? "#000000"]]] : [];
})) as Partial<Record<K, Line>>;
/** What a `<dxf>` changes. */
export function dressOf(xml: string, color: Colors): Dress {
  const inner = (name: string) => element(xml, name)?.inner ?? "", fill = element(xml, "fill"), bg = fill && groundOf(fill.inner, color, true);
  return { style: { ...lettersOf(inner("font"), color), ...linesOf(inner("border"), color, SIDES), ...(fill && bg !== null && { bg }) }, code: element(xml, "numFmt")?.formatCode, inside: linesOf(inner("border"), color, INSIDE) };
}
const HORIZONTAL: Record<string, CellStyle["h"]> = { left: "left", justify: "left", fill: "left", center: "center", centerContinuous: "center", distributed: "center", right: "right" };
const VERTICAL: Record<string, CellStyle["v"]> = { top: "top", center: "middle", justify: "middle", distributed: "middle" };

export interface Looks {
  look(index: number): Look;
  /** The size of the workbook's own font, how wide its digits are, which column widths count in, and how high Excel makes a line of it at least. */
  base: number; digit: number; line: number;
  /** Whether a cell can need more than one line of that. */
  tall(): boolean;
  color: Colors;
  /** What the conditional formats and table styles of the workbook change, by their number. */
  dresses: Dress[];
}
export function readLooks(xml: string, theme: string[], late: boolean): Looks {
  const part = (name: string, item: string) => [...elements(element(xml, name)?.inner ?? "", item)], palette = PALETTE.slice();
  part("indexedColors", "rgbColor").forEach(({ rgb }, i) => { if (rgb && i < 64) palette[i] = rgb.slice(-6).toUpperCase(); });
  const color = colorsOf(theme, palette), fonts = part("fonts", "font"), fills = part("fills", "fill"), borders = part("borders", "border"), formats = part("cellXfs", "xf");
  const codes = new Map(part("numFmts", "numFmt").map(({ numFmtId, formatCode }) => [Number(numFmtId), formatCode]));
  const known: Look[] = [], plain = fonts[0]?.inner ?? "", base = Number(element(plain, "sz")?.val ?? 11);
  const faceOf = (font: string) => element(font, "scheme") ? THEME_FONT : element(font, "name")?.val, name = faceOf(plain);
  return {
    color, dresses: part("dxfs", "dxf").map(({ inner }) => dressOf(inner, color)), base, digit: Math.round(base * (/calibri|narrow|times/i.test(name ?? "") ? 0.676 : 0.727)), line: isMalgun(name) ? base * 1.5 : 0,
    tall() { return formats.some((_, i) => { const { size = 11, wrap } = this.look(i).style; return wrap || size > base; }); },
    look(index) {
      if (known[index]) return known[index];
      const has = formats[index] ?? {}, inner = (of: { inner: string }[], id: string | undefined) => of[Number(id ?? 0)]?.inner ?? "", id = Number(has.numFmtId ?? 0);
      const code = codes.get(id) ?? builtIn(id), style: CellStyle = {};

      const font = inner(fonts, has.fontId), size = Number(element(font, "sz")?.val ?? 11), face = faceOf(font), letters = lettersOf(font, color);
      if (size !== 11) style.size = size;
      if (face) style.font = face;
      const black = letters.color === "#000000";
      if (black) delete letters.color;
      Object.assign(style, letters, { bg: groundOf(inner(fills, has.fillId), color) }, linesOf(inner(borders, has.borderId), color, SIDES));

      const align = attributes(/<(?:\w+:)?alignment\b[^>]*>/.exec(has.inner ?? "")?.[0] ?? "");
      style.h = HORIZONTAL[align.horizontal ?? ""];
      style.v = VERTICAL[align.vertical ?? ""];
      if (align.horizontal === "centerContinuous") style.across = true;
      if (align.wrapText === "1" || align.wrapText === "true") style.wrap = true;
      if (Number(align.indent)) style.indent = Number(align.indent);
      return known[index] = { format: formatOf(code, late), text: code === "@", style, black: black && !!element(font, "color")?.rgb };
    },
  };
}
