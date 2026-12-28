import { useMutation } from "@tanstack/react-query";
import { useMemo } from "react";
import { ATTACHMENTS, attachRpc } from "../core/shared/folders";
import { useComposers, useRpc, useWorkspaceLayout } from "../host/client";
import { useToast } from "../host/ui";
import { friendlyError } from "./rpc-retry";
import { t } from "../core/shared/words";

/** Puts files into the chat the user comes from, and goes there. `attached` hears which files it has now. */
export function useToChat(workspaceId: string, attached?: (paths: string[]) => void) {
  const toast = useToast(), readAttachments = useRpc(attachRpc);
  // The tab in front, else another one on screen: a chat, or a file that says from which it was opened. Else the chat that was opened last.
  const chat = useWorkspaceLayout(workspaceId, ({ tabs, panes, focusedTabId }) => [
    ...[focusedTabId, ...panes.map(pane => pane.activeTabId)].map(id => tabs.find(tab => tab.id === id)?.params).map(params => params?.agentId ?? params?.chat),
    ...tabs.map(({ params }) => params.agentId).reverse(),
  ].find(id => typeof id === "string"));
  const [composer] = useComposers(useMemo(() => chat ? { agentId: chat } : { focused: true as const }, [chat]));
  const attach = useMutation({
    mutationFn: async (paths: string[]) => {
      if (!composer) throw Error(t("Open an AI chat first to attach"));
      return { composer, ...await readAttachments({ paths }) };
    },
    retry: false, onError: error => toast.error(friendlyError(error)),
    onSuccess: ({ composer, items, skipped }, paths) => {
      for (const item of items) composer.addAttachment({ sourceId: ATTACHMENTS, item });
      if (skipped.length) toast.error(t("Skipped encrypted or unreadable · {0}", skipped.join(", ")));
      if (!items.length) return;
      toast.show(t("Attached {0} {0|item|items} to chat", items.length), { variant: "success" });
      attached?.(paths);
      void composer.focus().catch(() => {});
    },
  });
  return { chat, attach };
}
