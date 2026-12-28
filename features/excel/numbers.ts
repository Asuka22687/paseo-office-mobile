// What a text is as a number, and a number as a text, for Excel. The app and the PC go by the same, as with format.ts.

/** A day and a time, a time or a stretch of time, `2026-12-23T09:30:00` or `PT9H30M`, as the number of days since 1899-12-30, or since 1904. */
export function serialOf(text: string, late = false): number {
  const [found, year, month, date, h1, m1, s1, h2, m2, s2] = /^(?:(?:(\d+)-(\d+)-(\d+))?T?(?:(\d+):(\d+)(?::([\d.]+))?)?Z?|PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)$/.exec(text) ?? [];
  if (!found) return Number(text);
  let days = 0;
  if (year !== undefined) {
    const y = Number(year), m = Number(month), d = Number(date);
    if (!late && y === 1900 && m === 2 && d === 29) days = 60;
    else {
      const stamp = Date.UTC(y, m - 1, d), check = new Date(stamp);
      if (check.getUTCFullYear() !== y || check.getUTCMonth() + 1 !== m || check.getUTCDate() !== d) return Number.NaN;
      days = stamp / 86_400_000 + (late ? 24_107 : 25_569);
      if (!late && days < 61) days--;
    }
  }
  return days + (Number(h1 ?? h2 ?? 0) * 3600 + Number(m1 ?? m2 ?? 0) * 60 + Number(s1 ?? s2 ?? 0)) / 86_400;
}
/** The number a text is taken for, undefined for one that is none: 1,234, 50% and 2026-12-25, not 12월 25일. */
export function numberIn(text: string): number | undefined {
  // Spaces around it do not count. A tab, a line break or a hard space makes a text of it.
  text = text.replace(/^ +| +$/g, "");
  const [, sign, whole, fraction = "", power = "", percent] = /^([-+]?)(\d{1,3}(?:,\d{3})+|\d*)(\.\d*)?(e[-+]?\d+)?(%?)$/i.exec(text) ?? [];
  const value = whole || fraction.length > 1 ? Number(sign + whole.replace(/,/g, "") + fraction + power) : Number.NaN;
  if (Number.isFinite(value)) return percent ? value / 100 : value;
  const [day, year, month, date] = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text) ?? [], serial = day ? serialOf(`${year}-${month.padStart(2, "0")}-${date.padStart(2, "0")}`) : Number.NaN;
  return serial > 0 ? serial : undefined;
}
/** A number by itself, with the 15 digits Excel has: 0.1 + 0.2 is 0.3. */
export const plain = (value: number) => { const text = String(value); return text.length < 17 && !text.includes("e") ? text : String(Number.parseFloat(value.toPrecision(15))).toUpperCase(); };
