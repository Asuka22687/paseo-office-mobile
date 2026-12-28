import type { PluginServerContext } from "../../../host/server";
import * as files from "../../shared/folders";
import { documentLockRpc, documentShowRpc } from "../../shared/office";
import { lazyModule } from "../lazy";
import { hostPath, knownFolder, toClient } from "../paths";
import { shareReads } from "../reads";
import { recent } from "./recent";
import { listDirectory, openLocal, showDocument } from "./folders";
import { changes, closeSearch, search } from "./search";
import { shown } from "./shown";

export function registerFiles(server: Pick<PluginServerContext, "handle" | "addHook">) {
  let warm: ReturnType<typeof setTimeout> | undefined;
  server.handle(files.downloadsRpc, async () => toClient(await knownFolder("Downloads")));
  server.handle(files.listDirectoryRpc, shareReads(async input => {
    const listing = await listDirectory(input);
    const items = listing.entries.flatMap(({ kind, path }) => kind === "file" ? path : []);
    shown(items);
    const pictures = items.filter(files.canPreview);
    clearTimeout(warm);
    // After the answer, as starting a program holds up everything here.
    if (pictures.length) warm = setTimeout(() => void explorer.get().then(m => m.warmThumbnails(pictures)).catch(() => {}), 100);
    return files.packListing(listing);
  }, changes));
  server.handle(files.openLocalRpc, openLocal);
  server.handle(files.searchRpc, shareReads(search, changes));
  const explorer = lazyModule(() => import("./explorer"), m => m.closeExplorer());
  server.handle(files.shortcutRpc, explorer.read(m => m.shortcut));
  server.handle(files.thumbnailsRpc, explorer.read(m => m.thumbnails));
  const actions = lazyModule(() => import("./actions"), m => m.closeActions());
  const stop = server.addHook("agent.message.before", async ({ request: { text, agent } }) => {
    if (!text.includes('@"')) return;
    const message = await (await actions.get()).lockedIn({ text, cwd: agent.cwd });
    if (message) return { type: "deny", message };
  });
  server.handle(files.iniRpc, actions.read(m => m.readIni));
  server.handle(files.propertiesRpc, actions.read(m => m.properties));
  server.handle(files.inspectRpc, actions.read(m => m.inspectItems));
  server.handle(files.pieceRpc, actions.read(m => m.piece));
  server.handle(files.recycleRpc, actions.invoke(m => m.recycle));
  server.handle(files.transferRpc, actions.invoke(m => m.transfer));
  server.handle(files.renameRpc, actions.invoke(m => m.rename));
  server.handle(files.createRpc, actions.invoke(m => m.create));
  server.handle(files.attachRpc, actions.read(m => m.attach));
  server.handle(files.attachSearchRpc, actions.read(m => m.attachSearch));
  server.handle(files.archiveRpc, actions.read(m => m.archive));
  server.handle(files.extractRpc, actions.invoke(m => m.extract));
  server.handle(files.jobRpc, actions.read(m => m.jobState));
  server.handle(files.jobStopRpc, actions.invoke(m => m.jobStop));
  server.handle(files.jobUndoRpc, actions.invoke(m => m.jobUndo));
  server.handle(files.recentRpc, recent);

  const office = lazyModule(() => import("../office/files"));
  server.handle(documentLockRpc, office.read(m => async ({ path }) => ({ lock: await m.documentLock(hostPath(path)) })));
  server.handle(documentShowRpc, showDocument);
  return () => { stop(); clearTimeout(warm); office.close(); explorer.close(); actions.close(); closeSearch(); };
}
