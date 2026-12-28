import { type RefObject, useRef, useState } from "react";
import type { RpcInput } from "../../../host/contract";
import { useToast } from "../../../host/ui";
import type { Done, excelSaveRpc, Painted } from "../shared";
import { BLOCK_ROWS, colOfKey, isCovered, keyOf, type MergeIndex, rowOfKey, shownInput } from "./model";
import type { Sheets } from "./sheets";
import { t } from "../../../core/shared/words";

type Save = RpcInput<typeof excelSaveRpc>;
/** The cells of a sheet with what was typed into them before, and the changes there were before, where one was made. */
interface Step { sheet: number; cells: [key: number, input: string | undefined, after: number | undefined][]; changes?: readonly Painted[] }
/** The way into the workbook as it was before the PC's Excel did something to it, or after. It gives the way back, and `size` is about how many cells wait there. */
export interface Leap { size: number; leap(): Leap }
/** Of so many versions, or so many cells, the oldest cannot be gone back to any more. A phone has no room for all. */
const MOST_LEAPS = 10, MOST_CELLS = 400_000;
/** What the PC's Excel has done already in the version that shows, and is not in the file. */
export type Held = Required<Done>;
const NOTHING: Held = { edits: [], changes: [] };

/** What is typed into a cell means something else after another number of changes: 30 may be 30%. */
const typedAs = (input: string, after = 0) => `${after}|${input}`;

/** One change that does what these two do, one right after the other, or null. */
function joined(first: Painted | undefined, then: Painted): Painted | null {
  if (first?.sheet !== then.sheet || JSON.stringify(first.areas) !== JSON.stringify(then.areas)) return null;
  if (first.do === "look" && then.do === "look") return { ...then, look: { ...first.look, ...then.look } };
  return first.do === "size" && then.do === "size" && first.rows === then.rows ? then : null;
}

/**
 * What was typed and done and is not saved yet. The cells typed into are kept with their sheet, by cell key, in maps that change in place, and
 * `version` with them. What else was done is a list for all of the workbook, in its order. The list itself never changes: a step back takes the one before.
 */
export function useEdits({ book, bySheet, dataOf, sheetIndex, showSheet }: Sheets, merges: MergeIndex, savingRef: RefObject<boolean>) {
  const toast = useToast(), { cells, pending } = dataOf(sheetIndex);
  const steps = useRef<(Step | Leap)[]>([]), undone = useRef<(Step | Leap)[]>([]), [version, setVersion] = useState(0), [worn, setWorn] = useState(0);
  const changes = useRef<readonly Painted[]>([]), held = useRef(NOTHING);
  /** How many of them are in the file, where a save was done but nobody heard of it. */
  const saved = useRef(0);
  /** The save whose answer never came, though the PC may have done it. Until that is known the rows here must stay those that it was made on. */
  const lost = useRef<Save | null>(null);
  /** How much is not saved. More may have been done since this was drawn. */
  const waiting = () => { let all = held.current.edits.length + held.current.changes.length + changes.current.length - saved.current; for (const { pending } of bySheet.values()) all += pending.size; return all; };
  const count = waiting();

  const readCell = (field: "input" | "text" | "raw") => (r: number, c: number): string => {
    const key = keyOf(r, c);
    const edit = pending.get(key);
    if (edit !== undefined) return field === "text" ? shownInput(edit) : edit;
    return cells.get(key)?.[field] ?? "";
  };

  function invalidate(index: number, changed: Step["cells"]) {
    if (!changed.length) return;
    const data = dataOf(index);
    // Adjacent edits usually share a block. Skip duplicates without allocating a row list.
    let last = -1;
    for (const [key] of changed) {
      const block = Math.floor(rowOfKey(key) / BLOCK_ROWS);
      if (block !== last) data.bump(block);
      last = block;
    }
    data.changed();
    setVersion((value) => value + 1);
  }
  const wear = (index: number, next: readonly Painted[]) => {
    changes.current = next;
    dataOf(index).wear(next.filter(({ sheet }) => sheet === book.sheets[index]));
    setWorn((value) => value + 1);
  };

  /** Puts new inputs into cells of the sheet that shows, and tells which are others now. */
  const type = (inputs: [number, number, string][]) => {
    const step: Step["cells"] = [], { typedAfter, worn, filed } = dataOf(sheetIndex);
    for (const [r, c, value] of inputs) {
      // Filling a merged cell would otherwise count its value once for every cell behind it.
      if (isCovered(merges, r, c)) continue;
      const key = keyOf(r, c);
      const previous = pending.get(key);
      const original = cells.get(key)?.input ?? "";
      if ((previous ?? original) === value) continue;
      step.push([key, previous, typedAfter.get(key)]);
      if (value === original && !filed.has(key)) pending.delete(key);
      else pending.set(key, value);
      typedAfter.set(key, worn.changes.length);
    }
    return step;
  };
  const keep = (step: Step | Leap) => {
    steps.current.push(step);
    undone.current = [];
    if (steps.current.length > 200) steps.current.shift();
    for (let at = steps.current.length - 1, leaps = 0, size = 0; at >= 0; at--) {
      const step = steps.current[at];
      if (!("leap" in step)) continue;
      size += step.size;
      // The last thing done can always be taken back.
      if (++leaps > 1 && (leaps > MOST_LEAPS || size > MOST_CELLS)) return void steps.current.splice(0, at + 1);
    }
  };
  /** Records new cell inputs as one undoable step. */
  const setCells = (inputs: [number, number, string][]) => {
    if (savingRef.current) return;
    const step = type(inputs);
    if (step.length === 0) return;
    // Text runs over empty neighbours, so the block left of an edit can change too; rows suffice.
    invalidate(sheetIndex, step);
    keep({ sheet: sheetIndex, cells: step });
  };
  /** Does this to the sheet that shows as one undoable step, with what is typed into cells for it. */
  const change = (done: Painted[], inputs: [number, number, string][] = []) => {
    if (savingRef.current) return;
    const step = type(inputs), before = changes.current;
    // While a size or a color is looked for, each one tried takes the place of the one before.
    const last = steps.current[steps.current.length - 1], one = !step.length && done.length === 1 && last && "changes" in last && last.changes && !last.cells.length && before.length > saved.current ? joined(before[before.length - 1], done[0]) : null;
    wear(sheetIndex, one ? [...before.slice(0, -1), one] : [...before, ...done]);
    invalidate(sheetIndex, step);
    keep({ sheet: sheetIndex, cells: step, changes: before });
  };

  /** Takes the last step of one list back, and puts what was there into the other. */
  const back = (from: typeof steps.current, to: typeof steps.current, nothing: string) => {
    if (savingRef.current) return;
    const step = from.pop();
    if (!step) {
      toast.show(nothing);
      return;
    }
    if ("leap" in step) {
      if (lost.current) { from.push(step); toast.show(UNSURE); } else to.push(step.leap());
      return;
    }
    const { pending, typedAfter } = dataOf(step.sheet), others = step.changes && changes.current;
    to.push({ sheet: step.sheet, cells: step.cells.map(([key]): Step["cells"][number] => [key, pending.get(key), typedAfter.get(key)]), changes: others });
    for (const [key, input, after] of step.cells) {
      if (input === undefined) pending.delete(key); else pending.set(key, input);
      if (after === undefined) typedAfter.delete(key); else typedAfter.set(key, after);
    }
    if (step.changes) wear(step.sheet, step.changes);
    invalidate(step.sheet, step.cells);
    if (step.sheet === sheetIndex) return;
    // As in Excel, nothing is taken back unseen.
    const [key] = step.cells[0] ?? [], longer = step.changes && others ? step.changes.length > others.length ? step.changes : others : [], [r, c] = longer[longer.length - 1]?.areas[0] ?? [0, 0];
    void showSheet(step.sheet, key === undefined ? { r, c } : { r: rowOfKey(key), c: colOfKey(key) });
  };

  /** All that is still to be saved, as the PC wants it. */
  const toSave = (): Done => {
    const before = held.current, list = [...before.changes, ...changes.current.slice(saved.current)], edits = [...bySheet].flatMap(([index, { pending, typedAfter, filed }]) => {
      const sheet = book.sheets[index], own = changes.current.flatMap((change, n) => change.sheet === sheet ? [n + 1 - saved.current] : []);
      return [...pending].filter(([key, input]) => filed.get(key) !== typedAs(input, typedAfter.get(key))).map(([key, input]) => {
        const after = Math.max(0, own[(typedAfter.get(key) ?? 0) - 1] ?? 0) + before.changes.length;
        return { sheet, row: rowOfKey(key) + 1, col: colOfKey(key) + 1, input, ...(after > 0 && { after }) };
      });
    });
    return { edits: [...before.edits, ...edits], ...(list.length && { changes: list }) };
  };
  return {
    version, worn, count, waiting, lost, /** Said of all that is not saved. */ amount: held.current.changes.length + changes.current.length > saved.current ? t("{0} {0|change|changes}", count) : t("{0} {0|cell|cells}", count),
    inputAt: readCell("input"), textAt: readCell("text"), rawAt: readCell("raw"), setCells, change, toSave,
    undo: () => back(steps.current, undone.current, t("Nothing to undo")), redo: () => back(undone.current, steps.current, t("Nothing to redo")),
    canUndo: steps.current.length > 0, canRedo: undone.current.length > 0,
    /** The file has the first `count` changes and `typed` by now, which cannot be taken back any more. What a cell had before goes in again where that was done meanwhile. */
    settle(count: number, typed: Done["edits"]) {
      const still = new Set(toSave().edits.filter(({ after = 0 }) => after <= count).map(edit => JSON.stringify(edit)));
      for (const edit of typed.slice(held.current.edits.length)) {
        const { pending, cells, typedAfter, filed } = dataOf(book.sheets.indexOf(edit.sheet)), key = keyOf(edit.row - 1, edit.col - 1);
        filed.set(key, still.has(JSON.stringify(edit)) ? typedAs(edit.input, typedAfter.get(key)) : "");
        if (!pending.has(key)) pending.set(key, cells.get(key)?.input ?? "");
      }
      saved.current += count - held.current.changes.length;
      held.current = NOTHING;
      steps.current = [];
      undone.current = [];
    },
    forgetSteps() { steps.current = []; undone.current = []; changes.current = []; held.current = NOTHING; saved.current = 0; },
    /** What there is to come back to, but for what the sheets themselves know. */
    state: (): EditState => ({ held: held.current, changes: changes.current, saved: saved.current }),
    enter(state: EditState) { held.current = state.held; changes.current = state.changes; saved.current = state.saved; setVersion(value => value + 1); },
    /** Another version shows by now, and one step takes it back. */
    leapt: keep,
  };
}
export interface EditState { held: Held; changes: readonly Painted[]; saved: number }
export const UNSURE = t("Need to verify the previous save first. Tap Save again.");
export type Edits = ReturnType<typeof useEdits>;
