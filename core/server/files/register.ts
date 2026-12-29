import type { PluginServerContext } from "../../../host/server";
import * as files from "../../shared/folders";
import { documentLockRpc, documentShowRpc } from "../../shared/office";
import { lazyHandlers } from "../lazy";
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
  const explorer = lazyHandlers(server, () => import("./explorer"), m => m.closeExplorer());
  explorer.read(files.shortcutRpc, m => m.shortcut);
  explorer.read(files.thumbnailsRpc, m => m.thumbnails);
  const actions = lazyHandlers(server, () => import("./actions"), m => m.closeActions());
  const stop = server.addHook("agent.message.before", async ({ request: { text, agent } }) => {
    if (!text.includes('@"')) return;
    const message = await (await actions.get()).lockedIn({ text, cwd: agent.cwd });
    if (message) return { type: "deny", message };
  });
  actions.read(files.iniRpc, m => m.readIni);
  actions.read(files.propertiesRpc, m => m.properties);
  actions.read(files.inspectRpc, m => m.inspectItems);
  actions.read(files.pieceRpc, m => m.piece);
  actions.write(files.recycleRpc, m => m.recycle);
  actions.write(files.transferRpc, m => m.transfer);
  actions.write(files.renameRpc, m => m.rename);
  actions.write(files.createRpc, m => m.create);
  actions.read(files.attachRpc, m => m.attach);
  actions.read(files.attachSearchRpc, m => m.attachSearch);
  actions.read(files.archiveRpc, m => m.archive);
  actions.write(files.extractRpc, m => m.extract);
  actions.read(files.jobRpc, m => m.jobState);
  actions.write(files.jobStopRpc, m => m.jobStop);
  actions.write(files.jobUndoRpc, m => m.jobUndo);
  server.handle(files.recentRpc, recent);

  const office = lazyHandlers(server, () => import("../office/files"));
  office.read(documentLockRpc, m => async ({ path }) => ({ lock: await m.documentLock(hostPath(path)) }));
  server.handle(documentShowRpc, showDocument);
  return () => { stop(); clearTimeout(warm); office.close(); explorer.close(); actions.close(); closeSearch(); };
}
