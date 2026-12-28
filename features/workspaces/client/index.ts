import type { ClientFeature } from "../../../core/client/feature";
import { deferred } from "../../../kit/design/ui";
import { works } from "./paseo";
import { t } from "../../../core/shared/words";

export const workspaces: ClientFeature = {
  id: "workspaces",
  sidebarView: {
    title: t("Compact workspaces"), description: t("Waiting chats on top"), works,
    Component: deferred(async () => (await import("./list")).WorkspaceList),
  },
};
