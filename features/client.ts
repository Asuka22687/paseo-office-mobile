import type { ClientFeature } from "../core/client/feature";
import { archive } from "./archive/client";
import { cad } from "./cad/client";
import { chat } from "./chat/client";
import { documents } from "./documents/client";
import { excel } from "./excel/client";
import { folders } from "./folders/client";
import { git } from "./git/client";
import { goOn, later } from "./later/client";
import { mail } from "./mail/client";
import { media } from "./media/client";
import { monitor } from "./monitor/client";
import { remote } from "./remote/client";
import { windchill } from "./windchill/client";
import { workspaces } from "./workspaces/client";

/** What the app shows, in this order. To take a feature out, delete its folder and its lines here, in server.ts and in switches.ts. */
export const clientFeatures: ClientFeature[] = [folders, git, archive, media, excel, documents, cad, chat, later, goOn, windchill, mail, remote, monitor, workspaces];
