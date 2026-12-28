import { defineRpc } from "../../host/contract";
import { z } from "zod";
import { repeatable } from "../../core/shared/repeat";

const session = z.string().uuid();
/** `source` sends the picture as it is in the file. `auto` does so unless that takes too much data. */
const quality = z.enum(["auto", "source", "high", "saver"]);
export type MediaQuality = z.infer<typeof quality>;
export const mediaOpenRpc = defineRpc({
  name: "media.open",
  input: z.object({
    path: z.string().min(1),
    mode: z.enum(["auto", "original", "stream"]),
    start: z.number().nonnegative().default(0),
    quality: quality.default("auto"),
  }),
  output: z.object({
    session, video: z.boolean(), mime: z.string(), bytes: z.number(),
    // Only streamed media needs a timeline before the last bytes arrive.
    duration: z.number().positive().nullable(),
    /** What is really sent: a picture phones cannot play is never sent as `source`. */
    quality: quality.exclude(["auto"]),
  }),
});

export const mediaReadRpc = repeatable(defineRpc({
  name: "media.read",
  input: z.object({ session, index: z.number().int().nonnegative() }),
  output: z.object({ data: z.string(), done: z.boolean(), expired: z.boolean().optional() }),
}));

export const mediaCloseRpc = defineRpc({
  name: "media.close",
  input: z.object({ session }),
  output: z.boolean(),
});
