import { defineSettings } from "../host/contract";
import { useSettings } from "../host/client";
import { z } from "zod";

/**
 * The PCs the user took out of the lists, as they are off for good. Paseo itself still knows them: only its own settings can forget a PC.
 * One that is connected after all is not gone, whatever is written here, or what waits for the user there would never be seen.
 */
export const gonePcs = defineSettings({ id: "gone-pcs", scope: "device", version: 1, schema: z.object({ ids: z.array(z.string()).default([]) }) });

/** Without those that are gone. */
export function useThere<Host extends { status: string }>(hosts: readonly Host[], idOf: (host: Host) => string): Host[] {
  const state = useSettings(gonePcs), ids = state.status === "ready" ? state.values.ids : [];
  return hosts.filter(host => host.status === "online" || !ids.includes(idOf(host)));
}
