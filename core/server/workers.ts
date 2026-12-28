import { type ChildProcess, execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { paseoHome } from "./paths";
import { t } from "../shared/words";

/** The `id` in this plugin's paseo-plugin.json, whatever name it was installed under. */
const PLUGIN_ID = "paseo-office";

/** Set in a Git install by scripts/install.cjs, which writes the same text to `workers/.build`. */
declare const PLUGIN_BUILD: string | undefined;

const list = (path: string) => { try { return readdirSync(path).map(name => join(path, name)); } catch { return []; } };
const read = (...path: string[]) => { try { return readFileSync(join(...path), "utf8"); } catch { return ""; } };
function parse<T>(json: string): Partial<T> { try { return JSON.parse(json) ?? {}; } catch { return {}; } }

let found: string | undefined;

/**
 * This plugin's own folder. Paseo runs the server code as one evaluated bundle with no file path of its
 * own, so the folder is looked up among the installed plugins: the one with this plugin's manifest and a
 * `workers` folder. Paseo starts an updated plugin before it points config.json at the new folder, and
 * then deletes the old one. A Git install therefore looks for its own mark, first in what config.json
 * names and then in every downloaded version: `plugins/<id>/<version>/checkout`.
 */
function pluginDirectory(): string {
  if (found) return found;
  const home = paseoHome();
  const { plugins } = parse<{ plugins: Record<string, { path?: string }> }>(read(home, "config.json"));
  const named = Object.values(plugins ?? {}).flatMap(({ path }) => path && existsSync(join(path, "workers")) &&
    parse<{ id: string }>(read(path, "paseo-plugin.json")).id === PLUGIN_ID ? [path] : []);
  if (typeof PLUGIN_BUILD !== "undefined") {
    const isOwn = (path: string) => read(path, "workers", ".build") === PLUGIN_BUILD;
    found = named.find(isOwn) ?? list(join(home, "plugins")).flatMap(list).map(version => join(version, "checkout")).find(isOwn);
  }
  found ??= named[0];
  if (!found) throw new Error(t("Plugin folder not found. Check the path in Paseo's config.json."));
  return found;
}

/** Another app, or a test, tells where the folders with these programs are. */
export function programsIn(folder: string) { found = folder; }

/** A file that runs by itself: `search.cs` in the `workers` folder, or `mail/outlook-bridge.ps1` in that of a feature. */
export function workerPath(script: string): string {
  const [feature, ...file] = script.split("/");
  return file.length ? join(pluginDirectory(), "features", feature, "workers", ...file) : join(pluginDirectory(), "workers", script);
}

/** The folder of every downloaded version, the running one first. An update leaves out what is not in Git. */
export function pluginCopies(): string[] {
  const home = paseoHome();
  return [pluginDirectory(), ...list(join(home, "plugins", PLUGIN_ID)).map(version => join(version, "checkout"))];
}

/** Ends a worker together with the programs it started, such as FreeCAD's Python. */
export function killTree(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null) return;
  // Windows sometimes refuses to start a program, which Node throws at once. In a timer that would end the plugin.
  try { execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, error => { if (error) child.kill(); }); }
  catch { child.kill(); }
}
