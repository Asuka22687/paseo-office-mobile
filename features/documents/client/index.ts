import type { ClientFeature } from "../../../core/client/feature";
import { DOCUMENT_EXTENSIONS } from "../../../core/shared/file-types";
import { deferred } from "../../../kit/design/ui";
import { t } from "../../../core/shared/words";

export const documents: ClientFeature = { id: "documents", viewers: [
  { id: "document", title: t("Document"), icon: "FileText", extensions: DOCUMENT_EXTENSIONS, Component: deferred(async () => (await import("./document")).DocumentPanel) },
] };
