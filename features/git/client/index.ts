import type { ClientFeature } from "../../../core/client/feature";
import { placedTab } from "../../../kit/front";
import { deferred } from "../../../kit/design/ui";
import { gitPanelParams } from "../shared";
import { ChangesToGit } from "./pill";
import { t } from "../../../core/shared/words";

const GitPanel = placedTab(deferred(async () => (await import("./panel")).GitPanel));
export const git: ClientFeature = { id: "git", tab: "git", folderTab: { label: t("Open in Git"), icon: "GitBranch" }, register(client) {
  // Being allowed in the main area also puts it in Paseo's "+" menu there.
  client.addWorkspacePanel({
    id: "git", title: "Git", icon: "GitBranch", locations: ["workspace", "explorer"], minWidth: 340,
    params: gitPanelParams, identity: () => "git", Component: GitPanel,
  });
  client.addComposerPillItem({ id: "changes-to-git", title: t("Git changes"), Component: ChangesToGit });
  client.addCommandCenterItem({
    id: "open-git", title: t("Open Git"), icon: "GitBranch", context: "workspace",
    keywords: ["git", "commit", "push", "pull", t("git"), t("Commit"), t("push"), t("pull"), t("branch"), "diff"],
    onSelect: ({ workspaceLayout }) => void workspaceLayout.open({ panelId: "git", params: {} }),
  });
} };
