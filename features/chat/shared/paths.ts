/**
 * Finds file and folder paths in what an AI wrote and turns them into Markdown links. Nothing here asks
 * the AI, so it costs no tokens. Paseo links paths itself, but gives up on names with spaces, on `₩`
 * (what a Korean keyboard and font make of `\`) and on shortened paths such as `~에피소드\대본`.
 */

/** One place in the text that names a file or folder. */
export interface Found {
  start: number;
  /** Where the link may end and the path it then has, longest first. Only a PC knows which one exists. */
  options: { end: number; path: string }[];
  /** The option to use when none is known to exist. */
  likely: number;
  /** A whole path from a drive or server with nothing left out. It becomes a link even when the PC does not know it. */
  whole: boolean;
  how: "code" | "text" | "link" | "line";
  /** For a Markdown link that is there already: the text it shows. */
  label?: string;
  /** Names a line in the file. */
  line?: number;
  /** The lines that open and close a code block of nothing but paths, at its first and its last one. */
  open?: Span; close?: Span;
}
interface Span { start: number; end: number }
export interface Place { path: string; directory: boolean }

/** The most paths one message has links for, the most readings of one path, and what is too long to be one. */
const MOST = 25, READINGS = 8, TOO_LONG = 600;
export const locateLimit = MOST * READINGS;

/** Two drives said together, as in `C:/D: 드라이브`, are no path. */
const SIGN = /[\\/₩￦]/, DRIVE = /^[A-Za-z]:[\\/₩￦](?![A-Za-z]:)/, SERVER = /^[\\₩￦]{2,}[^\\/₩￦\s.?*][^\\/₩￦\s?*]*[\\/₩￦]+[^\\/₩￦]/;
/** How a shortened path begins, or what stands for the folders left out in the middle. */
const MARK = /^(?:~|…|⋯|\.{3,})/, GAP = /^(?:~|…|⋯|\.{3,})$/;
/** The folder at hand, and the one above it. */
const HERE = /^\.\.?$/;
/** Letters and digits of any language. Older engines on phones do not know `\p{L}`. */
const WORD = /[A-Za-z0-9\u00c0-\u024f\u0370-\u1fff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7a3]/;
const HANGUL = /[가-힣]/, ILLEGAL = /[<>"|?*`\0-\x1f]/, TAIL = /[.,:;!?)\]}」』”’'·…]+$/;
const EXTENSION = /\.(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{1,8}(?![A-Za-z0-9_])/g;
/** What a name such as `a.tar.gz` or `app.log.1` has behind the first. */
const MORE = /^(?:\.[A-Za-z0-9]{1,8}(?![A-Za-z0-9_]))*/;
const ENDS_WITH_EXTENSION = /[^\\/₩￦]\.(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{1,8}$/;
/** What Korean puts right behind a name. */
const PARTICLE = /(?:에서는|에서|에는|에도|에|으로|로|을|를|은|는|이|가|의|와|과|도|까지|부터|입니다|이며|이고)$/;

/** With `/` between the names, as the app writes every path. */
export function slashed(path: string): string {
  const plain = path.trim().replace(/[\\₩￦]/g, "/");
  return (plain.startsWith("//") ? "/" : "") + plain.replace(/\/{2,}/g, "/");
}
export const isDrivePath = (path: string) => /^[A-Za-z]:\//.test(path);
export const isSharePath = (path: string) => /^\/\/[^/]/.test(path);
/** The names of a shortened path. `gap` stands for folders that were left out. */
export const isGap = (name: string) => GAP.test(name);
const hasGap = (path: string) => slashed(path).split("/").some(isGap);
export const withoutMark = (path: string) => path.replace(MARK, "").replace(/^\/+/, "");

/** Splits `파일.md:12`, `파일.md#L12` and a compiler's `파일.cs(12,5)` into the path and the line. */
export function lineOf(path: string): { path: string; line?: number } {
  const match = /^(.*[^:\d\\/₩￦]\d*)(?::(\d+)(?:[-:]\d+)*|#L(\d+)(?:-L?\d+)?)$/.exec(path) ?? /^(.*[^\\/₩￦]\.[A-Za-z][A-Za-z0-9]{0,7})\((\d+)(?:,\s?\d+)*\)$/.exec(path);
  return match ? { path: match[1], line: Number(match[2] ?? match[3]) } : { path };
}

/** What a piece of text that is all path names, or null. `loose` also takes names without any sign of being a path. */
function pathIn(written: string, loose: boolean): { path: string; whole: boolean; line?: number } | null {
  if (written.length > TOO_LONG) return null;
  // What is said of a file behind its name, as in `흐름.md (12번째 줄)`, is no part of it.
  const { path, line } = lineOf(written.trim().replace(/^(["'])(.*)\1$/, "$2").replace(/(\.[A-Za-z0-9]{1,8})\s+\([^()\\/₩￦]*\)$/, "$1"));
  if (!path || path.length > 500 || ILLEGAL.test(path) || path.includes("://")) return null;
  const drive = DRIVE.test(path);
  if (drive || SERVER.test(path)) {
    // More than a path: a command with options, or a second path.
    if (/:/.test(path.slice(drive ? 2 : 0)) || /\.\w{1,4}\s+[-/]/.test(path)) return null;
    return { path: slashed(path), whole: !hasGap(path), line };
  }
  const mark = MARK.test(path), plain = slashed(path.replace(MARK, "")), names = plain.split("/").filter(Boolean);
  if (path.includes(":") || !names.length || !names.some(name => WORD.test(name)) || names.some(name => !WORD.test(name) && !isGap(name) && !HERE.test(name)) || /[$^={}]|&&/.test(path)) return null;
  const back = /[\\₩￦]/.test(path), hangul = HANGUL.test(path), file = ENDS_WITH_EXTENSION.test(path);
  if (!mark && names.length < 2) return null;
  // `~50`, `~3시` and `...` before a word are not paths.
  if (mark && names.length < 2 && !file && !/^(?:~|…|⋯|\.{3,})[\\/₩￦]/.test(path)) return null;
  // `\n`, `₩5,000`, `3₩/개`
  if (!mark && (/^[\\/₩￦]/.test(path) && !hangul || !HERE.test(names[0]) && !/[^\d.,\s]/.test(names[0]))) return null;
  if (!mark && !back) {
    // Paseo links these itself, but for names with spaces and Korean folders.
    if (!loose || !(hangul || /\s/.test(path) && file) || /\s-|[()].*\//.test(path)) return null;
  } else if (!loose && !mark && !hangul && !file) return null;
  if (mark && !back && !hangul && !/\s/.test(path) && path.startsWith("~/")) return null;
  return { path: (mark ? "~/" : "") + plain.replace(/^\/+/, ""), whole: false, line };
}

/** What says of an ending whether a viewer of this plugin opens it. */
type Ours = (path: string) => boolean;
/** The name of a file, perhaps with folders before it, that Paseo makes no link of. */
function nameIn(written: string, ours: Ours): { path: string; whole: false; line?: number } | null {
  const { path, line } = lineOf(written.trim());
  return path.length <= 200 && ENDS_WITH_EXTENSION.test(path) && !ILLEGAL.test(path) && !/[:$={}&]/.test(path) && ours(path) ? { path: slashed(path), whole: false, line } : null;
}
/** Whether a text may hold such a name. */
export const namesOurs = (text: string, ours: Ours) => (text.match(EXTENSION) ?? []).some(ending => ours("a" + ending));

/** The readings of `body`, which begins with a drive or server and goes on to the end of the line. */
function readings(body: string): { ends: number[]; likely: number } {
  const ends = new Set<number>();
  let likely = 0;
  const add = (end: number) => {
    const text = body.slice(0, end), short = text.replace(TAIL, ""), bare = short.replace(PARTICLE, "").trimEnd();
    if (short.length <= 3) return 0;
    ends.add(short.length);
    if (bare.length > 3 && !/[\\/₩￦]$/.test(bare) && !ENDS_WITH_EXTENSION.test(short)) ends.add(bare.length);
    return short.length;
  };
  const last = Math.max(...[..."\\/₩￦"].map(sign => body.lastIndexOf(sign)));
  // After each extension that ends a name.
  for (const match of body.matchAll(EXTENSION)) {
    const first = match.index + match[0].length, end = first + MORE.exec(body.slice(first))![0].length;
    if (match.index === 0 || SIGN.test(body[match.index - 1])) continue;
    if (!SIGN.test(body[first] ?? "")) ends.add(first);
    if (SIGN.test(body[end] ?? "")) continue;
    ends.add(end);
    // The first one is where the path ends, unless a folder is called something like `v1.b 최종`.
    likely ||= end;
  }
  // After each word of the last name, for folders and files without an extension.
  const words = body.slice(last + 1);
  let count = 0;
  for (const match of words.matchAll(/\S+/g)) {
    if (++count > 5) break;
    const end = add(last + 1 + match.index + match[0].length);
    // Only the drive itself, as in `로컬 디스크 (C:\\) 정리`.
    if (count === 1 && !(likely ||= end)) break;
  }
  if (!words.trim()) likely ||= add(last + 1);
  return { ends: [...ends].sort((a, b) => b - a), likely };
}

/** Every path in a Markdown text, and every name of a file with a viewer. Existing links, web addresses and code blocks other than plain lists of paths are left alone. */
export function findPaths(text: string, ours: Ours = () => false): Found[] {
  const found: Found[] = [];
  let at = 0, fence = "", opened: Span | undefined, block: Found[] | null = null, blank = true, list = false, code = false;
  for (const line of text.split("\n")) {
    const start = at;
    at += line.length + 1;
    if (found.length >= MOST) break;
    const mark = /^\s*(?:>\s*)*(`{3,}|~{3,})([^]*)$/.exec(line);
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) {
        if (block?.length && found.length + block.length <= MOST) {
          block[0].open = opened;
          block[block.length - 1].close = { start, end: start + line.length };
          found.push(...block);
        }
        fence = "";
      } else if (block && line.trim()) {
        const path = pathIn(line, false), from = start + line.length - line.trimStart().length;
        block = path?.whole && block.length < 10
          ? [...block, { start: from, options: [{ end: start + line.trimEnd().length, path: path.path }], likely: 0, whole: true, how: "line", line: path.line }] : null;
      }
      continue;
    }
    if (mark && !(mark[1][0] === "`" && mark[2].includes("`"))) { fence = mark[1]; opened = { start, end: start + line.length }; block = []; continue; }
    // Lines set in by four spaces are code as well, but for those of a list.
    if (!line.trim()) { blank = true; continue; }
    if (/^\s*(?:[-*+]|\d+[.)])\s/.test(line)) list = true;
    else if (/^\S/.test(line) && blank) list = false;
    code = !list && /^(?: {4}|\t)/.test(line) && (blank || code);
    blank = false;
    // Most lines hold nothing that a path could begin with.
    if (!code && (SIGN.test(line) || namesOurs(line, ours))) inLine(line, start, found, ours);
  }
  return found.slice(0, MOST);
}

/** Each part can end in one way only. With the spaces around the address as parts of their own, a thousand of them took half a second. */
const LINK = /^(!?)\[((?:\\.|[^[\]\\]|\[[^\]]*\])*)\]\(((?:[^()]|\([^()]*\))+)\)/;
function inLine(line: string, offset: number, found: Found[], ours: Ours) {
  let from = 0;
  const flush = (to: number, next: number) => { if (to > from) inText(line.slice(from, to), offset + from, found, ours); from = next; };
  const special = /[`[!<]|(?:https?|ftp|file|mailto):/gi, lastLink = line.lastIndexOf("](");
  for (let i = 0; i < line.length;) {
    special.lastIndex = i;
    const next = special.exec(line);
    if (!next) break;
    i = next.index;
    const rest = line.slice(i), link = i < lastLink && (rest[0] === "[" || rest[0] === "!") && LINK.exec(rest.slice(0, 3000));
    if (link) {
      flush(i, i + link[0].length);
      let target = link[3].trim().replace(/^<(.*)>$/, "$1");
      try { target = decodeURIComponent(target); } catch { /* It has a plain `%`. */ }
      const path = !link[1] && !/"/.test(target) ? pathIn(target, true) : null;
      if (path) found.push({ start: offset + i, options: [{ end: offset + i + link[0].length, path: path.path }], likely: 0, whole: path.whole, how: "link", label: link[2], line: path.line });
      i += link[0].length;
    } else if (rest[0] === "`") {
      const ticks = /^`+/.exec(rest)![0], close = closing(rest, ticks);
      if (close < 0) { i += ticks.length; continue; }
      const end = i + close + ticks.length, inner = rest.slice(ticks.length, close), path = pathIn(inner, true) ?? nameIn(inner, ours);
      flush(i, end);
      if (path) found.push({ start: offset + i, options: [{ end: offset + end, path: path.path }], likely: 0, whole: path.whole, how: "code", line: path.line });
      i = end;
    } else if (/^(?:https?|ftp|file|mailto):/i.test(rest) || /^<(?![A-Za-z]:[\\/₩￦])[^<>]*>/.test(rest)) {
      const skip = /^(?:<[^<>]*>|\S+)/.exec(rest)![0].length;
      flush(i, i + skip);
      i += skip;
    } else i++;
  }
  flush(line.length, line.length);
}
function closing(rest: string, ticks: string): number {
  for (const match of rest.slice(ticks.length).matchAll(/`+/g)) if (match[0].length === ticks.length) return ticks.length + match.index;
  return -1;
}

function inText(text: string, offset: number, found: Found[], ours: Ours) {
  const words = /[^\s<>"'`|?*()[\]{}「」『』“”‘’,;]+/g;
  for (let match; (match = words.exec(text));) {
    const word = match[0];
    const i = match.index;
    if (!SIGN.test(word)) {
      const last = [...word.matchAll(EXTENSION)].pop(), name = last && nameIn(word.slice(0, last.index + last[0].length), ours);
      if (name) found.push({ start: offset + i, options: [{ end: offset + i + name.path.length, path: name.path }], likely: 0, whole: false, how: "text" });
      continue;
    }
    let body = text.slice(i, i + 500);
    if (!/[A-Za-z0-9_\\/₩￦.~-]/.test(text[i - 1] ?? "") && (DRIVE.test(body) || SERVER.test(body))) {
      const stop = body.slice(2).search(/[<>"|?*\0-\x1f]|(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/₩￦]|:\/\//);
      if (stop >= 0) body = body.slice(0, stop + 2);
      // Half of an emoji, as before the hand in `C:\old👉D:\new`, is in no address.
      body = body.replace(/[\ud800-\udbff]$/, "");
      // No name begins with a space, and none has a colon. The number of a line may follow one.
      const space = /[\\/₩￦](?=\s)/.exec(body.slice(2));
      if (space) body = body.slice(0, space.index + 3);
      const colon = body.indexOf(":", 2), number = colon > 0 && /^:(\d+)/.exec(body.slice(colon))?.[1];
      if (colon > 0) body = body.slice(0, colon);
      const { ends, likely } = readings(body);
      if (ends.length) {
        const options = ends.slice(0, READINGS - 1);
        if (!options.includes(likely)) options.push(likely);
        found.push({ start: offset + i, options: options.map(end => ({ end: offset + i + end, path: slashed(body.slice(0, end)) })),
          likely: options.indexOf(likely), whole: !hasGap(body), how: "text", line: number && likely === colon ? Number(number) : undefined });
        // What a longer reading holds may still be a path of its own when the likely one is taken.
        words.lastIndex = i + likely;
        continue;
      }
    }
    if (!DRIVE.test(word) && word.length <= TOO_LONG) {
      const short = word.replace(TAIL, ""), bare = short.replace(PARTICLE, "");
      const options = [short, ...(bare !== short && !ENDS_WITH_EXTENSION.test(short) ? [bare] : [])].flatMap(part => {
        const path = pathIn(part, false);
        return path && !path.whole ? [{ end: offset + i + part.length, path: path.path }] : [];
      });
      // `흐름.md에`
      const named = [...short.matchAll(EXTENSION)].pop(), cut = named && short.slice(0, named.index + named[0].length);
      const file = cut && cut !== short ? pathIn(cut, false) : null;
      if (file && !file.whole) options.push({ end: offset + i + cut!.length, path: file.path });
      if (options.length) found.push({ start: offset + i, options, likely: 0, whole: false, how: "text" });
    }
    // A drive may follow a Korean word or a bracket without a space.
    const inner = word.slice(1).search(/[A-Za-z]:[\\/₩￦]/);
    if (inner >= 0) words.lastIndex = i + inner + 1;
  }
}

/** The folder that stands for file servers in a link: Paseo drops the server's name from `//server/share`. */
const SHARE = "N:/~share/";
const encode = (path: string) => path.split("/").map((name, i) => i ? encodeURIComponent(name) : name).join("/");
/** The address of a link to `path`, which Paseo reads back as a whole path and the line in it. */
export function linkTo({ path, directory, line }: Linked): string {
  const drive = isSharePath(path) ? SHARE + path.slice(2) : path;
  return encode(drive.replace(/\/+$/, "")) + (directory || /^[A-Za-z]:\/?$/.test(drive) ? "/" : line ? "#L" + line : "");
}
/** The path that Paseo read from the address of a link. */
export function linkedPath(path: string): string {
  const plain = slashed(path), share = plain.toLowerCase().startsWith(SHARE.toLowerCase()) ? "//" + plain.slice(SHARE.length) : plain;
  return /^[A-Za-z]:\/$/.test(share) ? share : share.replace(/\/+$/, "");
}
export const keyOf = (path: string) => linkedPath(path).normalize("NFC").toLowerCase();

export interface Linked extends Partial<Place> { path: string; line?: number }
/** What each path leads to: the first reading the PC knows, else the likely one of a whole path. */
export function choose(found: Found, known: (path: string) => Place | null | undefined): { end: number; to: Linked } | null {
  for (const { end, path } of found.options) {
    const place = known(path);
    if (place) return { end, to: { ...place, line: found.line } };
  }
  if (!found.whole) return null;
  const { end, path } = found.options[found.likely];
  return { end, to: { path, line: found.line } };
}

/** The text with links in it, and where each of them leads by `keyOf` its address. */
export function linkPaths(text: string, found: Found[], known: (path: string) => Place | null | undefined): { text: string; links: Map<string, Linked> } {
  const links = new Map<string, Linked>();
  let out = "", at = 0;
  // Links do not work in a code block, so the lines around one that only held paths go away.
  const cut = (span?: Span) => { if (span) { out += text.slice(at, span.start); at = span.end; } };
  for (const one of found) {
    const chosen = choose(one, known);
    if (!chosen || one.start < at) continue;
    const written = text.slice(one.start, chosen.end);
    const label = one.how === "link" ? one.label! : one.how === "code" ? written : one.how === "line" ? "`" + written + "`" : written.replace(/[\\`*_[\]~<>#|]/g, "\\$&");
    cut(one.open);
    out += text.slice(at, one.start) + "[" + label + "](<" + linkTo(chosen.to) + ">)";
    at = chosen.end;
    links.set(keyOf(chosen.to.path), chosen.to);
    cut(one.close);
  }
  return { text: out + text.slice(at), links };
}

/** Whether Paseo makes the same link itself: a plain path to a file that it can show. */
export function paseoCan(text: string, found: Found, ours: (path: string) => boolean): boolean {
  const { path, end } = found.options[found.likely];
  if (!found.whole || found.how === "line" || !isDrivePath(path) || !ENDS_WITH_EXTENSION.test(path) || ours(path)) return false;
  const written = text.slice(found.start, end);
  return !/[\s₩￦]/.test(found.how === "link" ? path : written) && (found.how !== "text" || !HANGUL.test(text[end] ?? ""));
}
const after = (text: string, sign: string | RegExp, wanted: RegExp) => text.split(sign).slice(1).some(part => wanted.test(part));
/** Whether there is a name that Paseo makes a link of, in code or because its ending is that of a country's web addresses as well, but looks for only below the folder of the chat. */
export const namesFile = (text: string) => /`(?![A-Za-z]+:[\\/])[^`\n]*[^`\n\s.]\.[A-Za-z][A-Za-z0-9]{0,9}(?::\d+(?:-\d+)?)?`/.test(text) || /(?:^|[\s(「"'*])[\w-]+\.(?:md|py|sh|rs)(?!\w)/.test(text);
/** A quick look, as this runs for every message. Each part is read once, so that no text can make it slow. */
export const mayHavePaths = (text: string) => /[\\₩￦]|[A-Za-z]:\//.test(text) || text.includes("/") &&
  (after(text, /~|…|\.{3}/, /^[^\s/]*\//) || after(text, "`", /^(?=[^\n]*\/)[^\n]*[가-힣 \t]/) || after(text, "](", /^[^)\n]*\//));
