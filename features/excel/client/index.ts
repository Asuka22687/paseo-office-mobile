import type { ClientFeature } from "../../../core/client/feature";
import { EXCEL_EXTENSIONS } from "../../../core/shared/file-types";
import { deferred } from "../../../kit/design/ui";
import { t } from "../../../core/shared/words";

export const excel: ClientFeature = { id: "excel", viewers: [
  { id: "excel", title: t("Excel"), icon: "Sheet", extensions: EXCEL_EXTENSIONS, Component: deferred(async () => (await import("./panel")).ExcelPanel) },
] };
