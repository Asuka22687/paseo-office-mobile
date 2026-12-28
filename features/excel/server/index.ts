import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import * as api from "../shared";
import { onShown } from "../../../core/server/files/shown";
import { readyOffice } from "../../../core/server/office/runner";
import { lazyModule } from "../../../core/server/lazy";

function register(server: FeatureServer) {
  const { read, invoke, close } = lazyModule(() => import("./rpc"), excel => excel.clearBooks());
  server.handle(api.excelOpenRpc, read(m => m.excelOpen));
  server.handle(api.excelSheetRpc, read(m => m.excelSheet));
  server.handle(api.excelCellsRpc, read(m => m.excelCells));
  server.handle(api.excelChangeRpc, invoke(m => m.excelChange));
  server.handle(api.excelSaveRpc, invoke(m => m.excelSave));
  server.handle(api.excelReadyRpc, async () => { void readyOffice("excel").catch(() => {}); return null; });
  server.handle(api.excelFindRpc, read(m => m.excelFind));
  server.handle(api.excelImageRpc, read(m => m.excelImage));
  server.handle(api.excelSummaryRpc, invoke(m => m.excelSummary));
  server.handle(api.excelColumnValuesRpc, read(m => m.excelColumnValues));
  server.handle(api.excelFilterRpc, read(m => m.excelFilter));
  // The formats that only the PC's Excel reads.
  const quiet = onShown(files => { if (files.some(file => /\.(xls|xlsb|ods)$/i.test(file))) void readyOffice("excel").catch(() => {}); });
  return () => { quiet(); close(); };
}
export const excel: ServerFeature = { id: "excel", register };
