import type { ClientFeature } from "../../../core/client/feature";
import { deferred } from "../../../kit/design/ui";
import { t } from "../../../core/shared/words";

export const workspaces: ClientFeature = {
  id: "workspaces",
  sidebarView: {
    title: t("Compact workspaces"), description: t("Waiting chats on top"),
    Component: deferred(async () => (await import("./list")).WorkspaceList),
  },
};
