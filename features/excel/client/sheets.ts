import { useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { useRpc } from "../../../host/client";
import type { RpcOutput } from "../../../host/contract";
import { withRetry } from "../../../kit/rpc-retry";
import { type excelOpenRpc, excelSheetRpc } from "../shared";
import { SheetData } from "./model";
import type { Point } from "./selection";

export type Book = RpcOutput<typeof excelOpenRpc>;

/** Chunks of rows that are read at the same time. */
const PARALLEL = Platform.OS === "web" ? 4 : 2;
/** What was kept for sheets by their place, for where they stand now. Under another name it is another sheet, but for the one that was `renamed` from the first to the second. */
export function placed<T>(kept: Record<number, T>, from: string[], to: string[], renamed?: [string, string]): Record<number, T> {
  return Object.fromEntries(to.flatMap((name, place) => { const before = from.indexOf(name === renamed?.[1] ? renamed[0] : name); return kept[before] === undefined ? [] : [[place, kept[before]]]; }));
}

export const dataFrom = (first: RpcOutput<typeof excelSheetRpc>) => new SheetData(first, PARALLEL);

/** The version of the workbook that shows, which is another one after each save, and what is here of its sheets. `shown` hears of a sheet that takes the place of another. */
export function useSheets(opened: Book, showError: (error: unknown) => void, shown: (data: SheetData, index: number, cell?: Point) => void) {
  const fetchSheet = useRpc(excelSheetRpc), [book, setBook] = useState(opened), [sheetIndex, setSheetIndex] = useState(book.sheet);
  const cache = useRef<Map<number, SheetData> | null>(null);
  /** The sheets of this version that were looked at. The one that shows is always among them. */
  const bySheet = cache.current ??= new Map([[book.sheet, dataFrom(book.first)]]);
  const dataOf = (index: number) => bySheet.get(index) as SheetData;
  /** The sheet that was asked for last, which shows as soon as it is here, and its cell. */
  const wantedSheet = useRef<{ index: number; cell?: Point }>({ index: sheetIndex });
  const [opening, setOpening] = useState<number | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    setOpening(null);
    return () => { mountedRef.current = false; };
  }, []);

  /** Shows a sheet and selects a cell of it, or else its first. */
  const showSheet = async (index: number, cell?: Point) => {
    const ask = wantedSheet.current = { index, cell };
    const wanted = () => mountedRef.current && cache.current === bySheet && wantedSheet.current.index === index && !bySheet.has(index);
    if (!bySheet.has(index)) {
      setOpening(index);
      try {
        const found = await withRetry(() => fetchSheet({ path: book.path, mtime: book.mtime, sheet: index }), { attempts: 3, shouldContinue: wanted });
        // The same sheet may have been requested twice, as by the next match. Only the first answer moves the selection, to the cell of the last.
        if (!wanted()) return;
        bySheet.set(index, dataFrom(found));
      } catch (error) {
        if (!wanted() || wantedSheet.current !== ask) return;
        wantedSheet.current = { index: sheetIndex };
        setOpening(null);
        showError(error);
        return;
      }
    }
    shown(dataOf(index), index, wantedSheet.current.cell);
    setOpening(null);
    setSheetIndex(index);
  };
  /** Puts another version in the place of this one, with what is here of its sheets. Late answers for the one before go into what nobody looks at any more. */
  const enter = (next: Shown) => {
    cache.current = next.bySheet;
    wantedSheet.current = { index: next.sheetIndex };
    setOpening(null);
    setBook(next.book);
    setSheetIndex(next.sheetIndex);
  };
  return { book, sheetIndex, bySheet, dataOf, mountedRef, opening, showSheet, enter, /** Whether anybody still looks at it. */ isHere: (data: SheetData, index: number) => cache.current?.get(index) === data };
}
/** A version of the workbook, with the sheets that are here and the one that shows. */
export interface Shown { book: Book; sheetIndex: number; bySheet: Map<number, SheetData> }
export type Sheets = ReturnType<typeof useSheets>;
