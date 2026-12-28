// The small parts of a workbook, whose XML is read as text. Cells are read from the bytes (rows.ts).

/**
 * XML the way Excel writes it. Others give every tag a prefix, leave comments, put text into CDATA, values into single quotes or spaces around the `=`.
 * Excel reads that as well. It is put right once and for all here, so that what reads millions of cells byte by byte need not know of it.
 */
export function asExcel(xml: Buffer): Buffer {
  // Whoever writes tags in a way of its own does so from the beginning. A comment or CDATA may be anywhere, and how they end is found soonest: "<" and "!" are everywhere.
  const head = xml.toString("latin1", 0, 4000), [, prefix] = /<(\w+):(?:workbook|worksheet|styleSheet|sst|table)\b/.exec(head) ?? [], loose = /<\w[^>]*(?:\s=|=[\s'])/.test(head), marked = xml.includes("-->") || xml.includes("]]>");
  if (!prefix && !loose && !marked) return xml;
  let text = xml.toString();
  // What never ends goes to the end of the file. A damaged one may have thousands, and looking for the end of each would take hours.
  if (marked) text = text.replace(/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)/g, (_, inner = "") => inner.replace(/[&<>]/g, (sign: string) => `&#${sign.charCodeAt(0)};`));
  if (prefix) text = text.replaceAll(`<${prefix}:`, "<").replaceAll(`</${prefix}:`, "</");
  if (loose) text = text.replace(/<\w(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^>"'])*/g, tag => tag.replace(/(?<!\s)\s*=\s*(?:("[^"]*")|'([^']*)')/g, (_, double?: string, single?: string) => "=" + (double ?? `"${single!.replaceAll('"', "&quot;")}"`)));
  return Buffer.from(text);
}

const NAMED = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" } as Record<string, string>;
/** Some programs write every Korean letter as a number, millions in a sheet, so this is not left to an expression. */
export function unescapeXml(text: string): string {
  if (text.includes("\r")) text = text.replace(/\r\n?/g, "\n");
  let out = "", from = 0;
  for (let at = text.indexOf("&"); at >= 0; ) {
    let known: string | undefined, i = at + 1;
    if (text[i] === "#") {
      const base = (text.charCodeAt(++i) | 32) === 120 ? 16 : 10, first = base === 16 ? ++i : i;
      let code = 0;
      for (;; i++) {
        const letter = text.charCodeAt(i) | 32, digit = letter > 96 ? letter - 87 : letter < 58 ? letter - 48 : base;
        if (digit < 0 || digit >= base) break;
        code = code * base + digit;
      }
      if (i > first && text[i] === ";") known = code < 0x10000 ? String.fromCharCode(code) : String.fromCodePoint(Math.min(0x10ffff, code));
    } else {
      i = text.indexOf(";", i);
      if (i < 0) break;
      known = NAMED[text.slice(at + 1, i)];
    }
    if (known === undefined) { at = text.indexOf("&", at + 1); continue; }
    out += text.slice(from, at) + known;
    from = i + 1;
    at = text[from] === "&" ? from : text.indexOf("&", from);
  }
  return from ? out + text.slice(from) : text;
}

export type Attributes = Partial<Record<string, string>>;
export const NONE: Attributes = {};
/** Those of a tag, by the names behind their prefix. */
export function attributes(tag: string): Attributes {
  const found: Attributes = {};
  for (const [, name, double, single] of tag.matchAll(/(?:[\w.-]+:)?([\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) found[name] = unescapeXml(double ?? single);
  return found;
}
/** Every `name` in the XML, which must not hold another one: its attributes, and what is in it. */
export function* elements(xml: string, name: string): Generator<Attributes & { inner: string }> {
  const tag = `(?:[\\w.-]+:)?(?:${name})`, open = new RegExp(`<${tag}(?=[\\s/>])`, "g"), rest = /(?:"[^"]*"|'[^']*'|[^>"']+)*/y, close = new RegExp(`</${tag}>`, "g");
  // A damaged file may have thousands that never end. Looking for the end of each would take hours.
  for (let endless = false; open.exec(xml); ) {
    const from = rest.lastIndex = open.lastIndex, about = rest.exec(xml)![0], at = close.lastIndex = open.lastIndex = from + about.length + 1;
    if (xml[at - 1] !== ">") return;
    if (about.endsWith("/")) { yield { ...attributes(about), inner: "" }; continue; }
    const end = endless ? null : close.exec(xml);
    if (!end) { endless = true; continue; }
    open.lastIndex = close.lastIndex;
    yield { ...attributes(about), inner: xml.slice(at, end.index) };
  }
}
export const element = (xml: string, name: string) => elements(xml, name).next().value as Attributes & { inner: string } | undefined;

/** Without the spaces and breaks at its ends, which only count where `xml:space="preserve"` stands. */
export function trimmed(text: string): string {
  let from = 0, to = text.length;
  while (from < to && text.charCodeAt(from) <= 32) from++;
  while (from < to && text.charCodeAt(to - 1) <= 32) to--;
  return text.slice(from, to);
}
/** The text of `<si>` and `<is>`: its runs one after another, without the reading aids of Japanese. With `kept`, all of its spaces count. */
export function plainText(xml: string, kept = false): string {
  if (xml.includes("<rPh")) xml = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  kept ||= /<(?:si|is)\s[^>]*xml:space=["']preserve["']/.test(xml);
  const read = (part: string, keep: boolean) => {
    let text = "";
    for (const [, about, run] of part.matchAll(/<t(\s[^>]*)?>([^<]*)/g)) {
      const chunk = unescapeXml(run);
      text += keep || about?.includes("preserve") ? chunk : trimmed(chunk);
    }
    return text;
  };
  const text = /<r(?:\s|>)/.test(xml)
    ? [...xml.matchAll(/<r(\s[^>]*)?>([\s\S]*?)<\/r>/g)].map(([, about, inner]) => read(inner, kept || !!about?.includes("preserve"))).join("")
    : read(xml, kept);
  return fromExcel(text);
}
/** Excel writes what XML cannot hold as `_x000D_`. */
export const fromExcel = (text: string) => text.includes("_x") ? text.replace(/_x([0-9A-F]{4})_/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16))) : text;
