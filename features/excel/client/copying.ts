import { useMemo, useRef } from "react";
import { Platform } from "react-native";
import { copyText, useToast } from "../../../host/ui";
import { readClipboardText } from "../../../kit/web";
import { type Area, type Change, Holds, LOOK_STEP, MAX_COLS, MAX_ROWS } from "../shared";
import { type CellCopy, copyCells, isOwn, linesFor, MAX_RANGE_CELLS, partsOf, planPaste, rangeCells, written } from "./clipboard";
import type { Edits } from "./edits";
import type { Filters } from "./filters";
import { meet } from "./looks";
import { isCovered, keyOf, type MergeIndex, type Range, shownInput } from "./model";
import type { Rows } from "./rows";
import type { Picked } from "./selection";
import type { Sheets } from "./sheets";
import { picks, type Work } from "./versions";
import { t } from "../../../core/shared/words";

type Part = [from: Area, to: Area];
/** So many go to Excel at once. */
const MOST_PIECES = 500;

/** Copies, cuts, pastes and clears what is picked. `held` says that something is being typed or saved, and `ask` lets the user paste into a box where the clipboard cannot be read. */
export function useCopying({ book, bySheet, sheetIndex, dataOf, mountedRef }: Sheets, { sheet, filter, wait, sparing }: Filters, merges: MergeIndex, { version, inputAt, textAt, rawAt, setCells }: Edits,
  { ensureRows, shows }: Rows, { selection, rangeRef, setSelection }: Picked, held: () => boolean, ask: () => void, work: (...what: Parameters<Work>) => unknown) {
  const toast = useToast(), data = dataOf(sheetIndex), { chunks } = data, name = book.sheets[sheetIndex];
  const clipboardRef = useRef<CellCopy | null>(null);
  // A delayed clipboard or row request must not edit a newer selection or filter.
  const editContext = useMemo(() => ({}), [sheet, selection, filter, version, wait]);
  const latestEdit = useRef(editContext);
  latestEdit.current = editContext;
  function canApply() {
    if (!mountedRef.current) return false;
    if (held() || editContext !== latestEdit.current) {
      toast.show(t("Selection or content changed. Try again."));
      return false;
    }
    if (wait) {
      toast.show(wait);
      return false;
    }
    return true;
  }

  const buildCopy = (target: Range, cut: boolean): string | null => {
    if (!canApply()) return null;
    if (rangeCells(target, sheet.rowHeights) > MAX_RANGE_CELLS) {
      toast.error(t("Copy range is too large."));
      return null;
    }
    // Web clipboard events are synchronous. Never cut unloaded rows as if they were blank.
    if (!chunks.has(target.r1, target.r2 + 1, shows)) {
      void ensureRows(sheetIndex, target.r1, target.r2 + 1, shows);
      toast.show(t("Loading selected cells. Try copying shortly."));
      return null;
    }
    const copy = copyCells(sheet, target, textAt, rawAt, cut ? inputAt : undefined);
    if (!copy) return null;
    clipboardRef.current = copy;
    return copy.tsv;
  };

  const finishCut = (copy = clipboardRef.current) => {
    if (!copy || !mountedRef.current) return false;
    const { cut } = copy;
    copy.cut = [];
    if (!canApply()) return false;
    if (clipboardRef.current !== copy || cut.some(([r, c, input]) => inputAt(r, c) !== input)) {
      toast.error(t("Content changed during copy. Original cells weren't cleared."));
      return false;
    }
    setCells(cut.map(([r, c]) => [r, c, ""]));
    return true;
  };

  const clearRange = async (target: Range) => {
    if (rangeCells(target, sparing ? sheet.rowHeights : undefined) > MAX_RANGE_CELLS) {
      toast.error(t("Clear range is too large."));
      return;
    }
    if (!await ensureRows(sheetIndex, target.r1, target.r2 + 1, sparing ? shows : undefined)) return;
    if (!canApply()) return;
    const changes: [number, number, string][] = [];
    for (let r = target.r1; r <= target.r2; r++) {
      if (sparing && sheet.rowHeights[r] === 0) continue;
      for (let c = target.c1; c <= target.c2; c++) if (inputAt(r, c) !== "") changes.push([r, c, ""]);
    }
    setCells(changes);
  };

  /** Where the lines of a copy stand now. */
  const linesOf = ({ rows, columns }: CellCopy, [top, left]: Area) => [rows.map(r => r + top), columns.map(c => c + left)];
  /** The cells that were copied, if they still show that. A sheet that is not here was not typed into either. */
  const standing = async (own: CellCopy) => {
    const { source } = own, index = source ? book.sheets.indexOf(source.sheet) : -1, from = bySheet.get(index);
    if (!source || !from) return source;
    if (!await ensureRows(index, source.area[0], source.area[2] + 1)) return undefined;
    const { cells, pending } = from, read = (field: "text" | "raw") => (r: number, c: number) => { const edit = pending.get(keyOf(r, c)); return edit === undefined ? cells.get(keyOf(r, c))?.[field] ?? "" : field === "text" ? shownInput(edit) : edit; };
    const [rows, columns] = linesOf(own, source.area);
    return written(rows, columns, read("text"), read("raw")).tsv === own.tsv ? source : undefined;
  };
  /** What was copied goes where the PC's Excel has moved it while it did this, and is not known any more where that is not sure. */
  const follow = (changes: Change[] | null) => {
    const own = clipboardRef.current;
    for (const change of changes ?? []) if (change.do === "name" && own?.moved?.names.includes(change.sheet)) own.moved.names.push(change.name);
    if (!own?.source) return;
    let source = changes ? own.source : undefined;
    for (const change of changes ?? []) {
      if (!source || change.sheet !== source.sheet) continue;
      const { area }: { area: Area } = source;
      if (change.do === "name") source = { sheet: change.name, area };
      else if (change.do === "insert" || change.do === "remove") {
        const side = change.rows ? 0 : 1, by = change.do === "insert" ? 1 : -1;
        for (const lines of change.areas.slice().reverse()) {
          const at = lines[side], count = lines[side + 2] - at + 1;
          if (area[side + 2] < at) continue;
          if (area[side] < (by > 0 ? at : at + count)) { source = undefined; break; }
          area[side] += by * count;
          area[side + 2] += by * count;
        }
      } else if (/^(?:drop|sort|unique|replace)$/.test(change.do) || /^(?:copy|dress|series)$/.test(change.do) && "areas" in change && change.areas.some(one => meet(one, area))) source = undefined;
    }
    own.source = source && { ...source };
  };
  /** Whether cells only differ in their values from those that are to be put there, and these can be typed. For all else, as formulas and looks, it takes Excel. */
  const plain = (from: Area, to: Area) => {
    const { cells, info, worn } = data, high = from[2] - from[0] + 1, wide = from[3] - from[1] + 1, look = (r: number, c: number) => Math.floor((cells.get(keyOf(r, c))?.s ?? 0) / LOOK_STEP);
    const fine = (r: number, c: number) => (cells.get(keyOf(r, c))?.s ?? 0) % LOOK_STEP === Holds.FINE && !data.pending.has(keyOf(r, c));
    if (worn.changes.length || info.merges.some(merge => meet(merge, from) || meet(merge, to))) return false;
    for (let r = from[0]; r <= from[2]; r++) for (let c = from[1]; c <= from[3]; c++) if (inputAt(r, c).startsWith("=") || fine(r, c)) return false;
    for (let r = to[0]; r <= to[2]; r++) for (let c = to[1]; c <= to[3]; c++) if (fine(r, c) || look(r, c) !== look(from[0] + (r - to[0]) % high, from[1] + (c - to[1]) % wide)) return false;
    return true;
  };
  /** Has Excel put cells `on` a sheet into others of this one, or only give those their looks. */
  const byExcel = (parts: Part[], on = name, what: "copy" | "dress" = "copy", pick?: Area) => {
    if (parts.length > MOST_PIECES) return toast.error(t("Selection splits across too many hidden rows. Select a smaller range."));
    // One after the other, the first would change what the next takes along.
    if (parts.length > 1 && on === name && parts.some(([, to]) => parts.some(([from]) => meet(from, to)))) return toast.show(t("Overlaps copied cells. Paste somewhere else."));
    work(parts.map(([from, to]) => ({ do: what, sheet: name, areas: [to], from, ...(on !== name && { on }) })), { pick });
  };
  /** Puts cells of this sheet into others with all that is in them, over and over where there is more room. Those are picked then, if they are to be. */
  const carry = async (parts: Part[], pick?: Area) => {
    for (const [first, , last] of parts.flat()) if (!await ensureRows(sheetIndex, first, last + 1)) return;
    if (!parts.length || !canApply()) return;
    if (!parts.every(([from, to]) => plain(from, to))) return byExcel(parts, name, "copy", pick);
    const cells: [number, number, string][] = [];
    for (const [from, to] of parts) for (let r = to[0]; r <= to[2]; r++) for (let c = to[1]; c <= to[3]; c++) cells.push([r, c, inputAt(from[0] + (r - to[0]) % (from[2] - from[0] + 1), from[1] + (c - to[1]) % (from[3] - from[1] + 1))]);
    put(cells, pick);
  };
  /** Types what is pasted, and picks where it went. The sheet may have to grow for it. */
  const put = (cells: [number, number, string][], pick?: Area) => {
    if (pick) data.reach({ r1: pick[0], c1: pick[1], r2: pick[2], c2: pick[3] });
    setCells(cells);
    if (pick) setSelection(picks(pick));
  };
  /** Which of the copied cells go where: to those that show, as only what showed was copied. */
  const roomFor = (own: CellCopy, from: Area): { parts: Part[]; area: Area } | null => {
    const { r1, c1, r2, c2 } = rangeRef.current, { length: high } = own.rows, { length: wide } = own.columns;
    const rows = linesFor(r1, r2, high, high, sheet.rowHeights, MAX_ROWS), columns = linesFor(c1, c2, wide, wide, sheet.colWidths, MAX_COLS), [fromRows, fromColumns] = linesOf(own, from);
    if (rows.length < high || columns.length < wide || rows.length * columns.length > MAX_RANGE_CELLS) { toast.error(t("Paste range is too large.")); return null; }
    return { parts: partsOf(fromRows, fromColumns, rows, columns), area: [rows[0], columns[0], rows[rows.length - 1], columns[columns.length - 1]] };
  };
  /** Gives cells the looks of those that were copied, and nothing else of them. */
  const pasteLooks = async () => {
    const own = clipboardRef.current, source = own && await standing(own);
    if (!source) return toast.show(t("Copy a cell first to paste its format"));
    if (sparing) return toast.show(t("Clear the filter first"));
    const room = canApply() && roomFor(own, source.area);
    if (room) byExcel(room.parts, source.sheet, "dress");
  };

  /** With `values` neither formulas nor looks go along. */
  const pasteText = async (text: string, values = false) => {
    if (!canApply()) return;
    const own = clipboardRef.current, source = !values && own && isOwn(own, text) ? await standing(own) : undefined;
    if (!canApply()) return;
    if (own && source) {
      const { sheet: on, area: from } = source, room = roomFor(own, from), covers = (area: Area) => data.info.merges.some(merge => meet(merge, area));
      if (!room) return;
      if (on !== name) return byExcel(room.parts, on, "copy", room.area);
      // Into one cell that is several, only the value goes, as it would be one no more.
      if (covers(from) || !covers(room.area)) return carry(room.parts, room.area);
    }
    const plan = planPaste(sheet, rangeRef.current, text, own && values ? { ...own, moved: undefined } : own, sparing);
    if (!plan) return;
    if ("error" in plan) {
      toast.error(plan.error);
      return;
    }
    const { changes, area, fill } = plan;
    // As in Excel. What a merged cell hides would be dropped without a word, but for one value that fills all.
    if (!fill && changes.some(([r, c, value]) => value && isCovered(merges, r, c))) {
      toast.error(t("Can't paste as-is over merged cells."));
      return;
    }
    // Even an empty pasted cell can clear an existing value. Read its original
    // first, skipping large gaps between filtered rows.
    for (let i = 0; i < changes.length;) {
      const start = changes[i][0];
      let end = start;
      while (i < changes.length && changes[i][0] <= end + 1) end = changes[i++][0];
      if (!chunks.has(start, end + 1)) {
        if (!await ensureRows(sheetIndex, start, end + 1) || !canApply()) return;
      }
    }
    put(changes, [area.r1, area.c1, area.r2, area.c2]);
  };

  const copyAction = async (cut: boolean) => {
    const target = rangeRef.current;
    if (rangeCells(target, sheet.rowHeights) <= MAX_RANGE_CELLS && !await ensureRows(sheetIndex, target.r1, target.r2 + 1, shows)) return;
    const tsv = buildCopy(target, cut);
    const copy = clipboardRef.current;
    if (tsv === null) return;
    try {
      await copyText(tsv);
    } catch {
      if (copy) copy.cut = [];
      toast.show(t("Copied inside the app only. Original cells remain unchanged."));
      return;
    }
    if (cut && !finishCut(copy)) return;
    toast.show(cut ? t("Cut") : t("Copied"), { variant: "success" });
  };

  const pasteAction = async (values?: boolean) => {
    const text = Platform.OS === "web" ? await readClipboardText() : null;
    if (text !== null) void pasteText(text, values);
    else if (clipboardRef.current) void pasteText(clipboardRef.current.tsv, values);
    else ask();
  };
  return { buildCopy, finishCut, clearRange, pasteText, copyAction, pasteAction, pasteLooks, carry, follow };
}
export type Copying = ReturnType<typeof useCopying>;
