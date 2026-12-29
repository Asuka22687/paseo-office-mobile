import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { lazyHandlers } from "../../../core/server/lazy";
import * as api from "../shared";

function register(server: FeatureServer) {
  const { read, write, close } = lazyHandlers(server, () => import("./api"), git => git.closeGit());
  read(api.gitStatusRpc, m => m.gitStatus);
  read(api.gitLogRpc, m => m.gitLog);
  read(api.gitDiffRpc, m => m.gitDiff);
  write(api.gitActionRpc, m => m.gitAction);
  read(api.gitJobRpc, m => m.gitJob);
  write(api.gitCancelRpc, m => m.gitCancel);
  read(api.gitPlacesRpc, m => m.gitPlaces);
  read(api.hubListRpc, m => m.hubList);
  read(api.hubViewRpc, m => m.hubView);
  read(api.hubLogRpc, m => m.hubLog);
  read(api.hubDiffRpc, m => m.hubDiff);
  return close;
}
export const git: ServerFeature = { id: "git", register };
