import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { officeCacheDir, pruneOlderThan, touchCache } from "./cache";
import { patient, starting } from "./program";
import { workerPath } from "./workers";

const windows = process.env.SystemRoot || "C:\\Windows";
const base = join(windows, "Microsoft.NET", "Framework64", "v4.0.30319");
/** What programs that show PDFs take from Windows itself. */
const WINDOWS_OWN = ["System.Runtime.WindowsRuntime.dll", "System.Runtime.dll", ...["Foundation", "Storage", "Data", "Graphics"].map(lib => join(windows, "System32", "WinMetadata", `Windows.${lib}.winmd`))];
/** What the core's own programs need beyond the compiler's defaults. */
const TOOLS: Record<string, string[]> = {
  files: ["System.IO.Compression.dll"],
  search: ["System.IO.Compression.dll"],
  office: ["System.Core.dll", "System.Drawing.dll", "System.IO.Compression.dll", "System.Web.Extensions.dll", "Microsoft.CSharp.dll", ...WINDOWS_OWN],
  thumbnails: ["System.IO.Compression.dll", "System.Xaml.dll", ...WINDOWS_OWN, ...["WindowsBase", "PresentationCore"].map(lib => join(base, "WPF", lib + ".dll"))],
};
const built = new Map<string, Promise<string>>();
const there = (exe: string) => stat(exe).then(() => true, () => false);

/** The program made of the worker `<name>.cs`, compiled with Windows' own .NET Framework once per source version. A feature names what its own one `needs`. */
export function windowsTool(name: string, needs = TOOLS[name] ?? []): Promise<string> {
  // A cleanup or a virus scanner may have taken it away since. Whoever asks waits for the one before, who may be building it.
  const tool = (built.get(name) ?? Promise.resolve("")).then(async exe => exe && await there(exe) ? exe : build(name, needs));
  built.set(name, tool);
  tool.catch(() => { if (built.get(name) === tool) built.delete(name); });
  return tool;
}

/** The core's own programs take two seconds each to build. Done after an update has started, nobody waits for that. */
export async function buildAhead() {
  for (const name of Object.keys(TOOLS)) await windowsTool(name).catch(() => {});
}

async function build(name: string, needs: string[]) {
  const source = workerPath(name + ".cs");
  const dir = officeCacheDir("tools");
  const exe = join(dir, basename(name) + "-" + createHash("sha256").update(await readFile(source)).digest("hex").slice(0, 16) + ".exe");
  if (await there(exe)) {
    void touchCache(exe);
    return exe;
  }
  await mkdir(dir, { recursive: true });
  const draft = `${exe}.${process.pid}.tmp`;
  try {
    await starting(() => promisify(execFile)(join(base, "csc.exe"), ["/nologo", "/optimize+", "/platform:x64", ...needs.map(ref => "/r:" + ref), "/out:" + draft, source],
      { windowsHide: true, timeout: 15000 }));
    // Another process may have been faster, and be running it already. A virus scanner likes to look into a new program first.
    await patient(() => rename(draft, exe).catch(async error => { if (!await there(exe)) throw error; }), 10_000,
      error => /^E(PERM|BUSY|ACCES)$/.test((error as NodeJS.ErrnoException).code ?? ""));
  } finally { await rm(draft, { force: true }).catch(() => {}); }
  void pruneOlderThan(dir);
  return exe;
}
