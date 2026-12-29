import type { ClientFeature } from "../../../core/client/feature";
import { ARCHIVE_EXTENSIONS } from "../../../core/shared/file-types";
import { deferred } from "../../../kit/design/ui";
import { t } from "../../../core/shared/words";

export const archive: ClientFeature = { id: "archive", viewers: [
  { id: "ini", title: t("Config file"), icon: "FileText", extensions: ["ini"], Component: deferred(async () => (await import("./files")).IniPanel) },
  { id: "archive", menuLabel: t("View archive · Extract"), title: t("Archive"), icon: "FileArchive", extensions: ARCHIVE_EXTENSIONS, Component: deferred(async () => (await import("./files")).ArchivePanel) },
] };
