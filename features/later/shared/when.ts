import type { Repeat, When } from "./index";

const days = ["일", "월", "화", "수", "목", "금", "토"];
const english = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function hours(text: string) {
  const match = /^(오전|오후|아침|저녁)?\s*(\d{1,2})(?::(\d\d)|\s*시(?:\s*(반|\d{1,2}\s*분))?|(\d\d))?\s*(am|pm)?$/.exec(text);
  if (!match) return [];
  const [, period, number, colon, korean, digits, suffix] = match;
  const hour = +number, minute = korean === "반" ? 30 : parseInt(colon || korean || digits || "0", 10);
  if (hour > 23 || minute > 59 || (period && suffix)) return [];
  if (period || suffix) {
    if (digits) return [];
    if (hour < 1 || hour > 12) return [];
    const pm = period === "오후" || period === "저녁" || suffix === "pm";
    return [[hour % 12 + (pm ? 12 : 0), minute]];
  }
  if (!digits && !number.startsWith("0") && hour <= 12) return [[hour % 12, minute], [hour % 12 + 12, minute]];
  return [[hour, minute]];
}

/** Local times in order of likelihood. An empty search leaves suggestions to the caller. */
export function whenTyped(text: string, now: Date): When[] {
  let words = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!words || words.length > 100 || !Number.isFinite(+now)) return [];
  const delay = /^(?:(\d+) ?(시간|분)( ?반)?(?: ?(?:뒤|후))?|(?:in )?(\d+) ?(h|hours?|m|min|minutes?))$/.exec(words);
  if (delay) {
    const unit = delay[2] || delay[5];
    const minutes = unit === "분" || unit.startsWith("m");
    if (minutes && delay[3]) return [];
    const amount = Number(delay[1] || delay[4]) * (minutes ? 1 : 60) + (delay[3] ? 30 : 0);
    const at = (Math.ceil(+now / 60000) + amount) * 60000;
    return amount > 0 && Number.isFinite(+new Date(at)) ? [{ at, repeat: "once" }] : [];
  }

  let repeat: Repeat = "once";
  let offset = 0, step = 1;
  const date = /^(?:(\d{1,2})월 ?(\d{1,2})일|(\d{1,2})\/(\d{1,2})(?= |$))/.exec(words);
  const day = /^(오늘|내일|모레|today\b|tomorrow\b|매일|평일|every day\b|every weekday\b|weekdays\b)/.exec(words);
  const week = /^(매주|다음 ?주|every |next )? ?(?:([일월화수목금토])(?:요일)?|(sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)\b)/.exec(words);
  if (date) {
    words = words.slice(date[0].length).trim();
  } else if (day) {
    if (/매일|every day/.test(day[1])) repeat = "daily";
    if (/평일|weekday/.test(day[1])) repeat = "weekdays";
    if (/내일|tomorrow/.test(day[1])) offset = 1;
    if (day[1] === "모레") offset = 2;
    words = words.slice(day[0].length).trim();
  } else if (week) {
    if (week[1] === "매주" || week[1] === "every ") repeat = "weekly";
    const weekday = week[2] ? days.indexOf(week[2]) : english.indexOf(week[3].slice(0, 3));
    const today = now.getDay();
    offset = week[1] && /다음|next/.test(week[1])
      ? 7 - (today + 6) % 7 + (weekday + 6) % 7
      : (weekday - today + 7) % 7;
    step = 7;
    words = words.slice(week[0].length).trim();
  }

  if (!words || words === "아침") words = "9am";
  if (words === "저녁") words = "6pm";
  const choices: When[] = [];
  for (const [hour, minute] of hours(words)) {
    // February 29 can be eight years away across a century.
    const month = date ? Number(date[1] || date[3]) - 1 : now.getMonth();
    for (let i = 0; i < 9; i++) {
      const dayOfMonth = date ? Number(date[2] || date[4]) : now.getDate() + offset + step * i;
      const time = new Date(now.getFullYear() + (date ? i : 0), month, dayOfMonth, hour, minute);
      // Date normalizes invalid dates and nonexistent local clock times.
      if (date && (time.getMonth() !== month || time.getDate() !== dayOfMonth)) continue;
      if (time.getHours() !== hour || time.getMinutes() !== minute || time <= now) continue;
      if (repeat === "weekdays" && (time.getDay() === 0 || time.getDay() === 6)) continue;
      choices.push({ at: +time, repeat });
      break;
    }
  }
  return choices.sort((a, b) => a.at - b.at);
}

/** The first time of what is repeated: the day it was chosen for only counts for one that is sent every week. */
export function firstOf({ at, repeat }: When, now: number): number {
  const date = new Date(at), step = repeat === "weekly" ? 7 : 1, days = (count: number) => date.setDate(date.getDate() + count);
  if (repeat === "once") return at;
  while (date.getTime() > now) days(-step);
  do days(step); while (date.getTime() <= now || repeat === "weekdays" && date.getDay() % 6 === 0);
  return date.getTime();
}

/** Five fields in the local time zone. The caller limits one-off schedules to one run. */
export function cronOf({ at, repeat }: When): string {
  const date = new Date(at);
  const fields = {
    once: date.getDate() + " " + (date.getMonth() + 1) + " *",
    daily: "* * *",
    weekdays: "* * 1-5",
    weekly: "* * " + date.getDay(),
  };
  return date.getMinutes() + " " + date.getHours() + " " + fields[repeat];
}
