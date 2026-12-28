import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SheetInfo } from "../shared";
import { type BlockSlots, type BlockSpan, blockSpanOf } from "./layers";
import { BLOCK_COLS, BLOCK_ROWS, blocksAround, type CellMap, type Layout, showsBlock } from "./model";

/** Blocks drawn per frame start here and adapt to how long drawing actually takes. */
const BUDGET_START = 4;
const BUDGET_MAX = 16;
/** Frame time, in ms, that drawing may use before the budget shrinks. */
const FRAME_SLICE = 12;

/**
 * Which blocks of cells to draw for those on screen, `span`, and in which slots.
 *
 * Blocks live in a ring of slots, like a native list recycling its rows: block (br, bc) always
 * uses slot (br mod ring rows, bc mod ring columns). When a block scrolls in, it takes over the
 * slot of the block that scrolled out on the other side, and React updates those views in place.
 * Slots are reassigned a few per frame, the blocks on screen first; until then a slot keeps
 * showing its old, now off-screen block.
 */
export function useSlots(layout: Layout, sheet: SheetInfo, cells: CellMap, span: BlockSpan, moving: boolean, motion: { dx: number; dy: number }) {
  const [, setTick] = useState(0);
  const ringRef = useRef<{ layout: Layout; sheet: SheetInfo; cells: CellMap; rows: number; cols: number; slots: BlockSlots } | null>(null);
  const budgetRef = useRef(BUDGET_START);
  const renderStarted = Date.now();
  // Blocks on screen plus one around them, and one more ahead while moving.
  const ahead = moving ? motion : { dx: 0, dy: 0 };
  const [wantRow0, wantRow1] = blocksAround(layout.rowY, BLOCK_ROWS, span.br0, span.br1, ahead.dy < 0 ? 2 : 1, ahead.dy > 0 ? 2 : 1);
  const [wantCol0, wantCol1] = blocksAround(layout.colX, BLOCK_COLS, span.bc0, span.bc1, ahead.dx < 0 ? 2 : 1, ahead.dx > 0 ? 2 : 1);
  const want: BlockSpan = { br0: wantRow0, br1: wantRow1, bc0: wantCol0, bc1: wantCol1 };
  const [mainRb0, mainRb1] = blockSpanOf(sheet.frozenRows, sheet.rows, BLOCK_ROWS);
  const [mainCb0, mainCb1] = blockSpanOf(sheet.frozenCols, sheet.cols, BLOCK_COLS);
  const ring = ringRef.current;
  const sameRing = ring?.layout === layout && ring.sheet === sheet;
  const ringRows = Math.max(sameRing ? ring.rows : 0, want.br1 - want.br0 + 4);
  const ringCols = Math.max(sameRing ? ring.cols : 0, want.bc1 - want.bc0 + 4);
  const keepSlots = sameRing && ringRows === ring.rows && ringCols === ring.cols;
  const previous: BlockSlots = keepSlots ? ring.slots : new Map();
  const fresh: [key: number, row: number, col: number, priority: number][] = [];
  const middleRow = (span.br0 + span.br1) / 2;
  const middleCol = (span.bc0 + span.bc1) / 2;
  for (let br = Math.max(want.br0, mainRb0); br <= Math.min(want.br1, mainRb1); br++) {
    // Between two rows that a filter leaves there can be thousands of blocks without any.
    if (!showsBlock(layout.rowY, BLOCK_ROWS, br)) continue;
    for (let bc = Math.max(want.bc0, mainCb0); bc <= Math.min(want.bc1, mainCb1); bc++) {
      const slot = (br % ringRows) * ringCols + (bc % ringCols);
      const old = previous.get(slot);
      if (old && old[0] === br && old[1] === bc) continue;
      const onScreen = br >= span.br0 && br <= span.br1 && bc >= span.bc0 && bc <= span.bc1 ? 0 : 1000;
      fresh.push([slot, br, bc, onScreen + Math.abs(br - middleRow) + Math.abs(bc - middleCol)]);
    }
  }
  fresh.sort((a, b) => a[3] - b[3]);
  // A saved sheet takes the place of the one that shows, so all of it at once.
  const budget = ring && ring.cells !== cells && ring.sheet.name === sheet.name ? fresh.length : moving ? budgetRef.current : budgetRef.current * 2;
  const placed = Math.min(fresh.length, budget);
  const slots = keepSlots && placed ? new Map(previous) : previous;
  for (let i = 0; i < placed; i++) {
    const [slot, br, bc] = fresh[i];
    slots.set(slot, [br, bc]);
  }
  const more = fresh.length > placed;
  useLayoutEffect(() => {
    ringRef.current = { layout, sheet, cells, rows: ringRows, cols: ringCols, slots };
    if (placed === 0) return;
    // Grow the budget while drawing is quick, shrink it when a frame runs long.
    const spent = Date.now() - renderStarted;
    if (spent < FRAME_SLICE / 2) budgetRef.current = Math.min(BUDGET_MAX, budgetRef.current + 1);
    else if (spent > FRAME_SLICE) budgetRef.current = Math.max(1, budgetRef.current - 1);
  });
  useEffect(() => {
    if (!more) return;
    const frame = requestAnimationFrame(() => setTick((value) => value + 1));
    return () => cancelAnimationFrame(frame);
  });
  return { want, slots };
}
