// Old-style paths are in the code page of the PC that made the shortcut. A wrong guess names
// nothing that exists, so callers check the path and ask the shell when it is missing.
const korean = new TextDecoder("euc-kr");

/**
 * The target a Windows shortcut (.lnk) names, or null when only the shell can tell. Starting a
 * helper process costs hundreds of milliseconds; most shortcuts carry the path in plain sight.
 */
export function shortcutTarget(link: Buffer): string | null {
  try {
    const flags = link.readUInt32LE(0x14);
    // An ID list may come first. Bit 1 says a LinkInfo block follows, bit 8 to ignore it.
    if (link.readUInt32LE(0) !== 0x4c || !(flags & 2) || flags & 0x100) return null;
    const at = 0x4c + (flags & 1 ? 2 + link.readUInt16LE(0x4c) : 0);
    const info = link.subarray(at, at + link.readUInt32LE(at));
    const wide = info.readUInt32LE(4) >= 0x24;
    const text = (block: Buffer, offset: number) => korean.decode(block.subarray(offset, block.indexOf(0, offset)));
    const local = info.readUInt32LE(8) & 1;
    if (local && wide) {
      const read = (offset: number) => info.toString("utf16le", offset).split("\0", 1)[0];
      return read(info.readUInt32LE(0x1c)) + read(info.readUInt32LE(0x20));
    }
    const suffix = text(info, info.readUInt32LE(0x18));
    if (local) return text(info, info.readUInt32LE(0x10)) + suffix;
    const network = info.subarray(info.readUInt32LE(0x14));
    const share = text(network, network.readUInt32LE(8));
    return suffix ? `${share}\\${suffix}` : share;
  } catch {
    return null;
  }
}
