import { defineRpc } from "../../../host/contract";
import { z } from "zod";
import { locateLimit } from "./paths";

const text = z.string(), flag = z.boolean();
/**
 * Which of the paths an AI wrote (`paths.ts`) exist, seen from the folder `base` it works in.
 * File servers are only asked when the user pressed a link: a message must not make the PC log in somewhere.
 */
export const locateRpc = defineRpc({
  name: "folders.locate",
  /** `chat` is where the paths are written: a shortened one mostly means something named there before. */
  input: z.object({ base: text, chat: text.optional(), paths: z.array(text.min(1).max(1000)).min(1).max(locateLimit), pressed: flag.optional() }),
  output: z.array(z.object({ path: text, directory: flag }).nullable()),
});
