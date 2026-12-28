import { type CellStyle, letterWidth } from "./shared";

// How high a row has to be for what is in it. The PC asks where a file does not say, and the app where letters were made larger or a text was wrapped.

/** No row is higher, in pixels. */
export const HIGHEST = 546;
/** A Korean Excel shows the fonts of a theme in this one, whatever Latin ones it names. */
export const THEME_FONT = "맑은 고딕";
export const isMalgun = (font = THEME_FONT) => /^(?:맑은 고딕|malgun)/i.test(font);
/** The size of the letters of a cell and the height of a line of them, in pixels. */
export const lettersOf = ({ size = 11, bold, font }: CellStyle) => ({ size: size * 4 / 3 * (bold ? 1.04 : 1), line: size * (isMalgun(font) ? 2 : 1.8) });
/** How much of a column's width is left for a wrapped text. */
export const roomIn = (width: number, { indent = 0 }: CellStyle) => width - 5 - indent * 9;

const KOREAN = 0x2e80, SPACE = 32, BREAK = 10;
/** In the size of the font. With these Excel had as many lines in all of 38 tries. */
const WIDE = 1.02, WIDTHS = Float64Array.from({ length: KOREAN }, (_, code) => code === SPACE ? 0.3 : letterWidth(String.fromCharCode(code)));
/** How many lines a text takes in a room that is as wide as this many of its letters are high. Korean breaks anywhere, other words only between them. */
export function linesOf(text: string, room: number): number {
  let lines = 1, used = 0, word = 0;
  if (text.length * WIDE <= room && !text.includes("\n")) return lines;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === BREAK) { lines++; used = word = 0; continue; }
    const korean = code >= KOREAN, width = korean ? WIDE : WIDTHS[code];
    word = korean || code === SPACE ? 0 : word + width;
    if (used + width <= room || code === SPACE) { used += width; continue; }
    if (used) lines++;
    if (word > room) word = width;
    used = word || width;
  }
  return lines;
}
