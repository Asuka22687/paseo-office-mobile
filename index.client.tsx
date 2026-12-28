import type { PluginClientContext } from "./host/client";
import { speak } from "./core/shared/words";

export default function contribute(client: PluginClientContext) {
  speak(() => client.i18n.locale);
  // Only now, as many of their texts are read when they are loaded.
  const { start } = require("./core/client/start") as typeof import("./core/client/start"), { clientFeatures } = require("./features/client") as typeof import("./features/client");
  return start(client, clientFeatures);
}
