import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { lazyModule } from "../../../core/server/lazy";
import * as api from "../shared";

function register(server: FeatureServer) {
  const { read, invoke, close } = lazyModule(() => import("./api"), git => git.closeGit());
  server.handle(api.gitStatusRpc, read(m => m.gitStatus));
  server.handle(api.gitLogRpc, read(m => m.gitLog));
  server.handle(api.gitDiffRpc, read(m => m.gitDiff));
  server.handle(api.gitActionRpc, invoke(m => m.gitAction));
  server.handle(api.gitJobRpc, read(m => m.gitJob));
  server.handle(api.gitCancelRpc, invoke(m => m.gitCancel));
  server.handle(api.gitPlacesRpc, read(m => m.gitPlaces));
  server.handle(api.hubListRpc, read(m => m.hubList));
  server.handle(api.hubViewRpc, read(m => m.hubView));
  server.handle(api.hubLogRpc, read(m => m.hubLog));
  server.handle(api.hubDiffRpc, read(m => m.hubDiff));
  return close;
}
export const git: ServerFeature = { id: "git", register };
