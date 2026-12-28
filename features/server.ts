import type { ServerFeature } from "../core/server/features";
import { cad } from "./cad/server";
import { chat } from "./chat/server";
import { documents } from "./documents/server";
import { excel } from "./excel/server";
import { git } from "./git/server";
import { mail } from "./mail/server";
import { media } from "./media/server";
import { monitor } from "./monitor/server";
import { remote } from "./remote/server";
import { windchill } from "./windchill/server";
import { workspaces } from "./workspaces/server";

/** What the plugin does on the PC. To take a feature out, delete its folder and its lines here, in client.ts and in switches.ts. */
export const serverFeatures: ServerFeature[] = [chat, git, documents, cad, media, excel, mail, windchill, remote, monitor, workspaces];
