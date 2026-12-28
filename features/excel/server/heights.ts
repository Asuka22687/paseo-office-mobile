import { setImmediate as next } from "node:timers/promises";
import { HIGHEST, lettersOf, linesOf, roomIn } from "../lines";
import type { Area } from "../shared";
import { MAX_COLS, STRETCH, TEXT } from "./cells";
import type { Looks } from "./looks";
import type { Rows } from "./rows";

/**
 * Gives the rows that the file has no height for what is in them needs, as Excel does when it opens it. Excel itself
 * writes the heights down; most other programs leave them to it.
 */
export async function fitRows(rows: Rows, { look, base }: Looks, text: (index: number) => string, widths: number[], width: number, merges: Area[]) {
  const { loose, heights } = rows, merged = new Map(merges.map(([top, left, bottom]) => [top * MAX_COLS + left, bottom > top]));
  const sizes: { size: number; line: number; wrap: boolean }[] = [];
  for (const [n, row] of loose.entries()) {
    if (n % 1000 === 999) await next();
    const { start, col, look: looks, kind, value } = rows.cells(row);
    let height = heights[row] ?? 0;
    for (let i = start[row % STRETCH]; i < start[row % STRETCH + 1]; i++) {
      const { style } = look(looks[i]), about = sizes[looks[i]] ??= { ...lettersOf(style), wrap: !!style.wrap };
      if (!about.wrap && (style.size ?? 11) <= base) continue;
      const tall = merged.get(row * MAX_COLS + col[i]), room = roomIn(widths[col[i]] ?? width, style);
      if (tall) continue;
      height = Math.max(height, about.line * (about.wrap && tall === undefined && kind[i] === TEXT && room > 0 ? linesOf(text(value[i]), room / about.size) : 1));
    }
    heights[row] = Math.min(HIGHEST, Math.round(height));
  }
}
