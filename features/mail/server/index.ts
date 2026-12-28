import * as api from "../shared";
import { lazyModule } from "../../../core/server/lazy";
import { shareReads } from "../../../core/server/reads";
import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { outlookNote } from "./note";
import { mailLayout, mailSaveLayout } from "./layout";

const stop = (mail: typeof import("./rpc")) => { mail.stopOutlook(); mail.forgetPeople(); };
export function registerMail(server: FeatureServer) {
  const { read, invoke, close } = lazyModule(async () => {
    const mail = await import("./rpc");
    // Not while a mail is being saved or sent in Outlook.
    server.onDisable(() => stop(mail), true);
    return mail;
  }, stop);
  server.handle(api.mailLayoutRpc, mailLayout);
  server.handle(api.mailSaveLayoutRpc, mailSaveLayout);
  server.handle(api.mailPoliciesRpc, read(m => m.mailPolicies));
  server.handle(api.mailPeopleRpc, read(m => m.mailPeople));
  server.handle(api.mailStatusRpc, read(m => m.mailStatus));
  server.handle(api.mailFoldersRpc, read(m => m.mailFolders));
  server.handle(api.mailListRpc, read(m => m.mailList));
  server.handle(api.mailImageRpc, read(m => m.mailImage));
  server.handle(api.mailPictureRpc, read(m => m.mailPicture));
  // Reading a message can mark it read. Never merge it with another request.
  server.handle(api.mailGetRpc, invoke(m => m.mailGet));
  const save = invoke(m => m.mailAttachment), preview = shareReads(save);
  server.handle(api.mailAttachmentRpc, input => input.to ? save(input) : preview(input));
  server.handle(api.mailPrepareRpc, invoke(m => m.mailPrepare));
  server.handle(api.mailSendRpc, invoke(m => m.mailSend));
  server.handle(api.mailAwayRpc, invoke(m => m.mailAway));
  server.handle(api.mailArrangeRpc, invoke(m => m.mailArrange));
  server.handle(api.mailSyncRpc, invoke(m => m.mailSync));
  return close;
}
export const mail: ServerFeature = { id: "mail", register: registerMail, note: outlookNote };
