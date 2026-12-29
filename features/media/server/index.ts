import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { lazyHandlers } from "../../../core/server/lazy";
import { mediaCloseRpc, mediaOpenRpc, mediaReadRpc } from "../shared";

function register(server: FeatureServer) {
  const { read, write, close } = lazyHandlers(server, () => import("./media"), media => media.closePlayers());
  write(mediaOpenRpc, m => m.openMedia);
  read(mediaReadRpc, m => m.readMedia);
  write(mediaCloseRpc, m => m.closeMedia);
  return close;
}
export const media: ServerFeature = { id: "media", register };
