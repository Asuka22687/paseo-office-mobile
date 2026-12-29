import * as api from "../shared";
import { lazyHandlers } from "../../../core/server/lazy";
import { shareReads } from "../../../core/server/reads";
import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { outlookNote } from "./note";
import { mailLayout, mailSaveLayout } from "./layout";

const stop = (mail: typeof import("./rpc")) => { mail.stopOutlook(); mail.forgetPeople(); };
export function registerMail(server: FeatureServer) {
  const { read, write, invoke, close } = lazyHandlers(server, async () => {
    const mail = await import("./rpc");
    // Not while a mail is being saved or sent in Outlook.
    server.onDisable(() => stop(mail), true);
    return mail;
  }, stop);
  server.handle(api.mailLayoutRpc, mailLayout);
  server.handle(api.mailSaveLayoutRpc, mailSaveLayout);
  read(api.mailPoliciesRpc, m => m.mailPolicies);
  read(api.mailPeopleRpc, m => m.mailPeople);
  read(api.mailStatusRpc, m => m.mailStatus);
  read(api.mailFoldersRpc, m => m.mailFolders);
  read(api.mailListRpc, m => m.mailList);
  read(api.mailImageRpc, m => m.mailImage);
  read(api.mailPictureRpc, m => m.mailPicture);
  // Reading a message can mark it read. Never merge it with another request.
  write(api.mailGetRpc, m => m.mailGet);
  const save = invoke(m => m.mailAttachment), preview = shareReads(save);
  server.handle(api.mailAttachmentRpc, input => input.to ? save(input) : preview(input));
  write(api.mailPrepareRpc, m => m.mailPrepare);
  write(api.mailSendRpc, m => m.mailSend);
  write(api.mailAwayRpc, m => m.mailAway);
  write(api.mailArrangeRpc, m => m.mailArrange);
  write(api.mailSyncRpc, m => m.mailSync);
  return close;
}
export const mail: ServerFeature = { id: "mail", register: registerMail, note: outlookNote };
