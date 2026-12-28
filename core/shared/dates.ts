import { korean, language } from "./words";

/** 12월 3일, or Dec 3. */
export const monthDay = (date: Date) => korean() ? `${date.getMonth() + 1}월 ${date.getDate()}일` : date.toLocaleDateString(language(), { month: "short", day: "numeric" });
/** With its year. */
export const yearDay = (date: Date) => korean() ? `${date.getFullYear()}년 ${monthDay(date)}` : date.toLocaleDateString(language(), { year: "numeric", month: "short", day: "numeric" });
/** 2026년 12월 12일 (토) 오후 2:05, or Sat, Dec 12, 2026, 2:05 PM. */
export function longDay(date: Date): string {
  if (!korean()) return date.toLocaleString(language(), { weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const hours = date.getHours();
  return `${yearDay(date)} (${"일월화수목금토"[date.getDay()]}) ${hours < 12 ? "오전" : "오후"} ${hours % 12 || 12}:${String(date.getMinutes()).padStart(2, "0")}`;
}
