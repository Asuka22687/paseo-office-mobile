import type { ClientFeature } from "../../../core/client/feature";
import { placed } from "../../../core/client/start";
import { deferred } from "../../../kit/design/ui";
import { MonitorSettings } from "./settings";
import { t } from "../../../core/shared/words";

const HostStatus = placed(deferred(async () => (await import("./monitor")).HostStatus));
export const monitor: ClientFeature = {
  id: "monitor",
  toggle: { label: t("Hardware monitor"), hint: t("Show at bottom of sidebar"), words: ["GPU"], Settings: MonitorSettings },
  register(client) {
    // It also shows the other PCs, so it stays where this one has it turned off.
    client.addSidebarFooterItem({ id: "host-status", title: t("Hardware monitor"), Component: HostStatus });
  },
};
