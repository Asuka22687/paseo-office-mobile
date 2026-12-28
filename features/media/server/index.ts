import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { lazyModule } from "../../../core/server/lazy";
import { mediaCloseRpc, mediaOpenRpc, mediaReadRpc } from "../shared";

function register(server: FeatureServer) {
  const { read, invoke, close } = lazyModule(() => import("./media"), media => media.closePlayers());
  server.handle(mediaOpenRpc, invoke(m => m.openMedia));
  server.handle(mediaReadRpc, read(m => m.readMedia));
  server.handle(mediaCloseRpc, invoke(m => m.closeMedia));
  return close;
}
export const media: ServerFeature = { id: "media", register };
