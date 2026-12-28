// The remote-control program that goes into the plugin: TailRemote (AGPL-3.0), unmodified, as its author signed it.
//   npm run engine                         gets the version in features/remote/workers/tail.json
//   npm run engine -- --update [version]   moves to a newer one: writes its new numbers into our source, compares our bytes with
//                                          its own, says what someone has to look at, and exchanges the program
//   npm run engine -- --check [version [from]]   says all of that and changes nothing. --all behind it shows every changed line
// Its sources are AGPL. They are only read here for the comparison and never become part of the plugin.
const assert = require("node:assert/strict"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createHash } = require("node:crypto"), { spawnSync } = require("node:child_process");
const JSZip = require("jszip");

const REPO = "LewisOrton/tailremote", root = path.join(__dirname, ".."), remote = path.join(root, "features/remote/workers");
const PIN = path.join(remote, "tail.json"), folder = path.join(remote, "tail");

const NUMBER = "(0x[\\da-f]+|\\d+(?:\\.\\d+)?)", escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The last number of a line of ours is the one that its comment is about. */
const OURS = RegExp(NUMBER + "(?=\\D*$)", "i");
/** Finds a constant by its name, or words in which # and ~ are numbers, and gives the one at #. */
const pattern = what => RegExp(what[0] !== "`" ? `\\b${what} *= *${NUMBER}` : escaped(what.slice(1, -1)).replaceAll("#", NUMBER).replaceAll("~", "[\\d.]+"), "gi");

/**
 * What our source took from TailRemote, by the comments in it, which features/remote/shared/tailremote.ts explains. A new value or another
 * file to follow needs its comment and nothing here.
 */
function followed() {
  const folder = "features/remote/server/", server = fs.readdirSync(path.join(root, folder)).map(name => folder + name);
  return ["features/remote/shared/tailremote.ts", "features/remote/frames/remote-link.js", ...server].flatMap(ours => fs.readFileSync(path.join(root, ours), "utf8").split("\n").flatMap((text, i) => {
    const code = /^(.*\S) *\/\/ TailRemote: /.exec(text)?.[1];
    return [...text.matchAll(/TailRemote: ([\w-]+(?:\/[\w-]+)+\.\w+)((?: [A-Z][A-Z\d_]+\b| `[^`]+`)*)/g)].map(([, from, words]) => {
      const what = words.match(/`[^`]+`|\w+/g) ?? [];
      // Words without a # only have to be there. A number in the code beside them is none of TailRemote's.
      return { ours, line: i + 1, from, value: code && /^\w|#/.test(what[0]) ? Number(OURS.exec(code)?.[0]) : undefined, what };
    });
  }));
}
/** Compares them with the sources of a version: numbers of ours that are different there, and what is not there any more. */
function compared(entries, sources) {
  const numbers = [], open = [];
  for (const entry of entries) {
    const source = sources.get(entry.from), missing = what => open.push({ ...entry, missing: what });
    if (source === undefined) { missing("file"); continue; }
    if (entry.value === undefined) { entry.what.filter(what => !pattern(what).test(source)).forEach(missing); continue; }
    const there = new Map([...source.matchAll(pattern(entry.what[0]))].map(([, number]) => [Number(number), number]));
    if (there.size !== 1) missing(entry.what[0]);
    else if (!there.has(entry.value)) numbers.push({ ...entry, next: [...there.values()][0] });
  }
  return { numbers, open };
}
function writeNumbers(numbers, dir = root) {
  for (const { ours, line, next } of numbers) {
    const file = path.join(dir, ours), lines = fs.readFileSync(file, "utf8").split("\n"), [code, ...comment] = lines[line - 1].split("// TailRemote: ");
    lines[line - 1] = [code.replace(OURS, next), ...comment].join("// TailRemote: ");
    fs.writeFileSync(file, lines.join("\n"));
  }
}
/** The approved service is a copy of its own, which the plugin has updated (features/remote/server/pc.ts `renew`). */
function service() {
  const { stdout } = spawnSync("reg.exe", ["query", "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TailRemote", "/v", "DisplayVersion"], { encoding: "utf8", windowsHide: true });
  const installed = /DisplayVersion\s+REG_SZ\s+(\S+)/.exec(stdout ?? "")?.[1], { version } = pinned();
  if (installed) console.log(`Approved service on this PC: ${installed}, plugin: ${version}${(installed === version ? "" : "\nVersion mismatch. Updating the plugin in Paseo syncs it after 30s. If not, update from the TailRemote window on your PC.")}`);
}
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const valid = (file, hash) => { try { return sha256(fs.readFileSync(file)) === hash; } catch { return false; } };
const pinned = () => JSON.parse(fs.readFileSync(PIN, "utf8"));
const zipName = version => `TailRemote-${version}-windows-x64.zip`;
async function get(url, kind = "arrayBuffer", optional = false) {
  const response = await fetch(url, { headers: { "User-Agent": "paseo-plugin-build" }, signal: AbortSignal.timeout(120_000) });
  if (optional && response.status === 404) return;
  if (!response.ok) throw Error(`${url}: ${response.status}`);
  return response[kind]();
}
/** A version, or any commit. */
const tag = version => /^\d+\.\d/.test(version) ? "v" + version : version;
const source = (version, file) => get(`https://raw.githubusercontent.com/${REPO}/${tag(version)}/${file}`, "text", true);

async function unpack({ version, archive }, dir) {
  const bytes = process.env.TAIL_ARCHIVE ? fs.readFileSync(process.env.TAIL_ARCHIVE) :
    Buffer.from(await get(`https://github.com/${REPO}/releases/download/v${version}/${zipName(version)}`));
  if (sha256(bytes) !== archive) throw Error(`TailRemote ${version}: archive hash mismatch`);
  const files = {};
  for (const entry of Object.values((await JSZip.loadAsync(bytes)).files)) {
    const name = entry.name.replace(/^TailRemote\//, "");
    // The .com is only its command line. Everything else belongs to the program.
    if (entry.dir || name.endsWith(".com")) continue;
    const file = path.join(dir, name), data = await entry.async("nodebuffer");
    if (!file.startsWith(dir + path.sep)) throw Error("TailRemote ZIP: " + entry.name);
    files[name] = sha256(data);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!valid(file, files[name])) fs.writeFileSync(file, data);
  }
  for (const name of ["TailRemote.exe", "Web/index.html", "LICENSE"]) if (!files[name]) throw Error(`TailRemote ZIP: ${name} not found.`);
  return { version, archive, files };
}

/** Its folder and the files in it. Downloaded when something is missing or not the pinned one. Without remote control there are none. */
async function engine() {
  if (!fs.existsSync(PIN)) return { folder, names: [] };
  const pin = pinned(), names = Object.keys(pin.files), ready = () => names.every(name => valid(path.join(folder, name), pin.files[name]));
  if (!ready()) await unpack(pin, folder);
  if (!ready()) throw Error("TailRemote: verify the hash of tail.json.");
  return { folder, names };
}

/** The changed parts of one file. Only those that touch what we rely on, and how many lines are in the others. */
function difference(old, next, entries, all) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "engine-diff-")), whats = [...new Set(entries.flatMap(({ what }) => what))];
  try {
    fs.writeFileSync(path.join(work, "old"), old);
    fs.writeFileSync(path.join(work, "new"), next);
    const { status, stdout, stderr, error } = spawnSync("git", ["diff", "--no-index", "--unified=2", "old", "new"], { cwd: work, encoding: "utf8", maxBuffer: 1e8 });
    if (status !== 0 && status !== 1) throw error ?? Error(stderr);
    const parts = stdout.split(/^(?=@@ )/m).slice(1).map(text => {
      const changed = text.split("\n").filter(line => /^[+-]/.test(line));
      return { text, lines: changed.length, whats: whats.filter(what => (what[0] === "`" ? pattern(what) : RegExp(`\\b${what}\\b`)).test(changed.join("\n"))) };
    });
    const near = parts.filter(({ whats }) => all || whats.length);
    return { near, rest: parts.reduce((sum, { lines }) => sum + lines, 0) - near.reduce((sum, { lines }) => sum + lines, 0) };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

/** Our bytes and key names against its own web client and Windows source. */
async function sameBytes(sources) {
  const built = { exports: {} }, { outputFiles: [{ text }] } = require("esbuild").buildSync({ entryPoints: [path.join(root, "features/remote/shared/tailremote.ts")], bundle: true, write: false, format: "cjs" });
  new Function("module", "exports", text)(built, built.exports);
  const { hands, heard, KEYS } = built.exports, hex = bytes => Buffer.from(bytes.buffer ?? bytes, bytes.byteOffset, bytes.byteLength).toString("hex");
  const native = sources.get("windows/host/rtc/Input.cpp"), { inputSender, decodeHostMessage } = await import("data:text/javascript," + encodeURIComponent(sources.get("web/input-sender.js")));
  assert.deepEqual([...KEYS].filter(code => !/^(Key[A-Z]|Digit\d|Numpad\d|F\d+)$/.test(code) && !native.includes(`{"${code}"`)), [], "unknown key");
  const theirs = [], ours = [], pc = hands(bytes => ours.push(hex(bytes))), at = { x: .25, y: .75 };
  const send = inputSender({ readyState: "open", bufferedAmount: 0, send(data) { theirs.push(hex(ArrayBuffer.isView(data) ? data : new Uint8Array(data))); } });
  // Positions first: its encoder drops a move to where the pointer already is.
  send({ type: "pointer", action: "move", ...at, buttons: 0 }); pc.move(at.x, at.y);
  send({ type: "pointer", action: "down", button: 0, ...at }); pc.button(0, true);
  send({ type: "pointer", action: "up", button: 0, ...at }); pc.button(0, false);
  send({ type: "wheel", ...at, dx: -3, dy: 40 }); pc.wheel(-3, 40);
  send({ type: "key", action: "down", code: "Enter" }); pc.key("Enter", true);
  send({ type: "key", action: "up", code: "Enter" }); pc.key("Enter", false);
  send({ type: "text", text: "한글 😀" }); pc.text("한글 😀");
  pc.close();
  assert.deepEqual(ours, theirs, "input bytes");
  const shape = Uint8Array.of(0x11, 4, ...Buffer.from("text")), copied = Uint8Array.of(0x12, 0, 1, 0, 0, 0, 65);
  assert.deepEqual([decodeHostMessage(shape).cursor, decodeHostMessage(copied).text], [heard(shape).form, heard(copied).text], "host message");
}

// Stage beside the current installation so a locked executable leaves the old version intact.
function installCandidate(dir, pin, found) {
  const current = path.join(path.dirname(pin), "tail"), backup = path.join(dir, "previous");
  const candidate = path.join(dir, "tail"), manifest = path.join(dir, "tail.json");
  fs.writeFileSync(manifest, JSON.stringify(found, null, 2) + "\n");
  if (fs.existsSync(current)) fs.renameSync(current, backup);
  try {
    fs.renameSync(candidate, current);
    try { fs.renameSync(manifest, pin); }
    catch (error) { fs.renameSync(current, candidate); throw error; }
  } catch (error) {
    if (fs.existsSync(backup)) fs.renameSync(backup, current);
    throw error;
  }
  fs.rmSync(backup, { recursive: true, force: true });
}

async function upgrade(args) {
  const all = args.includes("--all"), [option, wanted, before] = args.filter(arg => arg !== "--all"), update = option === "--update";
  if (!update && option !== "--check") throw Error("Unknown option: " + option);
  const { version } = pinned(), from = before ?? version;
  service();
  const release = before ? undefined : await get(`https://api.github.com/repos/${REPO}/releases/${wanted ? "tags/v" + wanted : "latest"}`, "json"), next = release?.tag_name.replace(/^v/, "") ?? wanted;
  if (next === version && (update || !wanted)) return console.log(`Already ${wanted ? "on that version" : "up to date"}: ${version}`);
  console.log(`\n=== ${REPO} ${from} → ${next}`);
  if (release && next !== from) console.log(release.body.trim().slice(0, 12_000));
  const entries = followed(), files = [...new Set(entries.map(({ from }) => from))], sourcesOf = async version => new Map(await Promise.all(files.map(async file => [file, await source(version, file)])));
  const [was, is] = await Promise.all([from, next].map(sourcesOf)), { numbers, open } = compared(entries, is), at = ({ ours, line }) => `${ours}:${line}`;
  console.log(`
=== Changed numbers${(numbers.length ? update ? " (written to our files)" : " (pass --update to write them to our files)" : ": none")}`);
  for (const entry of numbers) console.log(`${at(entry)} ${entry.value} → ${entry.next} (${entry.from} ${entry.what[0]})`);
  if (update) writeNumbers(numbers);

  console.log("\n=== Upstream changes on lines we rely on");
  for (const file of files) {
    const old = was.get(file), now = is.get(file), mine = entries.filter(entry => entry.from === file);
    if (old === now || old === undefined || now === undefined) continue;
    const { near, rest } = difference(old, now, mine, all);
    console.log(`\n--- ${file}: ${near.length ? `${near.length} {0|place|places}` : "no overlap with our code"}${rest ? `, plus ${rest} other {0|line|lines} (use --all to show)` : ""}`);
    for (const { text, whats } of near) {
      const ours = mine.filter(({ what }) => what.some(one => whats.includes(one)));
      console.log(`Our code: ${[...new Set((ours.length ? ours : mine).map(at))].join(", ")}
${text.slice(0, 6000)}`);
    }
  }
  // Our page does by itself what these do in TailRemote's own, as with the keyboard. What was mended there may be wrong here as well.
  const changed = await get(`https://api.github.com/repos/${REPO}/compare/${tag(from)}...${tag(next)}`, "json", true);
  const others = (changed?.files ?? []).map(({ filename }) => filename).filter(name => /^web\/[\w-]+\.js$|^windows\/host\/rtc\//.test(name) && !files.includes(name));
  if (others.length) console.log(`
=== Changed files we don't track directly. If the notes above mention touch, keyboard, or display, check our matching code (features/remote/frames)
${others.join(" ")}`);
  const bytes = open.some(({ missing }) => missing === "file") ? "" : await sameBytes(is).then(() => "", error => error.message);
  console.log(open.length || bytes ? "\n=== Manual updates needed" : "\nAll symbols and messages we rely on are unchanged, and input bytes match.");
  for (const entry of open) console.log(`${at(entry)}: ${entry.missing} missing in ${entry.from}`);
  if (bytes) console.log("features/remote/shared/tailremote.ts " + bytes);
  if (!update) return;
  if (open.length || bytes) throw Error("\nBinary was not changed. Update the locations above and their TailRemote comments, then run again. To abort, revert with git.");
  const archive = release.assets.find(item => item.name === zipName(next))?.digest?.replace(/^sha256:/, "");
  if (!/^[0-9a-f]{64}$/.test(archive ?? "")) throw Error("No Windows build with a hash in that release");
  const dir = fs.mkdtempSync(path.join(remote, "engine-update-"));
  try { installCandidate(dir, PIN, await unpack({ version: next, archive }, path.join(dir, "tail"))); }
  finally {
    if (fs.existsSync(path.join(dir, "previous"))) console.warn("Previous version backup:", dir);
    else fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`
TailRemote ${version} → ${next}. Try a session before you publish it.`);
}

module.exports = { engine, followed, compared, writeNumbers, installCandidate };
if (require.main === module) {
  const args = process.argv.slice(2);
  (args[0] ? upgrade(args) : engine().then(({ folder }) => console.log(folder))).catch(error => { console.error(error.message); process.exitCode = 1; });
}
