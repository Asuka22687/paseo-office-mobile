import { defineRpc } from "../../host/contract";
import { z } from "zod";
import { repeatable } from "./repeat";
import { VIEWER_KINDS, type ViewerKind } from "./file-types";
export { VIEWER_EXTENSIONS, viewerKindOf, type ViewerKind } from "./file-types";

const num = z.number();
const text = z.string();

// Cold estimate until the host has timings for this size of drawing.
export function conversionSeconds(kind: ViewerKind, bytes: number) {
  const mb = bytes / 1048576;
  return kind === "step" ? 3 + mb * 0.8 : 2 + mb * 0.45;
}

const source = { path: text.min(1), kind: z.enum(VIEWER_KINDS) };
const converted = z.object({
  name: text,
  /** The version converted; chunk requests send it back. */
  mtime: num,
  /** Echoed by newer clients to prevent mixing chunks across replacements. */
  revision: text.optional(),
  /** What the converter wrote about the file, in the form its page expects. */
  meta: z.unknown(),
  /** Size of the binary data, and how many chunks it comes in. */
  bytes: num,
  /** The same data as gzip, regrouped by features/cad/workers/binary.cjs, for pages that can unpack it. */
  packed: z.object({ bytes: num, chunks: num }).optional(),
  chunks: num,
});

/** Converts the file if this version of it has not been converted yet, and describes the result. */
export const viewerPrepareRpc = repeatable(defineRpc({
  name: "viewer.prepare",
  input: z.object({ ...source, retry: z.boolean() }),
  output: z.object({ ready: z.boolean(), ahead: text.optional(), sourceBytes: num.optional(), meshBytes: num.optional(), file: converted.optional(), elapsed: num, estimate: num,
    phase: z.enum(["checking", "queued", "converting", "mesh", "ready"]) }),
}));

/** Stops a waiting or running conversion. Opening the file again starts afresh. */
export const viewerCancelRpc = defineRpc({
  name: "viewer.cancel", input: z.object(source), output: z.boolean(),
});

/** One chunk of the binary data, as base64 the app can hand to the frame untouched. */
export const viewerChunkRpc = repeatable(defineRpc({
  name: "viewer.chunk",
  input: z.object({
    ...source,
    mtime: num,
    revision: text.optional(),
    index: num.int().nonnegative(),
    gzip: z.boolean().optional(),
  }),
  output: z.object({ data: text }),
}));
