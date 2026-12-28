import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useRef } from "react";
import type { Area, Change, RowFilter } from "../shared";
import type { EditState, Edits, Leap } from "./edits";
import type { Filters } from "./filters";
import type { SheetData } from "./model";
import type { Rows } from "./rows";
import { type Typed, useSaving, type Worked } from "./saving";
import { fits, type Picked, type Selection, selectionAt, shownFrom } from "./selection";
import { type Book, dataFrom, placed, type Sheets, type Shown } from "./sheets";
import { t } from "../../../core/shared/words";

/** All that goes with a version of the workbook, so that one step back brings all of it back. */
interface Version { shown: Shown; edits: EditState; filters: Record<number, RowFilter>; zoom: Record<number, number>; selection: Selection }
/** What comes of something that the PC's Excel does. */
export interface Then {
  /** Typed into the sheet that shows, before anything else is done. */
  typed?: Typed[];
  /** The sheet to show, by its place among those there are then, and its old and its new name where it gets another. */
  sheet?: number; renamed?: [string, string];
  /** The filter by then, where rows or columns have moved. */
  filter?: RowFilter;
  /** What is picked by then, if not what is now. */
  pick?: Area | ((did: Area) => Selection);
  /** What to say of it, with how many rows or cells it was where Excel tells. */
  said?(gone?: number): string;
  /** What to say where nothing came of it. Then all stays as it is. */
  vain?: string;
}
export const picks = ([r1, c1, r2, c2]: Area, active = { r: r1, c: c1 }): Selection => ({ active, anchor: { r: r1, c: c1 }, focus: { r: r2, c: c2 } });

/**
 * The versions of the workbook: the one in the file, and those that the PC's Excel makes of it with something done to it that only Excel can do. Such a
 * one takes the place of the one before, with all that is asked of the PC, and nothing of it is in the file before it is saved.
 * `leaving` hears of the way to another one: what was done for it, or null for a step back or forth. `went` hears once that shows, and `saved` once one is in the file.
 */
export function useVersions(sheets: Sheets, edits: Edits, filters: Filters, rows: Rows, { selectionRef, setSelection }: Picked, savingRef: RefObject<boolean>,
  { zoom, setZoom, reopen, commit, startOver, failed, say, leaving, saved, went }: {
    zoom: Record<number, number>; setZoom(zoom: Record<number, number>): void; reopen(): Promise<Book>; commit(): void; startOver(): void; failed(error: unknown): void; say(text: string): void;
    leaving(changes: Change[] | null): void; saved(): void; went(sheet: number, selection: Selection): void;
  }) {
  const client = useQueryClient(), { book, sheetIndex, bySheet } = sheets;
  const here = (): Version => ({ shown: { book, sheetIndex, bySheet }, edits: edits.state(), filters: filters.filters, zoom, selection: selectionRef.current });
  // What takes a step back was made long ago, and leaves what shows by then.
  const latest = useRef(here);
  latest.current = here;
  const enter = (next: Version, changes: Change[] | null = null): Leap => {
    const before = latest.current();
    // The next step may come before this one is drawn.
    latest.current = () => ({ ...next, edits: edits.state() });
    leaving(changes);
    sheets.enter(next.shown);
    edits.enter(next.edits);
    filters.setFilters(next.filters);
    setZoom(next.zoom);
    setSelection(next.selection);
    went(next.shown.sheetIndex, next.selection);
    return { size: [...before.shown.bySheet.values()].reduce((sum, { cells }) => sum + cells.size, 0), leap: () => enter(before) };
  };
  /** Reads what shows of another version. `stays` says that it is the same sheet, whose rows are on the screen. */
  const read = async (next: Book, filter: RowFilter | undefined, stays: boolean): Promise<SheetData> => {
    const data = dataFrom(next.first);
    await Promise.all([stays && rows.readShown(next, data), filter?.columns.length && client.prefetchQuery(filters.filterOf(next, next.sheet, filter))]);
    return data;
  };
  /** Puts the saved version in the place of this one, once what shows of it is here. */
  const showSaved = async () => {
    const next = await reopen(), data = await read(next, filters.filter, true);
    if (latest.current().shown.sheetIndex !== next.sheet) throw new Error("another sheet shows");
    sheets.enter({ book: next, sheetIndex: next.sheet, bySheet: new Map([[next.sheet, data]]) });
    edits.forgetSteps();
    saved();
    if (!fits(data.info, selectionRef.current)) setSelection(selectionAt(shownFrom(data.info)));
    return next.mtime;
  };
  const saving = useSaving(sheets, edits, savingRef, commit, showSaved, startOver, failed);

  /** Has the PC's Excel do something to the workbook, as one step that can be taken back. With nothing to do it only works the formulas out. */
  const work = (changes: Change[], { typed, sheet, renamed, filter, pick, said, vain }: Then = {}) => saving.work(changes, async (next: Worked, held, wanted) => {
    const { did } = next;
    if (vain && !did?.gone) return say(vain);
    const names = book.sheets, kept = placed(filters.filters, names, next.sheets, renamed), stays = names.indexOf(next.sheets[next.sheet]) === sheetIndex || !!renamed && names[sheetIndex] === renamed[0];
    if (filter) kept[next.sheet] = filter;
    const data = await read(next, kept[next.sheet], stays).catch(() => { throw new Error(t("Couldn't read Excel output. Try again.")); });
    if (!wanted()) return;
    const by = typeof pick === "function" ? did && pick(did.area) : pick ? picks(pick) : stays ? selectionRef.current : undefined, selection = by && fits(data.info, by) ? by : selectionAt(shownFrom(data.info));
    edits.leapt(enter({ shown: { book: next, sheetIndex: next.sheet, bySheet: new Map([[next.sheet, data]]) }, edits: { held, changes: [], saved: 0 }, filters: kept, zoom: placed(zoom, names, next.sheets, renamed), selection }, changes));
    if (said) say(said(did?.gone));
  }, sheet, typed);
  return { ...saving, work };
}
export type Work = ReturnType<typeof useVersions>["work"];
