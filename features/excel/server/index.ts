import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import * as api from "../shared";
import { onShown } from "../../../core/server/files/shown";
import { readyOffice } from "../../../core/server/office/runner";
import { lazyHandlers } from "../../../core/server/lazy";

function register(server: FeatureServer) {
  const { read, write, close } = lazyHandlers(server, () => import("./rpc"), excel => excel.clearBooks());
  read(api.excelOpenRpc, m => m.excelOpen);
  read(api.excelSheetRpc, m => m.excelSheet);
  read(api.excelCellsRpc, m => m.excelCells);
  write(api.excelChangeRpc, m => m.excelChange);
  write(api.excelSaveRpc, m => m.excelSave);
  server.handle(api.excelReadyRpc, async () => { void readyOffice("excel").catch(() => {}); return null; });
  read(api.excelFindRpc, m => m.excelFind);
  read(api.excelImageRpc, m => m.excelImage);
  write(api.excelSummaryRpc, m => m.excelSummary);
  read(api.excelColumnValuesRpc, m => m.excelColumnValues);
  read(api.excelFilterRpc, m => m.excelFilter);
  // The formats that only the PC's Excel reads.
  const quiet = onShown(files => { if (files.some(file => /\.(xls|xlsb|ods)$/i.test(file))) void readyOffice("excel").catch(() => {}); });
  return () => { quiet(); close(); };
}
export const excel: ServerFeature = { id: "excel", register };
