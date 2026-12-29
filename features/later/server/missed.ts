import { cronOf } from "../shared/when";
import { DAY, KEEPS, MINUTE, nextMinute, type Paseo, plan, zone } from "./plans";

/**
 * Paseo gives up what falls due while the conversation is at work or the PC is off. What is to be sent once is sent as soon as that is over.
 * All of it goes once Paseo waits by itself (docs/paseo-api.md, #15186).
 */
export async function missed(paseo: Paseo, now: number, agent?: string) {
  const lost = new Map<string, { id: string; prompt: string; name: string | null }[]>();
  for (const { id, target, maxRuns, expiresAt } of await paseo.schedules.list()) {
    const due = Date.parse(expiresAt ?? "") - KEEPS;
    // Ours end to the minute so long after they are due.
    if (target.type !== "agent" || agent && target.agentId !== agent || maxRuns !== 1 || due % MINUTE || !(due <= now && now < due + KEEPS)) continue;
    // The user may have changed it since the list was made.
    const one = await paseo.schedules.inspect(id).catch(() => null), run = one?.runs.at(-1);
    // After a time without the PC the next one is a year away. One that was put off is not, and while it is being sent there is none.
    const off = one?.status === "active" && Date.parse(one.nextRunAt ?? "") > due + 360 * DAY, busy = one?.status === "completed" && run?.status === "failed" && /active run/.test(run.error ?? "");
    if (off || busy) lost.set(target.agentId, [...lost.get(target.agentId) ?? [], one!]);
  }
  for (const [agent, plans] of lost) {
    // Taken away first: to be told twice does more harm than to be told a little later.
    const gone = await Promise.all(plans.map(({ id }) => paseo.schedules.delete(id).then(() => true, () => false))), mine = plans.filter((_, at) => gone[at]), when = { at: nextMinute(now), repeat: "once" as const };
    const prompt = mine.map(({ prompt }) => prompt).join("\n\n");
    if (prompt) await paseo.agents.ref(agent).send(prompt, { activeTurnBehavior: "queue" }).catch(() => plan(paseo, agent, when, { prompt, name: mine[0].name ?? "", cron: cronOf(when), timezone: zone() })).catch(() => {});
  }
}
