import type { ClientFeature } from "../../../core/client/feature";
import { VIEWER_EXTENSIONS } from "../../../core/shared/file-types";
import { deferred } from "../../../kit/design/ui";
import { t } from "../../../core/shared/words";

const panel = async () => (await import("../../../kit/viewer/frame")).createViewerPanel;
export const cad: ClientFeature = { id: "cad", viewers: [
  { id: "step", title: t("3D model"), icon: "Box", extensions: VIEWER_EXTENSIONS.step,
    Component: deferred(async () => (await panel())("step", (await import("../../../kit/frames/step-viewer.generated")).stepViewerHtml)) },
  { id: "dwg", title: t("Drawing"), icon: "DraftingCompass", extensions: VIEWER_EXTENSIONS.dwg,
    Component: deferred(async () => (await panel())("dwg", (await import("../frames/dwg-viewer.generated")).dwgViewerHtml)) },
] };
