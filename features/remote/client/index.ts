import type { ClientFeature } from "../../../core/client/feature";
import { deferred } from "../../../kit/design/ui";
import { connectTo } from "./connect";
import { t } from "../../../core/shared/words";

export const remote: ClientFeature = {
  id: "remote",
  toggle: { label: t("Remote control"), hint: t("Control from any connected device") },
  farScreen: { feature: "remote", icon: "MonitorSmartphone", label: t("Open on PC and view remotely"),
    off: t("Turn on Remote control on this PC to view open documents here."), turnOn: t("Turn on Remote control"), open: connectTo },
  page: { title: t("Remote"), icon: "MonitorSmartphone", Screen: deferred(async () => (await import("./screen")).RemoteScreen), anywhere: true },
};
