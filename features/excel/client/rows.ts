import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { useRpc } from "../../../host/client";
import { withRetry } from "../../../kit/rpc-retry";
import { useSettled } from "../../../kit/use-settled";
import { CHUNK_ROWS, excelCellsRpc, type SheetInfo } from "../shared";
import { BLOCK_ROWS, type SheetData } from "./model";
import type { Book, Sheets } from "./sheets";
import { t } from "../../../core/shared/words";

const isWeb = Platform.OS === "web";
/**
 * Rows read in the background after opening a sheet; larger sheets load the rest as they scroll.
 * Fewer on phones, where every row comes over the relay and counts against mobile data.
 */
const PRELOAD_ROWS = isWeb ? 10_000 : 3_000;
const PRELOAD_CELLS = isWeb ? 200_000 : 60_000;

/** The cells of the sheets, read in chunks of rows as the grid scrolls. `sheet` is the one that shows without what a filter hides, and `edits` changes with what is typed. */
export function useRows({ book, sheetIndex, dataOf, isHere, mountedRef }: Sheets, sheet: SheetInfo, edits: number, showError: (error: unknown) => void) {
  const fetchCells = useRpc(excelCellsRpc), { versions } = dataOf(sheetIndex);
  const lastChunkErrorRef = useRef(0);
  const [dataVersion, setDataVersion] = useState(0);
  // Chunks often arrive several at once; redraw once per frame for all of them.
  const dataFrame = useRef<number | null>(null);
  const scheduleDataUpdate = () => {
    if (dataFrame.current !== null) return;
    dataFrame.current = requestAnimationFrame(() => {
      dataFrame.current = null;
      setDataVersion((value) => value + 1);
    });
  };
  useEffect(() => {
    // Paseo may hide and show a panel again, which runs this cleanup and then this effect. Data that
    // arrived meanwhile must still be drawn, and a cancelled frame must not block later updates.
    setDataVersion((value) => value + 1);
    return () => {
      if (dataFrame.current !== null) cancelAnimationFrame(dataFrame.current);
      dataFrame.current = null;
    };
  }, []);
  const versionOf = useCallback((row: number) => versions.get(Math.floor(row / BLOCK_ROWS)) ?? 0, [versions]);

  const ensureRows = useCallback(
    (index: number, first: number, end: number, needed?: (chunk: number) => boolean) => {
      const { chunks, info } = dataOf(index);
      return chunks.ensure(Math.max(0, first), Math.min(end, info.rows), chunk => requestChunk(index, chunk), needed);
    },
    // biome-ignore lint/correctness/useExhaustiveDependencies: all else goes with the book
    [book],
  );

  /** With `whole` the PC takes the time to work out all looks. */
  function requestChunk(index: number, chunk: number, whole?: boolean, data = dataOf(index), { path, mtime } = book): Promise<void> {
    if (!mountedRef.current) return Promise.reject(new Error(t("Sheet was closed.")));
    const start = chunk * CHUNK_ROWS, { changes, edits } = data.typed();
    // The PC answers these in milliseconds; a slow one was lost on the way, so ask again.
    return withRetry(() => fetchCells({ path, mtime, sheet: index, start, end: start + CHUNK_ROWS, whole, edits }),
      { attempts: 4, timeoutMs: whole ? 30_000 : 12_000, backoffMs: 1_000, shouldContinue: () => mountedRef.current },
    ).then(
      (result) => {
        data.add(chunk, result, changes);
        scheduleDataUpdate();
      },
      (error) => {
        const now = Date.now();
        // Of a version that was saved over nobody waits for the rows.
        if (mountedRef.current && !whole && isHere(data, index) && now - lastChunkErrorRef.current >= 10_000) {
          lastChunkErrorRef.current = now;
          showError(error);
        }
        throw error;
      },
    );
  }
  /** Whether a row of the chunk shows: a filter may leave a few of many thousands, and the others need not come over the relay. */
  const shows = useCallback((chunk: number) => sheet.rowHeights.slice(chunk * CHUNK_ROWS, (chunk + 1) * CHUNK_ROWS).some(Boolean), [sheet]);
  /** The rows on screen and around it, but for the frozen ones. */
  const near = useRef<[first: number, end: number]>([0, CHUNK_ROWS]);
  // Conditional formats go by what is typed too, and some take the PC longer than the cells: those chunks are asked for again.
  const refreshLooks = useCallback(() => {
    const data = dataOf(sheetIndex);
    [...data.outdated(0, data.info.frozenRows), ...data.outdated(...near.current)].forEach((chunk) => { requestChunk(sheetIndex, chunk, true).catch(() => data.failed(chunk)); });
    // biome-ignore lint/correctness/useExhaustiveDependencies: all else goes with the book
  }, [book, sheetIndex]);
  const onRowsNeeded = useCallback((first: number, end: number) => {
    if (end > dataOf(sheetIndex).info.frozenRows) near.current = [first, end];
    void ensureRows(sheetIndex, first, end, shows);
    refreshLooks();
  }, [ensureRows, refreshLooks, sheetIndex, shows]);
  const typed = useSettled(edits, 250);
  useEffect(refreshLooks, [refreshLooks, typed, dataVersion]);

  // Read the rest of the sheet quietly in the background, a few chunks at a time, so a fast fling
  // never waits on the network. Chunks already loaded cost nothing.
  useEffect(() => {
    let cancelled = false;
    const { info } = dataOf(sheetIndex);
    const chunks = Math.floor(PRELOAD_CELLS / (Math.max(1, info.cols) * CHUNK_ROWS));
    const rows = Math.min(info.rows, PRELOAD_ROWS, chunks * CHUNK_ROWS);
    const step = CHUNK_ROWS * (isWeb ? 3 : 2);
    if (!rows) return;
    const timer = setTimeout(async () => {
      for (let start = 0; start < rows && !cancelled; start += step) {
        if (!await ensureRows(sheetIndex, start, Math.min(rows, start + step))) break;
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [book, ensureRows, sheetIndex]);

  /** Reads what shows of another version, all looks included, or fails. */
  const readShown = async (next: Book, data: SheetData) => {
    const { frozenRows, rows } = data.info, read = (chunk: number) => requestChunk(next.sheet, chunk, true, data, next);
    const parts: [number, number][] = [[0, frozenRows], [near.current[0], Math.min(near.current[1], rows)]];
    const all = await Promise.all(parts.map(([first, end]) => data.chunks.ensure(first, end, read, shows)));
    await Promise.all(parts.flatMap((part) => data.outdated(...part)).map(read));
    if (!all.every(Boolean)) throw new Error("not all of it");
  };
  return { dataVersion, versionOf, ensureRows, shows, onRowsNeeded, readShown };
}
export type Rows = ReturnType<typeof useRows>;
