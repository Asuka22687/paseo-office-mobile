import { useWorkspaceLayout } from "../../host/client";
import { type RefObject, useState } from "react";
import { fileNameOf } from "../../core/shared/file-types";
import { ContextMenu } from "../design/menu";
import { TransferBar, useTransfers } from "../transfers";
import type { under } from "../design/menu-state";
import { normalizePath, parentOf } from "../files/model";
import { nativeColors } from "../design/native";
import { Picker } from "../files/picker";
import { showFolders } from "../files/show";
import { useFileActions } from "../file-actions";
import { canShare } from "../inside/share";
import { useToChat } from "../to-chat";
import { type FileTool, type PanelProps, toolLines } from "./registry";
import { t } from "../../core/shared/words";

/** What can be done with the file on the screen, without going back to look for it in the folder tab. `menu` is where the three dots are, once they were pressed. */
export function FileActions({ props, path, tools, menu, setMenu }: { props: PanelProps; path: string; /** What the viewer itself can do. */ tools: RefObject<FileTool[] | null>; menu: ReturnType<typeof under> | "copy" | null; setMenu(menu: "copy" | null): void }) {
  const { theme, host, layout, workspaceId, openScreen, tab } = props;
  const workspace = useWorkspaceLayout(workspaceId), offered = useFileActions(), transfers = useTransfers(host.id), { attach } = useToChat(workspaceId);
  const [copying, setCopying] = useState("");
  const own = normalizePath(path), folder = (at: string, show?: string) => {
    workspace.close(tab.id);
    showFolders(workspace, at, show);
  };
  const actions: FileTool[] = [
    ...canShare() ? [{ icon: "Share2", label: t("Share"), run: () => void transfers.share(own) }] : [],
    { icon: "Copy", label: t("Copy to folder##2"), run: () => { setCopying(path); setMenu("copy"); } },
    { icon: "MessageSquarePlus", label: t("Attach to AI chat"), run: () => attach.mutate([own]) },
    ...offered.map(({ icon, label, run }) => ({ icon, label, run: () => run([own], host.id, page => openScreen({ screenId: page })) })),
    { icon: "FolderOpen", label: t("Open containing folder"), run: () => folder(parentOf(own), own) },
  ];
  // The viewer may have changed while the menu was open.
  const viewer = (tools.current ?? []).map(tool => ({ ...tool, run: () => tools.current?.find(({ label }) => label === tool.label)?.run() }));
  return <>
    {menu === "copy" && <Picker theme={theme} host={host.id} compact={layout.compact} title={t("Copy to which folder?")} label={t("Copy here")} near={parentOf(own)} close={() => setMenu(null)}
      onFolder={to => void transfers.send("copy", [copying], to)} />}
    <TransferBar theme={theme} transfers={transfers} open={folder} />
    {menu && menu !== "copy" && <ContextMenu compact={layout.compact} colors={nativeColors(theme)} onClose={() => setMenu(null)} menu={{ title: fileNameOf(path), ...menu, groups: [toolLines(viewer), toolLines(actions)] }} />}
  </>;
}
