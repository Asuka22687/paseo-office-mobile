/** A table in a message: how it was written, what its cells say in Markdown (the first row is its head), and how its columns stand. */
export interface Table { text: string; rows: string[][]; aligns: string[] }

const RULE = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$/;
/** What a table cannot begin or go on with: a quote, a heading, code or a list. */
const OTHER = /^(?:\s|>|#{1,6}\s|```|~~~|[-*+]\s|\d+[.)]\s)/;

function cellsOf(line: string): string[] {
  const cells = [""], text = line.trim().replace(/^\|/, "");
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "|") cells.push("");
    // Only that of a line itself is not for the cell to read.
    else if (text[i] === "\\" && i + 1 < text.length) cells[cells.length - 1] += text[++i] === "|" ? "|" : "\\" + text[i];
    else cells[cells.length - 1] += text[i];
  }
  if (cells.length > 1 && !cells[cells.length - 1].trim()) cells.pop();
  return cells.map(cell => cell.trim());
}

/** A message cut before and after each of its tables. One in a quote or a list stays in the text around it, as does all that Paseo draws as no table. */
export function partsOf(text: string): (string | Table)[] {
  const lines = text.split("\n"), parts: (string | Table)[] = [], known = text.match(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S.*$/gm);
  // Links that are written apart from their addresses find them only in the same piece.
  const add = (from: number, to: number) => { const piece = lines.slice(from, to).join("\n"); return known && piece.trim() ? piece + "\n\n" + known.join("\n") : piece; };
  let from = 0, fence = "";
  for (let i = 0; i < lines.length; i++) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i])?.[1] ?? "";
    if (fence) { if (mark.startsWith(fence) && lines[i].trim() === mark) fence = ""; continue; }
    if (mark) { fence = mark; continue; }
    const rule = lines[i + 1]?.trim() ?? "", before = i ? lines[i - 1].trim() : "";
    if (!lines[i].includes("|") || !rule.includes("|") || !RULE.test(rule) || OTHER.test(lines[i]) || before && !/^(?:#{1,6}\s|```|~~~)/.test(before)) continue;
    const head = cellsOf(lines[i]), aligns = cellsOf(rule).map(cell => cell.endsWith(":") ? cell.startsWith(":") ? "center" : "right" : "left");
    if (head.length !== aligns.length) continue;
    let end = i + 2;
    while (end < lines.length && lines[end].includes("|") && !OTHER.test(lines[end])) end++;
    const piece = add(from, i);
    if (piece.trim()) parts.push(piece);
    parts.push({ text: add(i, end), aligns, rows: [head, ...lines.slice(i + 2, end).map(line => { const cells = cellsOf(line); return head.map((_, at) => cells[at] ?? ""); })] });
    from = end; i = end - 1;
  }
  const rest = add(from, lines.length);
  if (rest.trim() || !parts.length) parts.push(rest);
  return parts;
}
export const hasTable = (text: string) => /-[ \t:]*\||\|[ \t:]*-/.test(text) && partsOf(text).some(part => typeof part !== "string");

const escaped = (text: string) => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").replace(/&(?!#?\w{1,31};)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** What a cell says, as HTML. All it was written with that is no Markdown stays text. */
function htmlOf(cell: string): string {
  // No cell that somebody wrote is that long, and the patterns below would take seconds.
  if (cell.length > 4000) return escaped(cell);
  const kept: string[] = [], keep = (html: string) => `\uE000${kept.push(html) - 1}\uE001`;
  let html = escaped(cell.replace(/[\uE000\uE001]/g, "").replace(/(`+)(.*?[^`])\1(?!`)|\\([!-/:-@[-`{-~])|<br\s*\/?>|<(https?:[^\s<>]+)>/gi, (_, ticks?: string, code?: string, sign?: string, address?: string) =>
    ticks ? keep(`<code>${escaped(code!.trim())}</code>`) : sign ? keep(escaped(sign)) : address ? keep(escaped(address)) : keep("<br>")));
  html = html.replace(/(!?)\[([^\]]*)\]\((?:&lt;(.*?)&gt;|([^\s()]*(?:\([^\s()]*\)[^\s()]*)*))(?:\s[^)]*)?\)/g, (_, picture: string, label: string, held?: string, bare?: string) => {
    const address = held ?? bare ?? "";
    // An address of the PC says nothing where the table goes.
    return !picture && /^https?:/i.test(address) ? keep(`<a href="${address}">`) + label + keep("</a>") : label;
  });
  html = html.replace(/(\*\*|__)(?=\S)(.*?\S)\1/g, "<b>$2</b>").replace(/~~(?=\S)(.*?\S)~~/g, "<s>$1</s>")
    .replace(/(^|[^\w*])\*(?=[^\s*])(.*?[^\s*])\*(?![\w*])/g, "$1<i>$2</i>").replace(/(^|[^\w])_(?=[^\s_])(.*?[^\s_])_(?!\w)/g, "$1<i>$2</i>");
  // One that was kept can hold another, as code in the words of a link does not, but an address with a sign in it does.
  const back = (text: string): string => text.replace(/\uE000(\d+)\uE001/g, (_, at: string) => back(kept[+at]));
  return back(html);
}
const SIGNS: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", "#39": "'" };
const wordsOf = (html: string) => html.replace(/<br>/g, "\n").replace(/<\/?(?:a|b|i|s|code)\b[^>]*>/g, "").replace(/&(#?\w+);/g, (sign, name: string) => SIGNS[name] ?? sign);

/** The table as text with tabs, as Excel puts it on the clipboard. */
export const tabbed = ({ rows }: Table) => rows.map(row => row.map(cell => wordsOf(htmlOf(cell))).map(cell => /^"|[\t\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell).join("\t")).join("\n");

/** What Excel may read as a number or a date. Of all else it would make its own: a date of 1-2, 12 of 0012, and something to reckon of what begins with =. */
const COUNTED = /^(?:[-+]?(?:0|[1-9]\d{0,2}(?:,\d{3}){1,4}|[1-9]\d{0,14})(?:\.\d{1,10})?%?|\d{4}-\d\d-\d\d)$/;
/** The table as HTML. `pasted`: for Excel, Word and Outlook, which get its lines with it and keep every cell as it is written. */
export function tableHtml({ rows, aligns }: Table, pasted = false): string {
  const row = (cells: string[], tag: string) => `<tr>${cells.map((cell, at) => {
    const html = htmlOf(cell), text = pasted && !COUNTED.test(wordsOf(html)) ? ";mso-number-format:'\\@'" : "";
    return `<${tag} style="text-align:${aligns[at]}${text}">${pasted ? html.replace(/<br>/g, `<br style="mso-data-placement:same-cell">`) : html}</${tag}>`;
  }).join("")}</tr>`;
  const [head, ...body] = rows;
  return `<table${pasted ? ` border="1" style="border-collapse:collapse"` : ""}><thead>${row(head, "th")}</thead><tbody>${body.map(cells => row(cells, "td")).join("")}</tbody></table>`;
}
