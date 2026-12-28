import { type RefObject, useEffect, useRef, useState } from "react";
import { useRpc } from "../../../host/client";
import type { RpcInput, RpcOutput } from "../../../host/contract";
import { useToast } from "../../../host/ui";
import { isTransportError, withRetry } from "../../../kit/rpc-retry";
import { type Change, excelChangeRpc, excelReadyRpc, excelSaveRpc } from "../shared";
import { type Edits, type Held, UNSURE } from "./edits";
import type { Sheets } from "./sheets";
import { t } from "../../../core/shared/words";

type Save = RpcInput<typeof excelSaveRpc>;
export type Typed = [row: number, column: number, input: string];
/** The workbook with something done to it that only Excel can do, and nothing of that in the file yet. */
export type Worked = RpcOutput<typeof excelChangeRpc>;

/** Saves what was typed and done, and has the PC's Excel do the rest. `commit` takes over what is still being typed, and `after` shows the saved version and tells its time. */
export function useSaving({ book, sheetIndex }: Sheets, { count, amount, waiting, toSave, settle, lost: lastSave }: Edits, savingRef: RefObject<boolean>, commit: () => void, after: () => Promise<number>, startOver: () => void, failed: (error: unknown) => void) {
  const saveWorkbook = useRpc(excelSaveRpc), changeWorkbook = useRpc(excelChangeRpc), toast = useToast(), [doing, setDoing] = useState<"save" | "work" | null>(null);
  /** The version the next save is made on. */
  const basis = useRef(book.mtime);
  /** What Excel was asked for last. Nobody waits for the one before. */
  const asked = useRef(0);
  // Excel takes seconds to start, so it does while something is typed. That a file cannot be saved is told at the first cell, not after the last.
  const begin = useRpc(excelReadyRpc), warm = () => { if (!book.saveBlocked) begin({}).catch(() => {}); }, typed = count > 0;
  useEffect(() => { if (typed) book.saveBlocked ? toast.error(book.saveBlocked) : warm(); }, [typed]);
  const busy = (what: typeof doing) => { savingRef.current = !!what; setDoing(what); };
  const askSave = async (input: Save) => {
    lastSave.current = input;
    try {
      const { mtime } = await withRetry(() => saveWorkbook(input), { attempts: 8 });
      basis.current = mtime;
    } catch (error) {
      if (isTransportError(error)) throw new Error(t("Save status unknown. Tap Save again to check. Your edits are still here."));
      lastSave.current = null;
      throw error;
    }
    lastSave.current = null;
  };
  /** Whether something may be done to the file now, with what is being typed taken over. */
  const ready = () => {
    if (savingRef.current) return false;
    commit();
    if (book.saveBlocked) toast.error(book.saveBlocked);
    return !book.saveBlocked;
  };
  const save = async () => {
    if (!ready()) return;
    const lost = lastSave.current;
    let next = toSave(), left = false;
    if (!waiting() && !lost) {
      toast.show(t("No changes to save"));
      return;
    }
    busy("save");
    try {
      const again = !!lost && JSON.stringify([lost.edits, lost.changes]) === JSON.stringify([next.edits, next.changes]);
      if (lost && !again) {
        // More was changed since. That one comes first, as a save made on the version before it is refused.
        await askSave(lost).catch((error) => { if (lastSave.current) throw error; });
        if (basis.current !== lost.mtime) {
          const had = lost.changes ?? [], now = next.changes ?? [];
          let kept = 0;
          while (kept < had.length && JSON.stringify(had[kept]) === JSON.stringify(now[kept])) kept++;
          settle(kept, lost.edits);
          left = kept < had.length;
        }
        next = toSave();
      }
      if (again) await askSave(lost);
      else if (next.edits.length || next.changes) await askSave({ path: book.path, mtime: basis.current, ...next, request: `${Date.now()}-${Math.random()}` });
      toast.show(left ? t("Saved. Formatting undone after saving remains in the file.") : t("Saved ({0})", amount), { variant: "success" });
      // Also behind another tab, where nothing more is read: else what is saved would still wait to be saved there.
      await after().then(mtime => { basis.current = mtime; }, startOver);
    } catch (error) {
      failed(error);
    } finally {
      busy(null);
    }
  };
  /**
   * Has the PC's Excel do this on top of all that is not saved yet, and `show` what became of the workbook, if that is still wanted. Nothing is written to the file.
   * `sheet` is to show then, and `typed` goes into the one that shows now, before the rest. With no `changes` only the formulas are worked out.
   */
  const work = async (changes: Change[], show: (next: Worked, held: Held, wanted: () => boolean) => Promise<unknown>, sheet = sheetIndex, typed: Typed[] = []) => {
    if (!ready()) return;
    if (lastSave.current) return toast.show(UNSURE);
    const { edits, changes: before = [] } = toSave(), own = ++asked.current, wanted = () => asked.current === own;
    const held = { edits: [...edits, ...typed.map(([r, c, input]) => ({ sheet: book.sheets[sheetIndex], row: r + 1, col: c + 1, input, after: before.length }))], changes: [...before, ...changes] };
    busy("work");
    try {
      const next = await withRetry(() => changeWorkbook({ path: book.path, mtime: basis.current, ...held, sheet }), { attempts: 8, shouldContinue: wanted });
      if (wanted()) await show(next, held, wanted);
    } catch (error) {
      if (wanted()) failed(error);
    } finally {
      if (wanted()) busy(null);
    }
  };
  /** Excel may go on with it, but nobody hears of that. */
  const stop = () => { asked.current++; busy(null); };
  return { save, work, stop, doing, warm, unsaved: count > 0 || !!lastSave.current };
}
