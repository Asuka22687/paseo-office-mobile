import { useToast } from "../../../host/ui";
import { type Area, LAST_COL, LAST_ROW, type Look } from "../shared";
import { MAX_RANGE_CELLS, rangeCells } from "./clipboard";
import type { Edits } from "./edits";
import type { Filters } from "./filters";
import { decimals, numberOf } from "./looks";
import { keyOf, mergeAt, type MergeIndex } from "./model";
import type { Rows } from "./rows";
import type { Picked } from "./selection";
import type { Sheets } from "./sheets";
import { t } from "../../../core/shared/words";

/** More pieces than this, which a filter leaves, take Excel minutes. */
const MOST_PIECES = 3000;
type Line = Look["top"];
const THIN: Line = [1, "#000000"], THICK: Line = [2, "#000000"], around = (line: Line): Look => ({ top: line, bottom: line, left: line, right: line });
/** The lines that cells are given at one press. */
export const LINES = {
  all: { ...around(THIN), across: THIN, down: THIN }, outside: around(THIN), thick: around(THICK), inside: { across: THIN, down: THIN }, none: { ...around(null), across: null, down: null },
  top: { top: THIN }, bottom: { bottom: THIN }, left: { left: THIN }, right: { right: THIN },
} satisfies Record<string, Look>;

/** How what is picked looks, and what can be changed about it. `held` says that nothing may be changed now, and `commit` takes over what is being typed. */
export function useFormats({ book, sheetIndex, dataOf, mountedRef }: Sheets, { fileSheet, sheet, sparing, wait }: Filters, merges: MergeIndex, { inputAt, rawAt, change }: Edits, { ensureRows }: Rows, { selection: { active }, rangeRef }: Picked, held: () => boolean, commit: () => void) {
  const toast = useToast(), data = dataOf(sheetIndex), { style } = data.look(active.r, active.c), name = book.sheets[sheetIndex];
  /** What is picked, as Excel has to be told of it: whole columns go down to its last row, and rows that a filter hides stay as they are. */
  const pieces = (): Area[] => {
    const { r1, c1, r2, c2 } = rangeRef.current, right = c1 === 0 && c2 >= sheet.cols - 1 ? LAST_COL : c2, bottom = r1 === 0 && r2 >= sheet.rows - 1 ? LAST_ROW : r2;
    if (!sparing && !fileSheet.openHeights) return [[r1, c1, bottom, right]];
    const found: Area[] = [];
    let before = "";
    for (let r = r1; r <= r2; r++) {
      // What the workbook's own filter hides can be seen here once that is taken off. Excel leaves it out then too, unless it is told of it alone.
      const kind = sparing && !sheet.rowHeights[r] ? "" : fileSheet.rowHeights[r] ? "shown" : "hidden";
      if (kind && kind === before) found[found.length - 1][2] = r; else if (kind) found.push([r, c1, r, right]);
      before = kind;
    }
    if (bottom > r2) if (before === "shown") found[found.length - 1][2] = bottom; else found.push([r2 + 1, c1, bottom, right]);
    return found;
  };
  /** The same for something that is done to them right now, or none, with a word about why not. */
  const target = (): Area[] => {
    commit();
    if (wait) toast.show(wait);
    const areas = wait || held() ? [] : pieces();
    if (areas.length <= MOST_PIECES) return areas;
    toast.error(t("Selection splits across too many filtered rows. Select a smaller range."));
    return [];
  };
  const act = (what: "plain" | "split" | Look) => {
    const areas = target();
    if (areas.length) change([typeof what === "string" ? { do: what, sheet: name, areas } : { do: "look", sheet: name, areas, look: what }]);
  };

  /** Makes one cell of all that are picked, with what it holds in the middle. */
  const merge = async () => {
    commit();
    const target = rangeRef.current, { r1, c1, r2, c2 } = target;
    if (held()) return;
    if (wait) return toast.show(wait);
    if (r1 === r2 && c1 === c2) return toast.show(t("Select at least two cells to merge"));
    if (r1 === 0 && r2 >= sheet.rows - 1 || c1 === 0 && c2 >= sheet.cols - 1 || rangeCells(target) > MAX_RANGE_CELLS) return toast.error(t("Merge range is too large."));
    if (!await ensureRows(sheetIndex, r1, r2 + 1) || !mountedRef.current || held() || rangeRef.current !== target) return;
    // As in Excel: what stands first stays, and all else goes.
    const inputs: [number, number, string][] = [];
    let first = "", others = 0;
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) {
      const input = inputAt(r, c), raw = rawAt(r, c);
      if (!input) continue;
      // A text may begin with an equals sign too.
      if (first) others++; else first = input.startsWith("=") && raw !== "'" + input ? input : raw;
      if (r !== r1 || c !== c1) inputs.push([r, c, ""]);
    }
    if (first && !inputAt(r1, c1)) inputs.push([r1, c1, first]);
    const on = { sheet: name, areas: [[r1, c1, r2, c2]] as Area[] };
    change([{ do: "merge", ...on }, { do: "look", ...on, look: { h: "center" } }], inputs);
    if (others) toast.show(t("Kept only the top-left value"));
  };

  const key = keyOf(active.r, active.c), value = numberOf(data.cells.get(key), data.pending.get(key));
  return {
    style, value, target, merged: !!mergeAt(merges, active.r, active.c),
    set: act, merge, split: () => act("split"), clear: () => act("plain"), places: (by: 1 | -1) => act({ format: decimals(style.format, by, value) }),
  };
}
export type Formats = ReturnType<typeof useFormats>;
