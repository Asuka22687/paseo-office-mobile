import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { t } from "../shared/words";

export const WINDOWS = process.platform === "win32";

export const paseoHome = () => process.env.PASEO_HOME || join(homedir(), ".paseo");

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

/** The absolute path on this host for a path the app sent; `~` is the daemon user's home. */
export function hostPath(path: string): string {
  // No Windows name has these. In a command line a quote would end the path.
  if (WINDOWS && /["\0]/.test(path)) throw Error(t("Invalid path."));
  // Node takes a server without a share for a folder of the current drive.
  const server = WINDOWS && /^[\\/]{2}([^\\/?.][^\\/]*)[\\/]*$/.exec(path)?.[1];
  // Windows takes a bare `C:` for the folder this program was started in, not for the drive.
  return server ? "\\\\" + server : resolve(expandHome(WINDOWS && /^[A-Za-z]:$/.test(path) ? path + "\\" : path));
}

/**
 * The app always sees `/` separators, so its path helpers work on every platform. A trailing
 * slash stays only on `/` and drive roots (`C:/`), so a share root reads `//server/share`.
 */
export function toClient(path: string): string {
  if (!WINDOWS) return path;
  const slashed = path.replace(/\\/g, "/");
  return slashed.length > 1 && slashed.endsWith("/") && !/^[A-Za-z]:\/$/.test(slashed)
    ? slashed.slice(0, -1)
    : slashed;
}

const SHELL_FOLDERS = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders";
/** The user's own folders, with the names Windows keeps their places under. */
const OWN_FOLDERS = { Desktop: "Desktop", Downloads: "{374DE290-123F-4565-9164-39C4925E467B}", Documents: "Personal", Pictures: "My Pictures", Music: "My Music", Videos: "My Video" };
type OwnFolder = keyof typeof OWN_FOLDERS;
const shellPaths = new Map<string, Promise<string>>();

const ask = (program: string, args: string[]) => new Promise<string>((done, fail) =>
  execFile(program, args, { windowsHide: true, timeout: 5000, encoding: "utf8" }, (error, stdout) => error ? fail(error) : done(stdout)));

/** reg.exe is fast for ASCII paths. A Unicode shell lookup follows when Windows uses a legacy console code page. */
async function shellFolder(name: OwnFolder) {
  const listed = await ask("reg.exe", ["query", "HKCU\\" + SHELL_FOLDERS, "/v", OWN_FOLDERS[name]]).catch(() => "");
  const value = /REG_(?:EXPAND_)?SZ\s+(.+)$/m.exec(listed)?.[1]?.trim();
  if (value && /^[\x20-\x7e]+$/.test(value)) {
    const path = value.replace(/%([^%]+)%/g, (token, variable: string) => process.env[variable] ?? token);
    if (!/[%?]/.test(path)) return path;
  }
  const lookup = name === "Desktop" ? "[Environment]::GetFolderPath('Desktop')" :
    `[Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\\${SHELL_FOLDERS}','${OWN_FOLDERS[name]}',$null)`;
  return (await ask("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + lookup])).trim();
}

/** All of them, none of which may be deleted or moved. */
export const ownFolders = () => Promise.all((Object.keys(OWN_FOLDERS) as OwnFolder[]).map(name => knownFolder(name)));
/** Resolve redirected known folders once per host. */
export function knownFolder(name: OwnFolder): Promise<string> {
  const usual = join(homedir(), name);
  if (!WINDOWS) return Promise.resolve(usual);
  let path = shellPaths.get(name);
  // A busy PC may not answer in time. The usual place is then only for this once.
  if (!path) shellPaths.set(name, path = shellFolder(name).then(found => found || usual, () => { shellPaths.delete(name); return usual; }));
  return path;
}
