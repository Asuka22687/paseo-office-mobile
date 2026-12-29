import type { PluginTurnOutcome } from "../../../host/server";

const DAY = 24 * 3600_000, MONTHS = "janfebmaraprmayjunjulaugsepoctnovdec";

/** Whether the usage limit has stopped a turn, and when it renews if the notice says so. Claude: "You've hit your 5-hour limit · resets 1:10pm (Asia/Seoul)". Codex: "You've hit your usage limit. … try again at Jan 3rd, 2027 1:10 PM." */
export function limitStop(outcome: PluginTurnOutcome, now: number): { until?: number } | undefined {
  if (outcome.kind !== "failed") return;
  const hit = /^you've hit your (?!context)(?:[\w .-]+ )?limit\b(?! for image)(.*)/i.exec(outcome.error.message.trim().replace("’", "'"));
  return hit ? { until: resets(hit[1], now) } : undefined;
}

function resets(notice: string, now: number): number | undefined {
  const time = /(?:resets|try again)(?: at)? (?:([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?,? (?:(\d{4}) )?(?:at )?)?(\d{1,2})(?::(\d\d))? ?([ap])m(?: \(([\w/+-]+)\))?\.?$/i.exec(notice);
  if (!time) return;
  const [, month, day, year, hour, minute = "0", half, timeZone] = time, h = Number(hour) % 12 + (/p/i.test(half) ? 12 : 0), m = Number(minute);
  // The clock there, as if it were UTC.
  const clock = (at: number) => Date.parse(`${new Date(at).toLocaleString("sv-SE", { timeZone }).replace(" ", "T")}Z`);
  try {
    const today = new Date(clock(now)), thisYear = today.getUTCFullYear();
    for (const next of [0, 1]) {
      const there = month ? Date.UTC(Number(year ?? thisYear + next), MONTHS.indexOf(month.toLowerCase()) / 3, Number(day), h, m) : Date.UTC(thisYear, today.getUTCMonth(), today.getUTCDate() + next, h, m);
      // The clocks may be changed in between.
      for (const near of [there - DAY, there + DAY]) {
        const at = there + near - clock(near);
        if (at > now && at < now + 40 * DAY && clock(at) === there) return at;
      }
    }
  } catch { /* A zone this PC doesn't know. */ }
}
