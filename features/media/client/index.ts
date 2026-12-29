import type { ClientFeature } from "../../../core/client/feature";
import { MEDIA_TYPES } from "../../../core/shared/file-types";
import { PHOTO_EXTENSIONS } from "../../../core/shared/folders";
import { deferred } from "../../../kit/design/ui";
import { isDesk } from "../../../kit/os";
import { t } from "../../../core/shared/words";

/** What stays with Paseo's own viewer: it plays animated GIFs, and in the app without a browser, where our page cannot be, it shows all that it knows. */
const PASEOS = isDesk ? ["gif", "png", "jpg", "jpeg", "webp"] : ["gif"];

export const media: ClientFeature = { id: "media", viewers: [
  { id: "media", title: t("Media"), icon: "Play", extensions: [...MEDIA_TYPES.keys()], Component: deferred(async () => (await import("./media")).MediaPanel) },
  { id: "photo", windowsOnly: true, followSort: true, title: t("Photos"), icon: "Image", extensions: PHOTO_EXTENSIONS.filter(item => !PASEOS.includes(item)), Component: deferred(async () => (await import("./photo")).PhotoPanel) },
] };
