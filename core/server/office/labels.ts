import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

let known: { at: number; required: Promise<boolean> } | undefined;

/**
 * Whether the organization of whoever uses this PC wants a sensitivity label on every document. Office then opens one without a label
 * only to be read. It keeps the policy it was given in this folder, and a PC without labels has none.
 */
export function labelsRequired(): Promise<boolean> {
  if (!known || Date.now() - known.at > 5 * 60_000) known = { at: Date.now(), required: read().catch(() => false) };
  return known.required;
}

async function read() {
  const folder = join(process.env.LOCALAPPDATA ?? "", "Microsoft", "Office", "CLP");
  for (const name of await readdir(folder)) {
    if (!/\.(?:xml|gz)$/i.test(name)) continue;
    const file = await readFile(join(folder, name)), bytes = file[0] === 0x1f ? gunzipSync(file, { maxOutputLength: 20_000_000 }) : file;
    // It may be written in UTF-16.
    if (/key="mandatory"\s+value="true"/i.test(bytes.toString("latin1").replaceAll("\0", ""))) return true;
  }
  return false;
}
