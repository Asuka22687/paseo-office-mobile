import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { onShown } from "../../../core/server/files/shown";
import { readyOffice } from "../../../core/server/office/runner";
import { DOCUMENT_EXTENSIONS, extensionOf, PDF_EXTENSIONS, SLIDE_EXTENSIONS, WORD_EXTENSIONS } from "../../../core/shared/file-types";
import { lazyModule } from "../../../core/server/lazy";
import { documentOpenRpc, documentPageRpc } from "../shared";

function register(server: FeatureServer) {
  const { get, read, close } = lazyModule(() => import("./documents"), documents => documents.closeDocuments());
  server.handle(documentOpenRpc, read(m => m.documentOpen));
  server.handle(documentPageRpc, read(m => m.documentPage));
  const quiet = onShown((files, named) => {
    const of = (extensions: string[]) => files.filter(file => extensions.includes(extensionOf(file)));
    // One in a folder may come from anywhere, so Office opens none of them before somebody asks for it.
    const soon = of(named ? DOCUMENT_EXTENSIONS : PDF_EXTENSIONS);
    if (soon.length) void get().then(m => m.drawAhead(soon, named)).catch(() => {});
    if (!named) for (const [lane, extensions] of [["powerpoint", SLIDE_EXTENSIONS], ["word", WORD_EXTENSIONS], ["pdf", PDF_EXTENSIONS]] as const) if (of(extensions).length) void readyOffice(lane).catch(() => {});
  });
  return () => { quiet(); close(); };
}
export const documents: ServerFeature = { id: "documents", register };
