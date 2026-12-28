import type { PluginServerContext } from "./host/server";
import { start } from "./core/server/start";
import { serverFeatures } from "./features/server";

export default function contribute(server: PluginServerContext) {
  return start(server, serverFeatures);
}
