import type { ClientFeature } from "../../../core/client/feature";
import { MEDIA_TYPES } from "../../../core/shared/file-types";
import { PHOTO_EXTENSIONS } from "../../../core/shared/folders";
import { deferred } from "../../../kit/design/ui";
import { t } from "../../../core/shared/words";

export const media: ClientFeature = { id: "media", viewers: [
  { id: "media", title: t("Media"), icon: "Play", extensions: [...MEDIA_TYPES.keys()], Component: deferred(async () => (await import("./media")).MediaPanel) },
  // Paseo's own viewer plays animated GIFs, so those stay there.
  { id: "photo", title: t("Photos"), icon: "Image", extensions: PHOTO_EXTENSIONS.filter(item => item !== "gif"), Component: deferred(async () => (await import("./photo")).PhotoPanel) },
] };
