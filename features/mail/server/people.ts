import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { MailColleague, mailPeopleRpc } from "../shared";
import { MIB } from "../../../core/server/memory";
import type { Handler } from "../../../core/server/reads";
import { t } from "../../../core/shared/words";

/**
 * The company address book as Outlook keeps it on this PC, a file per book ([MS-OXOAB] 2.9). It is read itself and Outlook
 * is not asked: it has no question for the people a few letters may mean, and a letter must not wait behind a mail being opened.
 */
const BOOKS = () => join(process.env.LOCALAPPDATA ?? "", "Microsoft", "Outlook", "Offline Address Books");
const KEEP_MS = 10 * 60_000, PART_MS = 60_000, OLD_MS = 14 * 86_400_000, MOST = 40;
const ID = { name: 0x3001, address: 0x39fe, title: 0x3a17, department: 0x3a18, office: 0x3a19, kind: 0x0ffe, printable: 0x39ff, others: 0x800f };
const GROUP = 8, NOBODY = 5;

interface Field { id: number; type: number; /** Outlook looks for people by it. */ sought: boolean }
interface Person extends MailColleague { /** Every word that means this person, each between spaces, those of the name first. So are the addresses, their own first. */ words: string; addresses: string }

const wordsOf = (text: string) => text.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** After a head of 12 bytes the file is one block after another, each beginning with its own size. */
async function* blocks(file: string) {
  let rest: Buffer = Buffer.alloc(0), skip = 12;
  for await (const chunk of createReadStream(file, { highWaterMark: MIB }) as AsyncIterable<Buffer>) {
    rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    if (skip) {
      if (rest.length < skip) continue;
      if (rest.readUInt32LE(0) !== 32) throw new Error(t("Unsupported address book format"));
      rest = rest.subarray(skip);
      skip = 0;
    }
    let at = 0;
    while (rest.length - at >= 4) {
      const size = rest.readUInt32LE(at);
      if (size < 5 || size > 32 * MIB) throw new Error(t("Address book file is corrupted"));
      if (rest.length - at < size) break;
      yield rest.subarray(at, at + size);
      at += size;
    }
    rest = rest.subarray(at);
  }
  if (skip || rest.length) throw new Error(t("Address book file is corrupted"));
}

/** The second table of the first block: what a person can have. The first is about the book itself. */
function fieldsOf(block: Buffer): Field[] {
  if (block.length < 8) throw new Error(t("Address book file is corrupted"));
  const start = 8 + block.readUInt32LE(4) * 8;
  if (start + 4 > block.length) throw new Error(t("Address book file is corrupted"));
  const count = block.readUInt32LE(start);
  if (start + 4 + count * 8 > block.length) throw new Error(t("Address book file is corrupted"));
  return Array.from({ length: count }, (_, i) => {
    const tag = block.readUInt32LE(start + 4 + i * 8), id = tag >>> 16;
    return { id, type: tag & 0xffff, sought: id === ID.printable || id !== ID.office && (block.readUInt32LE(start + 8 + i * 8) & 1) === 1 };
  });
}

function personOf(block: Buffer, fields: Field[]): Person | undefined {
  let at = 4 + Math.ceil(fields.length / 8);
  const number = () => {
    const first = block.readUInt8(at++), size = first - 0x80;
    if (size < 0) return first;
    at += size;
    return block.readUIntLE(at - size, size);
  };
  const text = (wanted: boolean) => {
    const from = at, end = block.indexOf(0, at);
    if (end < 0) throw new RangeError();
    at = end + 1;
    return wanted ? block.toString("utf8", from, end) : "";
  };
  const has = new Map<number, string>(), words = new Set<string>(), addresses = new Set<string>();
  let kind = 0;
  fields.forEach(({ id, type, sought }, i) => {
    if (!(block[4 + (i >> 3)] & 0x80 >> (i & 7))) return;
    for (let left = type & 0x1000 ? number() : 1; left > 0; left--) {
      const plain = type & 0xfff;
      if (plain === 0x03) { const value = number(); if (id === ID.kind) kind = value; }
      else if (plain === 0x0b) at++;
      // Its size stands before it, and moves `at` as well.
      else if (plain === 0x102) { const size = number(); at += size; if (at > block.length) throw new RangeError(); }
      else if (plain === 0x1e || plain === 0x1f) {
        const value = text(sought || id === ID.address || id === ID.title || id === ID.department);
        if (id === ID.others || id === ID.address) {
          // Another address of theirs is `smtp:paul.park@…`, and may be the only place that has the English name.
          const address = /^(?:smtp:)?([^:\s]+)@\S+$/i.exec(value);
          if (address) { addresses.add(value.replace(/^smtp:/i, "").toLowerCase()); wordsOf(address[1]).forEach(word => words.add(word)); }
        } else if (sought) wordsOf(value).forEach(word => words.add(word));
        if (id !== ID.others) has.set(id, value);
      } else throw new RangeError();
    }
  });
  const address = has.get(ID.address) ?? "", name = has.get(ID.name) || address;
  if (!address.includes("@")) return;
  const all = new Set([address.toLowerCase(), ...addresses]);
  return { name, address, about: [has.get(ID.title), has.get(ID.department)].filter(Boolean).join(" · "), ...kind === GROUP && { group: true },
    words: ` ${[...new Set([...wordsOf(name), ...words])].join(" ")} `, addresses: ` ${[...all].join(" ")} ` };
}

async function readBook(file: string, people: Map<string, Person>) {
  let fields: Field[] | undefined, head = true;
  for await (const block of blocks(file)) {
    if (!fields) fields = fieldsOf(block);
    else if (head) head = false;
    else {
      let person: Person | undefined;
      // One that cannot be read is left out. The next begins where its size says.
      try { person = personOf(block, fields); } catch { continue; }
      if (person && !people.has(person.address.toLowerCase())) people.set(person.address.toLowerCase(), person);
    }
  }
  if (!fields) throw new Error(t("Address book file is corrupted"));
}

async function readBooks(): Promise<Person[] | string> {
  const root = BOOKS(), found = (await Promise.all((await readdir(root).catch(() => [])).map(async name => {
    const file = join(root, name, "udetails.oab"), info = await stat(file).catch(() => null);
    return info?.isFile() ? [{ file, changed: info.mtimeMs }] : [];
  }))).flat().sort((a, b) => b.changed - a.changed);
  if (!found.length) return t("Offline address book not found on PC. Turn on ‘Cached Exchange Mode’ in Outlook account settings.");
  const people = new Map<string, Person>();
  let failed = "";
  // Outlook renews a book every day. One left behind by an old account has people who are gone.
  for (const { file, changed } of found) if (found[0].changed - changed < OLD_MS) await readBook(file, people).catch((error: Error & { code?: string }) => { failed ||= error.code ?? error.message; });
  // Outlook may be writing it just now. What there is serves until it is read again.
  if (failed && people.size) (setTimeout(forgetPeople, PART_MS) as unknown as { unref?(): void }).unref?.();
  return people.size || !failed ? [...people.values()] : t("Couldn't read the offline address book, so name suggestions are unavailable ({0}).", failed);
}

let book: Promise<Person[] | string> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
export function forgetPeople() { clearTimeout(timer); book = undefined; }

const GA = 0xac00, LEADS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const ENDS = ["", ..."ㄱ ㄲ ㄱㅅ ㄴ ㄴㅈ ㄴㅎ ㄷ ㄹ ㄹㄱ ㄹㅁ ㄹㅂ ㄹㅅ ㄹㅌ ㄹㅍ ㄹㅎ ㅁ ㅂ ㅂㅅ ㅅ ㅆ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ".split(" ")];
/** How many vowels begin as ㅗ, ㅜ and ㅡ do, which stand before them: 우 becomes 워 and 위. */
const VOWELS: Record<number, number> = { 8: 4, 13: 4, 18: 2 };
const range = (from: number, count: number) => `[${String.fromCharCode(from)}-${String.fromCharCode(from + count - 1)}]`, begunBy = (lead: string) => range(GA + LEADS.indexOf(lead) * 588, 588);
/**
 * 김ㅁ, 김미 and 김민 are 김민수 on its way: a consonant alone stands for every syllable it begins, and the last syllable may still
 * get its end, or lose it to the next one.
 */
function onItsWay(word: string) {
  return new RegExp(" " + [...word].map((letter, i, all) => {
    const code = letter.charCodeAt(0), end = (code - GA) % 28;
    if (LEADS.includes(letter)) return begunBy(letter);
    if (i < all.length - 1 || code < GA || code > 0xd7a3) return letter;
    if (!end) return range(code, 28 * (VOWELS[(code - GA) / 28 % 21] ?? 1));
    return `(?:${letter}|${String.fromCharCode(code - end + ENDS.indexOf(ENDS[end].slice(0, -1)))}${begunBy(ENDS[end].slice(-1))})`;
  }).join(""), "u");
}

/** Those the letters may mean: who has them as a whole word, whose name begins with them, then another word of theirs, then a word on its way, then any part of one. */
export function findPeople(people: Person[], text: string): MailColleague[] {
  const asked = text.trim().toLowerCase(), words = wordsOf(asked), ways = words.map(onItsWay);
  if (!words.length) return [];
  const rank = (person: Person) => {
    // One of them may be the beginning of another: a@b.com and a@b.com.vn.
    if (asked.includes("@")) { const whole = person.addresses.indexOf(` ${asked} `); return whole >= 0 ? Math.min(whole, 1) : person.addresses.includes(" " + asked) ? 2 : NOBODY; }
    let worst = 0;
    for (let i = 0; i < words.length && worst < NOBODY; i++) {
      const word = words[i], begins = person.words.indexOf(" " + word);
      worst = Math.max(worst, begins < 0 ? ways[i].test(person.words) ? 3 : word.length > 1 && person.words.includes(word) ? 4 : NOBODY : person.words.includes(` ${word} `) ? 0 : begins ? 2 : 1);
    }
    return worst;
  };
  return people.map(person => ({ person, rank: rank(person) })).filter(found => found.rank < NOBODY)
    .sort((a, b) => a.rank - b.rank || (a.person.name < b.person.name ? -1 : a.person.name > b.person.name ? 1 : 0))
    .slice(0, MOST).map(({ person: { name, address, about, group } }) => ({ name, address, about, ...group && { group } }));
}

export const mailPeople: Handler<typeof mailPeopleRpc> = async ({ text }) => {
  clearTimeout(timer);
  timer = setTimeout(forgetPeople, KEEP_MS);
  (timer as unknown as { unref?(): void }).unref?.();
  const mine = book ??= readBooks(), people = await mine;
  if (typeof people !== "string") return { people: findPeople(people, text) };
  // It may be there the next time.
  if (book === mine) book = undefined;
  return { people: [], reason: people };
};
