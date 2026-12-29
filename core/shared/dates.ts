import { korean, language, t } from "./words";

/** 12월 3일, or Dec 3. */
export const monthDay = (date: Date) => korean() ? `${date.getMonth() + 1}월 ${date.getDate()}일` : date.toLocaleDateString(language(), { month: "short", day: "numeric" });
/** With its year. */
export const yearDay = (date: Date) => korean() ? `${date.getFullYear()}년 ${monthDay(date)}` : date.toLocaleDateString(language(), { year: "numeric", month: "short", day: "numeric" });
const WEEK = "일월화수목금토";
/** 2026년 12월 12일 (토) 오후 2:05, or Sat, Dec 12, 2026, 2:05 PM. */
export function longDay(date: Date): string {
  if (!korean()) return date.toLocaleString(language(), { weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const hours = date.getHours();
  return `${yearDay(date)} (${WEEK[date.getDay()]}) ${hours < 12 ? "오전" : "오후"} ${hours % 12 || 12}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Such as `09:05`. */
export const clock = (at: number) => { const time = new Date(at); return [time.getHours(), time.getMinutes()].map(part => String(part).padStart(2, "0")).join(":"); };
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
/** How many days from now, as a calendar tells them apart. */
const ahead = (at: number, now: number) => Math.round((midnight(at) - midnight(now)) / 86_400_000);
/** A day to come, by the name it has now. */
export const dayName = (at: number, now: number) => ahead(at, now) === 0 ? t("Today") : ahead(at, now) === 1 ? t("Tomorrow") : `${monthDay(new Date(at))} (${korean() ? WEEK[new Date(at).getDay()] : new Date(at).toLocaleDateString(language(), { weekday: "short" })})`;
/** A time to come, with its day unless that is today. */
export const timeAhead = (at: number, now: number) => ahead(at, now) === 0 ? clock(at) : `${dayName(at, now)} ${clock(at)}`;
