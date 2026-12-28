import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";

interface Entry { at: number; packed: number; size: number; method: number }

/** The parts of a zip archive (Office workbook or presentation). Each is unpacked when it is asked for. */
export class Zip {
  /** By name in small letters: programs do not agree on them, and Office does not mind. */
  private readonly entries = new Map<string, Entry>();
  /** All of it unpacked, as the file claims. */
  readonly size: number = 0;

  constructor(private readonly file: Buffer) {
    // The list is at the end, before a comment of at most 64 KB.
    let end = file.length - 22;
    const first = Math.max(0, end - 65_536);
    while (end >= first && file.readUInt32LE(end) !== 0x06054b50) end--;
    if (end < first) throw new Error("not a zip");
    let count = file.readUInt16LE(end + 10), at = file.readUInt32LE(end + 16);
    if (count === 0xffff || at === 0xffffffff) {
      const far = Number(file.readBigUInt64LE(end - 12));
      count = Number(file.readBigUInt64LE(far + 32));
      at = Number(file.readBigUInt64LE(far + 48));
    }
    while (count--) {
      if (file.readUInt32LE(at) !== 0x02014b50) throw new Error("damaged zip");
      const name = at + 46, more = name + file.readUInt16LE(at + 28), next = more + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
      const sizes = [file.readUInt32LE(at + 24), file.readUInt32LE(at + 20), file.readUInt32LE(at + 42)];
      // Large ones are written behind the name, only those that need it.
      for (let i = more; i + 4 <= next; i += 4 + file.readUInt16LE(i + 2)) {
        if (file.readUInt16LE(i) === 1) sizes.forEach((size, n) => { if (size === 0xffffffff) { sizes[n] = Number(file.readBigUInt64LE(i + 4)); i += 8; } });
      }
      const [size, packed, start] = sizes;
      this.entries.set(file.toString("utf8", name, more).replaceAll("\\", "/").toLowerCase(), { at: start, packed, size, method: file.readUInt16LE(at + 10) });
      this.size += size;
      at = next;
    }
  }

  has(name: string) { return this.entries.has(name.toLowerCase()); }

  async read(name: string): Promise<Buffer | null> {
    const entry = this.entries.get(name.toLowerCase()), { file } = this;
    if (!entry) return null;
    const from = entry.at + 30 + file.readUInt16LE(entry.at + 26) + file.readUInt16LE(entry.at + 28), packed = file.subarray(from, from + entry.packed);
    if (!entry.method) return packed;
    // One piece as large as the part takes a third of the time that many small ones do.
    return entry.size ? promisify(inflateRaw)(packed, { chunkSize: Math.max(64, entry.size), maxOutputLength: entry.size }) : Buffer.alloc(0);
  }
  async text(name: string) { return (await this.read(name))?.toString("utf8") ?? ""; }
}
