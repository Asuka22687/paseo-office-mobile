import { t } from "../../../core/shared/words";
import { isLone, newest, type Section, type Space } from "./model";

const DAY = 86_400_000;
/** The midnight a day began with, so many days before this one. A day may have 23 or 25 hours. */
const midnight = (now: number, back: number) => { const at = new Date(now); return new Date(at.getFullYear(), at.getMonth(), at.getDate() - back).getTime(); };

const YESTERDAY = "day:1", pad = (part: number) => String(part).padStart(2, "0");
/** When something of yesterday was, whose head has said the day already. */
export const clockIn = ({ key }: Section, used: number) => { const at = new Date(used); return key === YESTERDAY ? `${pad(at.getHours())}:${pad(at.getMinutes())}` : null; };
/**
 * The same workspaces by when something was last done in them, whatever project they are of: today, yesterday, and the days before. What waits for the
 * user, what is at work and what is pinned stand over them as ever, and here nothing stands twice: what is at work is in its day only where the line
 * that tells of it is closed, `busy` being false.
 */
export function byTime(sections: Section[], now: number, busy: boolean): Section[] {
  const own = sections.filter(({ kind }) => kind === "project" || kind === "none"), above = new Set(sections.filter(section => section.kind === "wants" || section.kind === "busy" && (busy || isLone(section))).flatMap(({ spaces }) => spaces.map(({ key }) => key)));
  const spaces = own.flatMap(({ spaces }) => spaces).filter(({ key }) => !above.has(key)).sort(newest);
  const days: [string, number][] = [[t("Today"), midnight(now, 0)], [t("Yesterday"), midnight(now, 1)], [t("Last 7 days"), midnight(now, 7)], [t("Last 30 days"), now - 30 * DAY], [t("Older"), -Infinity]];
  let from = 0;
  return [...sections.filter(({ kind }) => kind === "wants" || kind === "busy" || kind === "pinned"), ...days.flatMap(([title, since], day): Section[] => {
    const part: Space[] = [];
    while (from < spaces.length && spaces[from].used >= since) part.push(spaces[from++]);
    return part.length ? [{ kind: "day", key: "day:" + day, title, projects: [], spaces: part, doing: [] }] : [];
  })];
}
