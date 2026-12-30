import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import { t } from "../../../core/shared/words";
import { clock, dayName, timeAhead } from "../../../core/shared/dates";
import { goOnRpc, idOf, sendLaterRpc, type When, whenRpc } from "../shared";
import { cronOf, whenTyped } from "../shared/when";
import { AFTER, byHand, ended, limitOf, stopped } from "./go-on";
import { limitStop } from "./limit";
import { missed } from "./missed";
import { HOUR, MINUTE, nextMinute, type Paseo, plan, zone } from "./plans";
import { windowsOf } from "./usage";

/** What to choose from before anything is typed. */
async function offered(paseo: Paseo, now: number): Promise<{ name: string; when: When }[]> {
  const { reports } = await paseo.usage.list({ forceRefresh: true }).catch(() => ({ reports: [] })), morning = new Date(now);
  morning.setHours(9, 0, 0, 0);
  if (morning.getTime() <= now) morning.setDate(morning.getDate() + 1);
  return [
    { name: t("In an hour"), when: { at: nextMinute(now + HOUR - 1), repeat: "once" } },
    ...reports.flatMap(report => windowsOf(report).filter(({ end }) => end > now)
      .map(({ end, label }) => ({ name: t("When the {0} limit resets", [report.sourceLabel, label].filter(Boolean).join(" ")), when: { at: nextMinute(end + AFTER - 1), repeat: "once" as const } })))
      .sort((a, b) => a.when.at - b.when.at),
    { name: t("In the morning"), when: { at: morning.getTime(), repeat: "once" } },
  ];
}
const EACH = { daily: () => t("Every day"), weekdays: () => t("Weekdays") };
/** The words of a time in the + menu. */
const nameOf = ({ at, repeat }: When, now: number) => repeat === "once" ? dayName(at, now) : repeat === "weekly" ? t("Every {0}", new Date(at).toLocaleDateString(undefined, { weekday: "long" })) : EACH[repeat]();

/** What has to be told apart here is done one after the other, or two that stop at once would be woken at once. */
let last: Promise<unknown> = Promise.resolve();
const inTurn = <T>(work: () => Promise<T>): Promise<T> => { const next = last.then(work, work); last = next.catch(() => {}); return next; };

/** Whether the switch is on. */
let auto = false;
export const goOn: ServerFeature = { id: "goOn", register(server) { server.onEnable(() => { auto = true; }); server.onDisable(() => { auto = false; }); } };

export const later: ServerFeature = { id: "later", register(server: FeatureServer) {
  server.handle(whenRpc, async ({ query }, { paseo }) => {
    const now = Date.now(), typed = query.trim();
    const found = typed ? whenTyped(typed, new Date(now)).map(when => ({ name: nameOf(when, now), when })) : await offered(paseo, now);
    const item = (place: number, name: string, title: string, when: When | null, text: string) => ({ id: idOf(typed, place, when), identifier: name, title, url: "https://paseo.sh/docs/schedules", text, resourceType: "time" });
    return { items: [
      ...found.map(({ name, when }, place) => item(place, name, typed ? clock(when.at) : timeAhead(when.at, now), when,
        // Only a conversation can be sent something later. The first message of a new one tells its AI to see to it.
        t("Do not do this now. Have Paseo send you this message as a heartbeat of this chat, {0}, and end your turn.", `cron "${cronOf(when)}" (${zone()})${when.repeat === "once" ? ", --max-runs 1" : ""}`))),
      ...typed ? [] : [item(found.length, t("Another time"), "…", null, t("Ask me when to do this."))],
    ] };
  });
  server.handle(sendLaterRpc, ({ agent, text, at, repeat, cron, zone: timezone }, { paseo }) => inTurn(async () => {
    if (at <= Date.now()) throw Error(t("That time has passed."));
    await plan(paseo, agent, { at, repeat }, { prompt: text, name: text.replace(/\s+/g, " ").slice(0, 60), cron, timezone });
    return null;
  }));
  server.handle(goOnRpc, ({ agent, limit }, { paseo }) => inTurn(() => byHand(paseo, agent, limit, Date.now())));
  // Once Paseo has seen to its schedules itself.
  const first = setTimeout(() => void inTurn(() => missed(server.paseo.paseo, Date.now())), MINUTE);
  const off = server.paseo.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
    // The one that had it begun hears of it, and sees to it.
    if (agent.parentAgentId || agent.background) return;
    const now = Date.now(), stop = limitStop(outcome, now);
    await inTurn(async () => {
      const limit = limitOf(agent);
      if (stop) return stopped(paseo, agent.id, limit, stop.until, auto, now);
      if (limit && outcome.kind === "completed") await ended(paseo, agent.id, limit);
      await missed(paseo, now, agent.id);
    });
  });
  return () => { clearTimeout(first); off(); };
} };
