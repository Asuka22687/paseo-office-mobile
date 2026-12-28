import type { ClientFeature } from "../../../core/client/feature";
import { deferred } from "../../../kit/design/ui";
import { mailAwayRpc } from "../shared";
import { giveFiles, tellAway } from "./handoff";
import { MAIL_SCREEN } from "./ui";
import { Unread } from "./unread";
import { t } from "../../../core/shared/words";

export const mail: ClientFeature = {
  id: MAIL_SCREEN,
  toggle: { label: t("Outlook Mail"), hint: t("Show in left menu") },
  page: { title: t("Mail"), icon: "Mail", Screen: deferred(async () => (await import("./screen")).MailScreen), Badge: Unread },
  fileActions: [{ feature: MAIL_SCREEN, icon: "Mail", label: t("Attach to email"), short: t("Mail"), run(files, host, open) {
    giveFiles(host, files);
    open(MAIL_SCREEN);
  } }],
  register(client) {
    client.addCommandCenterItem({
      id: "open-mail", title: t("Open Mail (Outlook)"), icon: "Mail", context: "global",
      keywords: ["mail", "outlook", "email", t("Mail"), t("outlook"), t("mailbox")],
      onSelect: ({ openScreen }) => openScreen({ screenId: MAIL_SCREEN }),
    });
    return tellAway(form => client.rpc(mailAwayRpc, form));
  },
};
