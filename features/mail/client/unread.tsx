import type { PluginTheme } from "../../../host/contract";
import { useRpc } from "../../../host/client";
import { useQuery } from "@tanstack/react-query";
import { mailStatusRpc } from "../shared";
import { Count } from "../../../kit/design/look";
import { KEPT, mailKeys } from "./ui";
import { withRetry } from "../../../kit/rpc-retry";

/** The Inbox's unread count. It is asked for only while the mail is open, and otherwise is what it was then. */
export function useUnread(host: string, active: boolean) {
  const status = useRpc(mailStatusRpc);
  return useQuery({ queryKey: mailKeys.status(host), queryFn: () => withRetry(() => status({})), enabled: active, ...KEPT }).data?.unread;
}
export function Unread({ host, active, theme }: { host: string; active: boolean; theme: PluginTheme }) {
  const unread = useUnread(host, active);
  return unread ? <Count theme={theme} count={unread} /> : null;
}
