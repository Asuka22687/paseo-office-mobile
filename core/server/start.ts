import type { PluginServerContext } from "../../host/server";
import { featureNotes, type Note } from "../shared/features";
import { buildAhead } from "./compiler";
import { registerFeatures, type ServerFeature } from "./features";
import { placesAhead } from "./files/folders";
import { registerFiles } from "./files/register";
import { closeWorkQueues } from "./memory";
import { closeOffice } from "./office/runner";
import { registerPc } from "./pc";
import { t } from "../shared/words";

/** Everything the plugin does on the PC: its files, and the features of the list. */
export function start(server: PluginServerContext, list: ServerFeature[]) {
  const { gate, settings, lent, close } = registerFeatures(server);
  const stops = [registerFiles(server), ...list.map(({ id, register }) => register(gate(id)))];
  registerPc(server, settings, lent);
  server.handle(featureNotes, async () => Object.fromEntries(await Promise.all(list.flatMap(({ id, note }) => note ?
    [note().catch((): Note => ({ text: t("PC is busy. Couldn't check right now."), bad: false })).then(said => [id, said] as const)] : []))));
  const later = setTimeout(() => { if (process.platform === "win32") { placesAhead(); void buildAhead(); } }, 5_000);
  return () => {
    clearTimeout(later);
    closeWorkQueues();
    closeOffice();
    close();
    for (const stop of stops) stop?.();
  };
}
