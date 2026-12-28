import { isUtf8 } from "node:buffer";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { WINDOWS } from "./paths";
import { starting } from "./program";
import { killTree } from "./workers";
import { t } from "../shared/words";

/** Paseo's own command line, for what a plugin is not let do. Paseo says where it is. It is part of the app, or installed by itself. */
function commandOf(): string {
  const { PASEO_CLI, LOCALAPPDATA = "" } = process.env, inApp = ["resources", "bin", "paseo.cmd"];
  return PASEO_CLI?.trim() || [join(dirname(process.execPath), ...inApp), join(LOCALAPPDATA, "Programs", "Paseo", ...inApp)].find(file => existsSync(file)) || "paseo";
}

/** The command speaks UTF-8, and Windows, which tells that there is no such command, its own code page. */
function words(parts: Buffer[]) {
  const bytes = Buffer.concat(parts);
  return isUtf8(bytes) ? bytes.toString() : new TextDecoder("euc-kr").decode(bytes);
}

/** Runs it. No argument may have a quote or a %variable% in it. `code` is null where it took longer than `ms`: Paseo itself goes on with it. */
export async function paseo(args: string[], ms = 25_000) {
  const command = commandOf(), options = { windowsHide: true, env: process.env };
  // Names cannot contain quotes on Windows. A closing backslash, as in "C:\", would escape the quote after it.
  const quote = (text: string) => `"${text.replace(/(\\+)$/, "$1$1")}"`;
  const child = await starting(() => WINDOWS
    ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${[command, ...args].map(quote).join(" ")}"`], { ...options, windowsVerbatimArguments: true })
    : spawn(command, args, options));
  return new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const out: Buffer[] = [], err: Buffer[] = [];
    let late = false;
    // Ending cmd.exe alone leaves the command below it running and this waiting for its output.
    const timer = setTimeout(() => { late = true; killTree(child); }, ms);
    child.stdout.on("data", chunk => out.push(chunk));
    child.stderr.on("data", chunk => err.push(chunk));
    const missing = () => reject(Error(t("Couldn't find the Paseo command (paseo).")));
    child.on("error", missing);
    child.on("close", code => {
      clearTimeout(timer);
      const said = words(err);
      if (code && !out.length && said.startsWith(`'"${command}"'`)) return missing();
      // What is ended has a code on Windows, too.
      resolve({ code: late ? null : code, out: words(out), err: said });
    });
  });
}
