import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useRpc } from "../../../host/client";
import { withRetry } from "../../../kit/rpc-retry";
import { excelFilterRpc, type RowFilter, type SheetInfo, unpackRuns } from "../shared";
import type { Book, Sheets } from "./sheets";
import { t } from "../../../core/shared/words";

/** What is filtered on each sheet. The PC works out which rows pass, and those that do not get no height here. */
export function useFilters({ book, sheetIndex, dataOf }: Sheets, hostId: string, first: Record<number, RowFilter>) {
  const runFilter = useRpc(excelFilterRpc), { info: fileSheet } = dataOf(sheetIndex);
  const [filters, setFilters] = useState(first);
  /** One without columns shows what a filter hides that the workbook was saved with. */
  const filter: RowFilter | undefined = filters[sheetIndex], filtering = !!filter?.columns.length;
  const filterOf = ({ path, mtime }: Book, index = sheetIndex, wanted = filter) => ({
    queryKey: ["excel-filter", hostId, path, mtime, index, wanted],
    queryFn: () => withRetry(() => runFilter({ path, mtime, sheet: index, filter: wanted as RowFilter })),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const filtered = useQuery({
    ...filterOf(book),
    enabled: filtering,
    // Adding a second column keeps the rows of the first hidden while the PC answers.
    placeholderData: (previous, query) => (query?.queryKey[4] === sheetIndex ? previous : undefined),
  });
  /** What to say to whoever changes something before it is known which rows show. */
  const wait = filtering && (!filtered.data || filtered.isPlaceholderData) ? t("Wait for filter results, then try again.") : null;
  const sheet: SheetInfo = useMemo(() => {
    if (!filter || filtering && !filtered.data) return fileSheet;
    const shown = filtering ? unpackRuns(filtered.data!.shown) : [];
    const rowHeights = (fileSheet.openHeights ?? fileSheet.rowHeights).slice();
    for (let i = 0; i < shown.length; i++) if (shown[i] === 0) rowHeights[filter.from + i] = 0;
    return { ...fileSheet, rowHeights };
  }, [fileSheet, filter, filtered.data]);
  /** As in Excel, rows a filter hides keep their values, and the filter may be one the workbook was saved with. */
  const sparing = useMemo(() => filter ? filtering : !!fileSheet.autoFilter && fileSheet.rowHeights.slice(fileSheet.autoFilter[0] + 1, fileSheet.autoFilter[2] + 1).includes(0), [filter, fileSheet]);
  /**
   * The rows filters look at: below the heading row of the table Excel's filter buttons are on,
   * else below the frozen rows, else below the row that names the columns.
   */
  const filterRows = (): { from: number; to?: number } => {
    if (filter) return { from: filter.from, to: filter.to };
    const table = fileSheet.autoFilter;
    if (table) return { from: table[0] + 1, to: table[2] };
    return { from: fileSheet.frozenRows || (fileSheet.heading ?? 0) + 1 };
  };
  const setColumns = (columns: RowFilter["columns"]) =>
    setFilters(({ [sheetIndex]: _, ...others }) => columns.length || fileSheet.openHeights ? { ...others, [sheetIndex]: { ...filterRows(), columns } } : others);
  /** How many rows the filter leaves that the workbook was saved with. */
  const left = useMemo(() => { const { autoFilter: table, openHeights, rowHeights } = fileSheet; return openHeights && table ? rowHeights.slice(table[0] + 1, table[2] + 1).filter(Boolean).length : 0; }, [fileSheet]);
  return { fileSheet, sheet, filters, setFilters, filter, filtering, filtered, wait, filterOf, sparing, filterRows, setColumns, left };
}
export type Filters = ReturnType<typeof useFilters>;
