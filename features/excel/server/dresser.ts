import { setImmediate as next } from "node:timers/promises";
import type { Area } from "../shared";
import { cellAt, type Cells, ERROR, NOTHING, NUMBER, type Over, type Sheet, STRETCH, TEXT } from "./cells";
import { Conditions } from "./conditions";
import { type Block, Fault, type Value, type World } from "./formula";
import type { Worn } from "./looks";
import { tablesAt } from "./tables";

// What lies under and over the looks of a sheet's cells: the styles of its tables, and what its conditional formats come to.

/** The cells of a sheet as far as formulas ask about them. */
export type Grid = Pick<Sheet, "cells" | "text" | "end">;
/** Values that are not in the file yet, by `keyOf` of their cell. Undefined for one that only Excel knows, once it has worked it out. */
export type Edits = Map<number, Value | undefined>;
export const keyOf = (row: number, col: number) => row * 16_384 + col;
export function valueOf({ text }: Pick<Grid, "text">, { kind, value }: Cells, i: number): Value {
  switch (kind[i]) {
    case NUMBER: return value[i];
    case TEXT: return text(value[i]);
    case ERROR: return new Fault(text(value[i]));
    default: return kind[i] === NOTHING ? null : value[i] === 1;
  }
}

let worked = 0;
/** Lets other requests in while a whole sheet is looked through. */
export async function breathe() {
  if (performance.now() - worked < 15) return;
  await next();
  worked = performance.now();
}

function blocksOf(grid: Grid, edits?: Edits) {
  const known = new Map<string, Block>();
  const at = (row: number, col: number): Value => {
    const key = keyOf(row, col), edited = edits?.get(key);
    if (edited === undefined && edits?.has(key)) throw new Error("not worked out yet");
    if (edited !== undefined || row >= grid.end) return edited ?? null;
    const cells = grid.cells(row), i = cellAt(cells, row, col);
    return i < 0 ? null : valueOf(grid, cells, i);
  };
  const make = ([top, left, bottom, right]: Area): Block => ({
    rows: bottom - top + 1, cols: right - left + 1, top, left, at: (row, col) => at(top + row, left + col),
    each(visit) {
      for (let row = top; row <= Math.min(bottom, grid.end - 1); row++) {
        const cells = grid.cells(row), { start, col, kind } = cells;
        for (let i = start[row % STRETCH]; i < start[row % STRETCH + 1] && col[i] <= right; i++)
          if (col[i] >= left && kind[i] !== NOTHING && !edits?.has(keyOf(row, col[i]))) visit(valueOf(grid, cells, i), row - top, col[i] - left);
      }
      edits?.forEach((value, key) => { const row = Math.floor(key / 16_384), col = key % 16_384; if (value != null && row >= top && row <= bottom && col >= left && col <= right) visit(value, row - top, col - left); });
    },
  });
  // The same block for the same cells: what was found out about it is kept with it.
  return (area: Area) => {
    if (area[0] === area[2] && area[1] === area[3]) return make(area);
    const key = area.join();
    let block = known.get(key);
    if (!block) { if (known.size > 500) known.clear(); known.set(key, block = make(area)); }
    return block;
  };
}

/** What a cell wears under its own look and over it, the most important last. */
export interface Outfit { key: string; under: Worn[]; over: Worn[] }
export interface Dresser {
  /** Reads what is asked for by these rows. It can take a while, and until then something may be missing. */
  ready(start: number, end: number): Promise<void>;
  /** How many of the conditional formats were given up, as they took too long. */
  lost(): number;
  /** For the cells of a row that has any. */
  of(row: number): { worn(col: number, value: Value): Outfit | undefined } | undefined;
}
const known = new WeakMap<Sheet, { day: number; dresser: Promise<Dresser | undefined> }>();
/** Undefined for a sheet with nothing of the kind, as most are. */
export function dresserOf(sheet: Sheet, edits?: Edits): Promise<Dresser | undefined> {
  if (edits?.size) return make(sheet, edits);
  // Some conditions ask for the day.
  const day = new Date().getDate(), found = known.get(sheet);
  if (found?.day === day) return found.dresser;
  const dresser = make(sheet);
  known.set(sheet, { day, dresser });
  dresser.catch(() => known.delete(sheet));
  return dresser;
}
/** What `formulas` on a sheet can ask about, with the other sheets they name. */
export async function worldOf(sheet: Sheet, over: Pick<Over, "late" | "name" | "other">, formulas: string[], edits?: Edits): Promise<World & { read(area: Area, sheet?: string): Promise<void> }> {
  const { late, name, other } = over, { name: own } = sheet.info, asked = new Set<string>();
  const add = (sheet: Grid, edits?: Edits) => ({ sheet, blocks: blocksOf(sheet, edits) }), grids = new Map([[own.toLowerCase(), add(sheet, edits)]]);
  for (const formula of formulas) for (const text of [formula, ...[...formula.matchAll(/[\p{L}_\\][\p{L}\w.\\]*/gu)].map(([word]) => name(word) ?? "")])
    for (const [, quoted, plain] of text.matchAll(/(?:'((?:[^']|'')+)'|([\p{L}\w.]+))!/gu)) asked.add((quoted?.replaceAll("''", "'") ?? plain).toLowerCase());
  for (const sheet of asked) if (!grids.has(sheet)) { const found = await other(sheet); if (found) grids.set(sheet, add(found)); }
  return {
    late, name,
    cells(area, sheet = own) {
      const grid = grids.get(sheet.toLowerCase());
      if (!grid) throw new Error("another workbook");
      return grid.blocks(area);
    },
    async read([top, , bottom], name = own) {
      const { sheet } = grids.get(name.toLowerCase()) ?? {};
      if (sheet) for (let row = top - top % STRETCH; row <= Math.min(bottom, sheet.end - 1); row += STRETCH) { sheet.cells(row); await breathe(); }
    },
  };
}
async function make(sheet: Sheet, edits?: Edits): Promise<Dresser | undefined> {
  const over = await sheet.over?.();
  if (!over) return undefined;
  const { rules, tables: made } = over, { rowHeights } = sheet.info, world = await worldOf(sheet, over, rules.flatMap(({ formulas, points = [] }) => [...formulas, ...points.map(({ value = "" }) => value)]), edits), conditions = new Conditions(rules, world), tables = tablesAt(made, row => rowHeights[row] === 0);
  return {
    ready: (start, end) => conditions.ready(start, end, world.read), lost: () => conditions.lost,
    of(row) {
      const under = tables(row), over = conditions.of(row);
      if (!under.length && !over) return undefined;
      return {
        worn(col, value) {
          const key = keyOf(row, col), edited = edits?.has(key), now = edited ? edits!.get(key) : value;
          const below = under.filter(({ cols: [left, right] }) => col >= left && col <= right).map(({ worn }) => worn(col)), above = now === undefined ? [] : over?.(col, now) ?? [];
          return below.length || above.length ? { key: [...below, ...above].map(({ key }) => key).join(), under: below, over: above.reverse() } : undefined;
        },
      };
    },
  };
}
