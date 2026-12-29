import { t } from "../../../core/shared/words";
import { type Kept, LIMIT, type Limit, limitIn } from "../../../core/shared/limit";
import { WAITING } from "../shared";
import { cronOf } from "../shared/when";
import { DAY, HOUR, MINUTE, nextMinute, type Paseo, plan, zone } from "./plans";
import { renewal } from "./usage";

/** A limit is not over everywhere at the very second. */
export const AFTER = 2 * MINUTE;
/** So often in a row a conversation is woken only to be stopped again. */
const TRIES = 3;
/** Something of the user's own that wakes it this soon after the limit will do. */
const SOON = HOUR;
const named = () => t("Continue after the usage limit");
const request = () => t("The usage limit has reset. Go on with what it interrupted. Then answer all that I wrote meanwhile, in the order I wrote it. Where it disagrees, what I wrote last counts.");

/** As it was last written here. What a hook is told may be from before that. */
const limits = new Map<string, Limit | null>();
export const limitOf = (agent: { id: string; metadata?: Kept }) => (limits.has(agent.id) ? limits.get(agent.id) : limitIn(agent.metadata)) ?? undefined;
const plansOf = async (paseo: Paseo, agent: string) => {
  const all = (await paseo.schedules.list()).filter(({ status }) => status === "active");
  return { all, own: all.filter(({ target }) => target.type === "agent" && target.agentId === agent) };
};

/** Has a conversation go on after `until`, a minute after the one before it. */
async function wake(paseo: Paseo, agent: string, limit: Limit, now: number, all: { name?: string | null; nextRunAt?: string | null }[]): Promise<Limit> {
  const taken = new Set(all.filter(({ name }) => name === named()).map(({ nextRunAt }) => Date.parse(nextRunAt ?? "")));
  let at = Math.max(nextMinute(limit.until + AFTER - 1), nextMinute(now));
  while (taken.has(at)) at += MINUTE;
  const { id } = await plan(paseo, agent, { at, repeat: "once" }, { name: named(), cron: cronOf({ at, repeat: "once" }), timezone: zone(), prompt: request() });
  return { ...limit, at, plan: id };
}
/** Each ends the watch over a conversation that waits. */
const watches = new Map<string, () => void>();
async function note(paseo: Paseo, agent: string, limit: Limit | null) {
  const one = paseo.agents.ref(agent), { at = 0, plan, ...rest } = limit ?? {};
  await one.setMetadata({ [LIMIT]: limit });
  limits.set(agent, limit);
  watches.get(agent)?.();
  watches.delete(agent);
  // The user can take it back over the message box, and nobody is told but whoever watches.
  if (plan) watches.set(agent, one.backgroundWork.subscribe(left => {
    if (Date.now() < at && !left.some(({ id }) => id.includes(plan))) void note(paseo, agent, rest as Limit).catch(() => {});
  }));
}
/** Also says so in the conversation, below each message that was stopped. One with the same id would only change where it stands. */
async function keep(paseo: Paseo, agent: string, limit: Limit) {
  await note(paseo, agent, limit);
  if (limit.at) await paseo.agents.ref(agent).timeline.append({ type: "plugin", id: `${WAITING}-${limit.until}-${limit.said}`, kind: WAITING, version: 1, data: { at: limit.at, said: limit.said } });
}

/** The limit has stopped a turn of a conversation. */
export async function stopped(paseo: Paseo, agent: string, before: Limit | undefined, until: number | undefined, auto: boolean, now: number) {
  const { all, own } = await plansOf(paseo, agent), said = before ? before.said + 1 : 0;
  // What the user writes meanwhile is stopped, too. It stays in the conversation and is answered with the rest.
  if (before?.at && before.at > now && (!before.plan || own.some(({ id }) => id === before.plan))) return keep(paseo, agent, { ...before, said });
  until ??= await renewal(paseo, agent, now).catch(() => undefined);
  if (!until) return;
  const woken = !!before?.at && before.at <= now, tries = woken ? before.tries + 1 : 0, limit: Limit = { until, said: woken ? before.said : said, tries };
  // One that wakes it without us, and one the user has taken back: until this limit is over it is left to them.
  const other = own.map(({ nextRunAt }) => Date.parse(nextRunAt ?? "")).find(at => at >= until && at <= until + SOON), refused = !!before && !woken && (!!before.at || now < before.until);
  if (other) return keep(paseo, agent, { ...limit, at: other });
  await keep(paseo, agent, auto && !refused && tries < TRIES && until - now <= DAY ? await wake(paseo, agent, limit, now, all) : limit);
}

/** The user has it go on. A device that was away may ask for what is over or arranged by now. */
export async function byHand(paseo: Paseo, agent: string, seen: Limit, now: number) {
  const limit = limits.has(agent) ? limits.get(agent) : seen;
  if (!limit || limit.at && limit.at > now) return null;
  const next = await wake(paseo, agent, limit, now, (await plansOf(paseo, agent)).all);
  // Without the row: Paseo would count the time until now as work.
  await note(paseo, agent, next);
  return null;
}

/** A turn has ended as it should: nothing is left to go on with, also where the PC was off at that time. */
export async function ended(paseo: Paseo, agent: string, limit: Limit) {
  await note(paseo, agent, null);
  const one = limit.plan && await paseo.schedules.inspect(limit.plan).catch(() => null);
  // One that the user has given other words is theirs, and one that has no next time is what has just been sent.
  if (one && one.prompt === request() && one.nextRunAt) await paseo.schedules.delete(one.id).catch(() => {});
}
