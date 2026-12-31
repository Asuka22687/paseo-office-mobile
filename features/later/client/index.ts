import type { ClientFeature } from "../../../core/client/feature";
import { t } from "../../../core/shared/words";
import { LATER, WAITING, waiting, whenRpc } from "../shared";
import { laterPill, Waiting } from "./pill";

/** Sends what is typed at a time that is chosen in the + menu. */
export const later: ClientFeature = { id: "later", register(client) {
  // Paseo puts "Attach" before the title.
  client.addAttachmentSource({ id: LATER, title: t("send time"), icon: "AlarmClock", pickerTitle: t("Send later"), searchPlaceholder: t("3:30pm, tomorrow 9, weekdays 8"), search: whenRpc });
  client.addComposerPillItem({ id: LATER, title: t("Send later"), Component: laterPill(client) });
  client.addTimelineRenderer({ kind: WAITING, version: 1, schema: waiting, Component: Waiting });
} };
/** Its switch: conversations that the usage limit has stopped go on by themselves. */
export const goOn: ClientFeature = { id: "goOn", toggle: { label: t("Continue after the usage limit"), hint: t("Chats on this PC, for the 5-hour limit") } };
