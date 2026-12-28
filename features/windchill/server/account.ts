import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { officeCacheDir } from "../../../core/server/cache";
import { writeAtomicSync } from "../../../core/server/settings";


/** Beside the plugin and not in it, so an update keeps it. wc_core.py of the workers reads it too. */
const file = () => join(officeCacheDir("settings"), "windchill.env");
const read = (path: string) => readFileSync(path, "utf8").replace(/^\uFEFF/, "");
const readIf = (path: string) => { try { return read(path); } catch { return ""; } };
/** As the worker reads it: each line for itself, and the last one of a name counts. */
const value = (text: string, key: string) => text.split(/\r?\n/).map(line => /^\s*(.*?)\s*=\s*(.*?)\s*$/s.exec(line)).filter(found => found?.[1] === key).pop()?.[2].replace(/^(["'])(.*)\1$/s, "$2") ?? "";
const complete = (text: string) => !!value(text, "WINDCHILL_USER") && !!value(text, "WINDCHILL_PASS");
const write = (text: string) => writeAtomicSync(file(), text);

/** The user name, or nothing where no complete account is set. */
export const accountUser = () => { const text = readIf(file()); return complete(text) ? value(text, "WINDCHILL_USER") : ""; };

/** Whether the file names the server and the product to look in. */
export const serverKnown = () => { const text = readIf(file()); return (value(text, "WINDCHILL_ALLOW_HTTP") === "1" ? /^https?:/ : /^https:/).test(value(text, "WINDCHILL_URL")) && !!value(text, "WINDCHILL_PRODUCT"); };

/** Whether Windchill has said no to this account since it was put in. The workers tell each other by the same file, and take it away once they are let in (wc_core.py REFUSED). */
export function accountRefused() {
  try { return statSync(file() + ".refused").mtimeMs > statSync(file()).mtimeMs; } catch { return false; }
}

/** Puts a new account in place and leaves the other lines, such as the server's address. */
export function setAccount(user: string, pass: string) {
  // One that is there but cannot be read just now has lines that would be lost.
  const others = (existsSync(file()) ? read(file()) : "").split(/\r?\n/).filter(line => line.trim() && !/^\s*WINDCHILL_(USER|PASS)\s*=/.test(line));
  write([...others, `WINDCHILL_USER="${user}"`, `WINDCHILL_PASS="${pass}"`, ""].join("\n"));
}
