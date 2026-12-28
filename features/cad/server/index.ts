import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { shareReads } from "../../../core/server/reads";
import { onShown } from "../../../core/server/files/shown";
import { MIB } from "../../../core/server/memory";
import { prepareAhead } from "../../../core/server/office/runner";
import { hostPath } from "../../../core/server/paths";
import { extensionOf } from "../../../core/shared/file-types";
import { viewerCancelRpc, viewerChunkRpc, type ViewerKind, viewerKindOf, viewerPrepareRpc } from "../../../core/shared/viewers";
import { viewerCancel, viewerChunk, viewerPrepare } from "./viewers";

function register(server: FeatureServer) {
  const prepare = shareReads(viewerPrepare);
  /** What is being converted without anybody having opened it. */
  let early: { path: string; kind: ViewerKind } | undefined;
  server.handle(viewerPrepareRpc, async input => {
    const other = early;
    early = undefined;
    // Conversions take turns, and what somebody waits for goes first.
    if (other && other.path.toLowerCase() !== hostPath(input.path).toLowerCase()) await viewerCancel(other);
    return prepare(input);
  });
  server.handle(viewerCancelRpc, viewerCancel);
  server.handle(viewerChunkRpc, shareReads(viewerChunk));
  return onShown((files, named) => {
    const kindOf = (path: string) => viewerKindOf(extensionOf(path));
    // A large STEP takes minutes, so only one that an AI has just written of is converted before it is opened. Of a folder's drawings those that take a second or two.
    void prepareAhead(files.filter(file => named ? kindOf(file) : kindOf(file) === "dwg"), { named, bytes: named ? undefined : 2 * MIB, heavy: path => kindOf(path) === "step", async make(path) {
      const own = early = { path, kind: kindOf(path)! };
      // Somebody who opens it asks on by themselves. After another one was, asking again would convert this one after all.
      try { while (early === own && !(await viewerPrepare({ ...own, retry: false })).ready); }
      finally { if (early === own) early = undefined; }
    } });
  });
}
export const cad: ServerFeature = { id: "cad", register };
