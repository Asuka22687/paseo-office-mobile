import { type RefObject, useMemo, useRef, useState } from "react";
import type { SheetInfo } from "../shared";
import type { SheetGridHandle } from "./grid";
import type { GridSelection } from "./layers";
import { expandRange, mergeAt, type MergeIndex, nearestShown, type Range, rangeOf } from "./model";

export interface Point { r: number; c: number }
export interface Selection { active: Point; anchor: Point; focus: Point }

export function selectionAt(active: Point, focus = active): Selection {
  return { active, anchor: active, focus };
}
/** The cell itself, or the nearest one that is not hidden: what is typed into a hidden one nobody would see. */
export const shownFrom = ({ rowHeights, colWidths }: SheetInfo, { r, c }: Point = { r: 0, c: 0 }): Point => ({ r: nearestShown(rowHeights, r, 1), c: nearestShown(colWidths, c, 1) });
export const fits = ({ rows, cols }: SheetInfo, { active, anchor, focus }: Selection) => [active, anchor, focus].every(({ r, c }) => r < rows && c < cols);

/** What is picked of the sheet that shows, and the ways to something else. */
export function useSelection(sheet: SheetInfo, merges: MergeIndex, first: () => Selection, grid: RefObject<SheetGridHandle | null>) {
  const [chosen, setSelection] = useState(first);
  /** A heading or a handle can pick a cell that a merge hides. What is typed goes into the one that shows, as the others hold nothing. */
  const selection = useMemo(() => {
    const merge = mergeAt(merges, chosen.active.r, chosen.active.c);
    return merge ? { ...chosen, active: { r: merge[0], c: merge[1] } } : chosen;
  }, [chosen, merges]);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const range: Range = useMemo(() => expandRange(rangeOf(selection.anchor, selection.focus), merges), [selection, merges]);
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const gridSelection: GridSelection = useMemo(() => ({ active: selection.active, range }), [selection.active, range]);
  const several = selection.anchor.r !== selection.focus.r || selection.anchor.c !== selection.focus.c;

  const anchorOf = (r: number, c: number): Point => {
    const merge = mergeAt(merges, r, c);
    return merge ? { r: merge[0], c: merge[1] } : { r, c };
  };
  const selectCell = (r: number, c: number, extend = false) => {
    const point = { r: Math.max(0, Math.min(r, sheet.rows - 1)), c: Math.max(0, Math.min(c, sheet.cols - 1)) };
    if (extend) setSelection((current) => ({ ...current, focus: point }));
    else setSelection(selectionAt(anchorOf(point.r, point.c)));
    grid.current?.scrollToCell(point.r, point.c);
  };
  /** Picks from a corner, that may be hidden, to another one. */
  const selectFrom = (anchor: Point, focus: Point) => setSelection({ active: shownFrom(sheet, anchor), anchor, focus });
  const selectAll = () => selectFrom({ r: 0, c: 0 }, { r: sheet.rows - 1, c: sheet.cols - 1 });
  /** Arrow-key movement that steps over merged areas and what is hidden, as Excel does. */
  const move = (dr: number, dc: number, extend: boolean) => {
    const { r, c } = extend ? selectionRef.current.focus : selectionRef.current.active, [r1, c1, r2, c2] = mergeAt(merges, r, c) ?? [r, c, r, c];
    selectCell(dr ? nearestShown(sheet.rowHeights, (dr > 0 ? r2 : r1) + dr, dr) : r, dc ? nearestShown(sheet.colWidths, (dc > 0 ? c2 : c1) + dc, dc) : c, extend);
  };
  return { chosen, selection, selectionRef, range, rangeRef, gridSelection, several, setSelection, anchorOf, selectCell, selectFrom, selectAll, move };
}
export type Picked = ReturnType<typeof useSelection>;
