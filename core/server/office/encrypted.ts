import { createDecipheriv, createHash, createHmac, timingSafeEqual } from "node:crypto";
import { setImmediate as breathe } from "node:timers/promises";
import { t } from "../../shared/words";

// Office puts an encrypted document into an OLE compound file: how it is locked in one stream, the
// locked zip in another. This opens those locked with a password the user typed, as Office 2010 and all
// later ones do it (MS-OFFCRYPTO, "agile encryption"). Those locked by a sensitivity label need the
// company's server and are only told apart here: the PC's Office opens them, for whom the label names.

export const NEEDS_PASSWORD = () => t("This file is password-protected. Enter the password.");
export const WRONG_PASSWORD = () => t("Wrong password. Check Caps Lock and keyboard language.");
const DAMAGED = () => t("Password-protected file is corrupted or still copying.");
const UNKNOWN_LOCK = () => t("This encryption isn't supported. Open it in Office on your PC.");
/** Excel itself locks some workbooks with this and opens them without asking. */
export const EXCELS_OWN = "VelvetSweatshop";

type Read = (offset: number, length: number) => Promise<Buffer>;
/** `inner` is only in some folder of the file. */
type Entry = { start: number; size: number; inner: boolean };

const END = 0xfffffffa, SMALL = 4096;

/** The streams of a compound file by name. Reads only the parts it needs, as the file may be on a slow share. */
export class Compound {
  private readonly table = new Map<number, Buffer>();
  private small?: Promise<{ data: Buffer; table: Buffer }>;
  private constructor(private readonly read: Read, private readonly size: number, private readonly sector: number,
    private readonly tables: number[], private readonly smallTable: number, readonly entries: Map<string, Entry>) {}

  static async open(read: Read, size: number): Promise<Compound> {
    const head = await read(0, 512);
    if (head.length < 512 || head.readUInt32BE(0) !== 0xd0cf11e0) throw new Error(DAMAGED());
    const shift = head.readUInt16LE(30);
    if (shift !== 9 && shift !== 12) throw new Error(DAMAGED());
    const sector = 1 << shift, most = Math.ceil(size / sector), tables: number[] = [];
    const add = (from: Buffer) => { for (let at = 0; at < from.length; at += 4) { const id = from.readUInt32LE(at); if (id < END) tables.push(id); } };
    add(head.subarray(76, 512));
    // A file too big for the list in its head goes on in sectors of its own.
    for (let id = head.readUInt32LE(68), seen = 0; id < END; seen++) {
      if (seen > most) throw new Error(DAMAGED());
      const more = await read((id + 1) * sector, sector);
      if (more.length < sector) throw new Error(DAMAGED());
      add(more.subarray(0, sector - 4));
      id = more.readUInt32LE(sector - 4);
    }
    const entries = new Map<string, Entry>(), file = new Compound(read, size, sector, tables, head.readUInt32LE(60), entries);
    const list = await file.chain(head.readUInt32LE(48));
    // What lies at its top comes first. An embedded document has streams of the same names, in a folder of its own. Where nothing is found so, all count.
    const top = new Set<number>(), beside = list.length < 128 ? [] : [list.readUInt32LE(76)];
    for (let id; (id = beside.pop()) !== undefined;) {
      if (top.has(id) || (id + 1) * 128 > list.length) continue;
      top.add(id);
      beside.push(list.readUInt32LE(id * 128 + 68), list.readUInt32LE(id * 128 + 72));
    }
    for (const id of [...top, ...Array(Math.floor(list.length / 128)).keys()]) {
      const at = id * 128, inner = top.size > 1 && !top.has(id);
      const named = list.readUInt16LE(at + 64), kind = list[at + 66];
      if (!kind || named < 2 || named > 64) continue;
      const name = kind === 5 ? "" : list.toString("utf16le", at, at + named - 2);
      if (!entries.has(name)) entries.set(name, { start: list.readUInt32LE(at + 116), size: list.readUInt32LE(at + 120), inner });
    }
    return file;
  }

  private async next(id: number): Promise<number> {
    const each = this.sector / 4, index = Math.floor(id / each), where = this.tables[index];
    if (where === undefined) throw new Error(DAMAGED());
    let table = this.table.get(index);
    if (!table) this.table.set(index, table = await this.read((where + 1) * this.sector, this.sector));
    if (table.length < this.sector) throw new Error(DAMAGED());
    return table.readUInt32LE((id % each) * 4);
  }

  /** The sectors from `start` on. Neighbours are read in one go. A chain that bites its own tail is refused. */
  private async chain(start: number, size = Number.POSITIVE_INFINITY): Promise<Buffer> {
    const parts: Buffer[] = [], most = Math.ceil(this.size / this.sector);
    let length = 0, seen = 0;
    for (let id = start; id < END && length < size;) {
      const first = id;
      let count = 0;
      do {
        if (++seen > most) throw new Error(DAMAGED());
        count++;
        id = await this.next(id);
      } while (id === first + count && length + count * this.sector < size);
      const part = await this.read((first + 1) * this.sector, count * this.sector);
      parts.push(part);
      length += part.length;
      if (part.length < count * this.sector) break;
    }
    return Buffer.concat(parts);
  }

  /** The first bytes of a long stream. */
  async start(name: string, length: number): Promise<Buffer> {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(DAMAGED());
    return entry.size < SMALL ? (await this.stream(name)).subarray(0, length) : (await this.chain(entry.start, length)).subarray(0, length);
  }

  async stream(name: string): Promise<Buffer> {
    const entry = this.entries.get(name);
    if (!entry || entry.size > this.size) throw new Error(DAMAGED());
    const data = entry.size < SMALL ? await this.smallStream(entry) : await this.chain(entry.start, entry.size);
    if (data.length < entry.size) throw new Error(DAMAGED());
    return data.subarray(0, entry.size);
  }

  /** Short streams share sectors, in pieces of 64 bytes. */
  private async smallStream({ start, size }: Entry): Promise<Buffer> {
    const root = this.entries.get("");
    if (!root) throw new Error(DAMAGED());
    const { data, table } = await (this.small ??= Promise.all([this.chain(root.start, root.size), this.chain(this.smallTable)]).then(([data, table]) => ({ data, table })));
    const parts: Buffer[] = [];
    for (let id = start, length = 0; id < END && length < size; length += 64) {
      if (parts.length > table.length / 4 || (id + 1) * 4 > table.length) throw new Error(DAMAGED());
      parts.push(data.subarray(id * 64, id * 64 + 64));
      id = table.readUInt32LE(id * 4);
    }
    return Buffer.concat(parts);
  }
}

export type Lock = "password" | "label";
/** Who can open an encrypted document: whoever knows its password, or only the people its label names. */
export async function lockOf(file: Compound): Promise<Lock | null> {
  // Both keep the document in the same stream. Only a label names the rights server's transform. In a file of an old
  // format the document is in a stream of its own, next to a decoy that says it is protected and reads like any other.
  if ([...file.entries.keys()].some(name => /^(?:DRMEncrypted|\tDRM)/.test(name))) return "label";
  const has = (name: string) => file.entries.get(name)?.inner === false;
  if (has("EncryptedPackage") && has("EncryptionInfo") || has("EncryptedSummary")) return "password";
  // The old formats say so themselves: Word with a flag, Excel with a record right after the first one.
  if (has("WordDocument")) return ((await file.start("WordDocument", 12))[11] & 1) ? "password" : null;
  const workbook = ["Workbook", "Book"].find(has);
  if (!workbook) return null;
  const head = await file.start(workbook, 512);
  for (let at = 0, seen = 0; at + 4 <= head.length && seen < 4; seen++, at += 4 + head.readUInt16LE(at + 2)) if (head.readUInt16LE(at) === 0x2f) return "password";
  return null;
}
/** The same for a file that has been read. Null for one that is no container. */
export async function lockIn(bytes: Buffer): Promise<Lock | null> {
  return bytes.length > 512 && bytes.readUInt32BE(0) === 0xd0cf11e0 ? lockOf(await Compound.open(async (at, length) => bytes.subarray(at, at + length), bytes.length)) : null;
}

const number = (value: number) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
/** Hashes and keys are cut, or filled up with 0x36, to the length asked for. */
const fit = (bytes: Buffer, length: number) => bytes.length >= length ? bytes.subarray(0, length) : Buffer.concat([bytes, Buffer.alloc(length - bytes.length, 0x36)]);
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/** The password, made slow to guess. Lets other work through in between. */
async function stretch(hash: string, salt: Buffer, password: string, rounds: number): Promise<Buffer> {
  let value = createHash(hash).update(salt).update(Buffer.from(password, "utf16le")).digest();
  for (let round = 0; round < rounds; round++) {
    value = createHash(hash).update(number(round)).update(value).digest();
    if (round % 10_000 === 9_999) await breathe();
  }
  return value;
}

function decrypt(cipher: string, key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const machine = createDecipheriv(cipher, key, iv).setAutoPadding(false);
  return Buffer.concat([machine.update(data), machine.final()]);
}

const HASHES: Record<string, string> = { SHA1: "sha1", SHA256: "sha256", SHA384: "sha384", SHA512: "sha512" };
/** Excel uses 100,000. More than this is there to keep the PC busy. */
const MOST_ROUNDS = 2_000_000;

type Method = { hash: string; hashSize: number; block: number; bits: number; salt: Buffer; get(name: string): string };
function method(xml: string, tag: string): Method {
  const attributes = new RegExp(`<(?:\\w+:)?${tag}\\s([^>]*)>`).exec(xml)?.[1] ?? "";
  const get = (name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1] ?? "";
  const hash = HASHES[get("hashAlgorithm").replace("-", "")], bits = Number(get("keyBits")), block = Number(get("blockSize"));
  if (!hash || get("cipherAlgorithm") !== "AES" || get("cipherChaining") !== "ChainingModeCBC" || ![128, 192, 256].includes(bits) || block !== 16) throw new Error(UNKNOWN_LOCK());
  return { hash, hashSize: createHash(hash).digest().length, block, bits, salt: Buffer.from(get("saltValue"), "base64"), get };
}

const PIECE = 4096;
async function openLocked(info: Buffer, locked: Buffer, password: string): Promise<Buffer | null> {
  const xml = info.toString("utf8", 8), data = method(xml, "keyData"), key = method(xml, "encryptedKey"), rounds = Number(key.get("spinCount"));
  if (!Number.isInteger(rounds) || rounds < 0 || rounds > MOST_ROUNDS) throw new Error(UNKNOWN_LOCK());
  const base = await stretch(key.hash, key.salt, password, rounds);
  const part = (name: string, use: string) => {
    const value = Buffer.from(key.get(name), "base64");
    if (!value.length || value.length % 16) throw new Error(DAMAGED());
    const own = fit(createHash(key.hash).update(base).update(Buffer.from(use, "hex")).digest(), key.bits / 8);
    return decrypt(`aes-${key.bits}-cbc`, own, fit(key.salt, key.block), value);
  };
  const tried = part("encryptedVerifierHashInput", "fea7d2763b4b9e79").subarray(0, key.salt.length);
  if (!same(createHash(key.hash).update(tried).digest(), part("encryptedVerifierHashValue", "d7aa0f6d3061344e").subarray(0, key.hashSize))) return null;

  const cipher = `aes-${data.bits}-cbc`, secret = part("encryptedKeyValue", "146e0be7abacd0d6").subarray(0, data.bits / 8);
  const start = (use: Buffer) => fit(createHash(data.hash).update(data.salt).update(use).digest(), data.block);
  // The seal over the whole file. Without it a damaged file would show wrong cells.
  const seal = /<(?:\w+:)?dataIntegrity\s([^>]*)>/.exec(xml)?.[1];
  if (seal) {
    const get = (name: string) => Buffer.from(new RegExp(`${name}="([^"]*)"`).exec(seal)?.[1] ?? "", "base64");
    const [hmacKey, hmac] = [get("encryptedHmacKey"), get("encryptedHmacValue")];
    if (!hmacKey.length || hmacKey.length % 16 || !hmac.length || hmac.length % 16) throw new Error(DAMAGED());
    const own = decrypt(cipher, secret, start(Buffer.from("5fb2ad010cb9e1f6", "hex")), hmacKey).subarray(0, data.hashSize);
    const told = decrypt(cipher, secret, start(Buffer.from("a0677f02b22c8433", "hex")), hmac).subarray(0, data.hashSize);
    if (!same(createHmac(data.hash, own).update(locked).digest(), told)) throw new Error(DAMAGED());
  }
  const pieces: Buffer[] = [];
  for (let at = 8, index = 0; at < locked.length; at += PIECE, index++) {
    const piece = locked.subarray(at, at + PIECE);
    pieces.push(decrypt(cipher, secret, start(number(index)), piece.subarray(0, piece.length - piece.length % 16)));
    if (index % 2_000 === 1_999) await breathe();
  }
  return Buffer.concat(pieces);
}

/** The document inside a file locked with a password, and what opened it: `typed`, or Excel's own, which nobody is asked for. */
export async function unlock(bytes: Buffer, typed: string | undefined): Promise<{ bytes: Buffer; password: string; labelled: boolean }> {
  const file = await Compound.open(async (at, length) => bytes.subarray(at, at + length), bytes.length);
  if (!file.entries.has("EncryptedPackage") || await lockOf(file) !== "password") throw new Error(UNKNOWN_LOCK());
  const info = await file.stream("EncryptionInfo"), locked = await file.stream("EncryptedPackage");
  if (info.length < 12 || locked.length < 8) throw new Error(DAMAGED());
  if (info.readUInt16LE(0) !== 4 || info.readUInt16LE(2) !== 4) throw new Error(UNKNOWN_LOCK());
  let password = typed || EXCELS_OWN, plain = await openLocked(info, locked, password);
  if (!plain && typed) plain = await openLocked(info, locked, password = EXCELS_OWN);
  if (!plain) throw new Error(typed ? WRONG_PASSWORD() : NEEDS_PASSWORD());
  const size = Number(locked.readBigUInt64LE(0));
  if (size > plain.length) throw new Error(DAMAGED());
  return { bytes: plain.subarray(0, size), password, labelled: [...file.entries.keys()].some(name => name.includes("LabelInfo")) };
}
