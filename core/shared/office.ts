import { defineRpc } from "../../host/contract";
import { z } from "zod";

const path = z.string().min(1);
/** Why a document did not open: it is locked with a password, or encrypted by its sensitivity label. */
export const documentLockRpc = defineRpc({
  name: "document.lock", input: z.object({ path }), output: z.object({ lock: z.enum(["password", "label"]).nullable() }),
});
/** Opens a document on the PC's own screen with the program it belongs to, which decides what its label allows. */
export const documentShowRpc = defineRpc({ name: "document.show", input: z.object({ path }), output: z.object({}) });
