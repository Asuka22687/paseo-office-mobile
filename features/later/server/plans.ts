import type { PluginHandlerContext } from "../../../host/server";
import type { When } from "../shared";

export type Paseo = PluginHandlerContext["paseo"];
export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** What could not be sent in time still is within so long. */
export const KEEPS = 7 * DAY;
/** The first full minute after `now`: Paseo sends nothing earlier. */
export const nextMinute = (now: number) => (Math.floor(now / MINUTE) + 1) * MINUTE;
export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Paseo itself keeps what is to be sent, and sends it: as a heartbeat, which the user sees, changes and deletes over the message box. */
export const plan = (paseo: Paseo, agentId: string, { at, repeat }: When, { prompt, name, cron, timezone }: { prompt: string; name: string; cron: string; timezone: string }) =>
  paseo.schedules.create({ prompt, name, cadence: { type: "cron", expression: cron, timezone }, target: { type: "agent", agentId },
    ...repeat === "once" && { maxRuns: 1, expiresAt: new Date(at + KEEPS).toISOString() } });
