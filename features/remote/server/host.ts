import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { clearTimeout, setTimeout } from "node:timers";
import { basename, dirname, join } from "node:path";
import type { Quality, RemoteScreens } from "../shared";
import { QUALITIES } from "../shared/tailremote";
import { run } from "../../../core/server/ask";
import { officeCacheDir } from "../../../core/server/cache";
import { starting } from "../../../core/server/program";
import { readJsonSync as read } from "../../../core/server/settings";
import { workerPath } from "../../../core/server/workers";
import { t } from "../../../core/shared/words";

const START_MS = 15_000, CALL_MS = 12_000, STATUS_MS = 6000, IDLE_MS = 45_000, GOODBYE_MS = 500, GONE_MS = 5000, TAILNET_MS = 1500, KNOWN_DAYS = 30;
/** Where its own window and command line talk to it. */
const OWN_PORT = 17581; // TailRemote: windows/host/DirectNetwork.cpp `port != #;`

const STATUS = "/api/status", SILENT = "ETIMEDOUT", LOST = /^(ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE)$/;
type Direct = { enabled: boolean; port: number; token: string };
const NOBODYS: Direct = { enabled: false, port: 7444, token: "" };
type Screen = { id: string; pixelWidth: number; pixelHeight: number; primary: boolean };

/** As it comes with the plugin, and which version that is. */
export const program = () => workerPath("remote/tail/TailRemote.exe"), version = () => read<{ version: string }>(workerPath("remote/tail.json")).version;
const home = () => officeCacheDir("remote");
/**
 * A copy that stays where it is, and is what runs. The firewall of Windows and other security software know a program by its path, and every
 * update puts the plugin into a folder of another name: started there, the PC asks again after each one. Only what has changed is written.
 */
export async function lasting() {
  const own = program(), folder = join(home(), "tail"), read = (file: string) => readFile(file).catch(() => undefined);
  const differs = async (from: string, to: string) => { const [one, other] = await Promise.all([read(from), read(to)]); return !one || !other?.equals(one); };
  // To be asked once more is better than no remote control, as when something holds the copy.
  return cp(dirname(own), folder, { recursive: true, filter: differs }).then(() => join(folder, basename(own)), () => own);
}
const data = (file: string) => join(process.env.ProgramData || "C:\\ProgramData", "TailRemote", file);
/** What was there before, for a daemon that ended without putting it back: the way in must not stay open. */
const keptFile = () => join(home(), "tail-before.json"), pidFile = () => join(home(), "tail.pid");
/** Puts `direct` into the settings and leaves the others as they are. */
function write(direct: Direct) { writeFileSync(data("settings.json"), JSON.stringify({ ...settings(), directNetwork: direct })); }
/** TailRemote: windows/host/SettingsStore.cpp `L"TailRemote"), L"settings.json"` `FOLDERID_ProgramData` TailRemote: windows/host/DirectNetwork.cpp `sub.set("enabled"` `.set("port"` `.set("token"` */
const settings = () => read<Record<string, unknown> & { directNetwork: Direct }>(data("settings.json"));
/** 256 bits. The six letters it makes by itself are not enough for a whole PC. */
const newToken = () => randomBytes(32).toString("base64url");
const isOurs = ({ token }: Direct) => token?.length >= 40;

const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer().once("error", reject);
  probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as AddressInfo; probe.close(() => resolve(port)); });
});

/** Ends one that a crashed or killed daemon left behind. Other copies are not touched. */
async function endLeftover() {
  const pid = Number(await readFile(pidFile(), "utf8").catch(() => ""));
  if (!pid) return;
  // Nearly always it is long gone, and starting taskkill to find out takes longer than starting the engine.
  try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return; }
  await run("taskkill.exe", ["/F", "/FI", `PID eq ${pid}`, "/FI", "IMAGENAME eq TailRemote.exe"], 5000);
}
/** What a plugin that was killed in a session left behind: a TailRemote that still lets viewers in. Not left until the next session. */
async function clean() {
  const before = read<Direct>(keptFile());
  if (before.port) {
    await endLeftover();
    write(before as Direct);
    return rmSync(keptFile(), { force: true });
  }
  const own = settings().directNetwork;
  if (own?.enabled && isOurs(own) && await serviceRuns() && await answers(OWN_PORT)) await door(false);
}
let cleaning: Promise<void> | undefined;
export const tidy = () => cleaning ??= clean().finally(() => { cleaning = undefined; });

/** Tailscale gave no answer, neither yes nor no. */
class Silent extends Error {}
/** When it last said that nobody gets in through it. */
const knownFile = () => join(home(), "tailnet.json");
function known() { try { return Date.now() - (read<{ at: number }>(knownFile()).at ?? 0) < KNOWN_DAYS * 86_400_000; } catch { return false; } }

/**
 * Tailscale's address of this PC, if it has one. Where the tailnet has HTTPS certificates, TailRemote publishes itself
 * through `tailscale serve`, and every device of the tailnet gets in without a password. Then it is not started at all.
 * TailRemote: windows/host/Tailnet.h `serve --bg --https=`
 */
export async function tailnet(): Promise<string | undefined> {
  const usual = join(process.env.ProgramFiles || "C:\\Program Files", "Tailscale", "tailscale.exe");
  const { error, out } = await run(existsSync(usual) ? usual : "tailscale.exe", ["status", "--json", "--peers=false"], 8000);
  // Not known is not the same as off. One that is not installed or not running has nothing to publish.
  if (error?.killed || /^E(?!NOENT)/.test(String(error?.code))) throw new Silent(t("Tailscale isn't responding. Try again shortly."));
  let status: { BackendState?: string; CertDomains?: string[] | null; Self?: { TailscaleIPs?: string[] } };
  try { status = JSON.parse(out); } catch { return; }
  if (status.CertDomains?.length) {
    try { rmSync(knownFile(), { force: true }); } catch { /* Busy for a moment. What follows matters more. */ }
    throw Error(t("Blocked to prevent passwordless access from other devices. Turn off HTTPS Certificates under DNS in the Tailscale admin console."));
  }
  // One that is off does not tell what it has once it is on.
  if (status.BackendState !== "Running") return;
  await mkdir(home(), { recursive: true }).then(() => writeFileSync(knownFile(), JSON.stringify({ at: Date.now() }))).catch(() => {});
  return status.Self?.TailscaleIPs?.find(address => /^\d+(\.\d+){3}$/.test(address));
}

/** It answers with one address, but listens on all of them: a phone in the same Wi-Fi then needs no Tailscale. TailRemote: tailrtc/src/sdp_answer.c `a=candidate:%zu 1 udp %u %s %u typ host generation 0` */
export function everyAddress(sdp: string, addresses: string[]) {
  return sdp.replace(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host.*$/m, (line, own, port) => [line,
    ...addresses.filter(address => address !== own).map((address, i) => `a=candidate:${i + 2} 1 udp ${2122000000 - i} ${address} ${port} typ host generation 0`)].join("\r\n"));
}
const addresses = () => Object.values(networkInterfaces()).flatMap(list => list ?? [])
  .filter(({ family, internal, address }) => family === "IPv4" && !internal && !address.startsWith("169.254.")).map(({ address }) => address);
const localAddresses = () => addresses().slice(0, 6);

/**
 * Whether TailRemote runs as the service of its own installer. That one has the rights of Windows itself: its clicks also reach
 * programs that run as administrator, admin prompts and the lock screen. Those of an ordinary program are dropped there. TailRemote: windows/host/Service.cpp `kServiceName[] = L"TailRemote"`
 */
export const serviceRuns = async () => /:\s*[24]\s+(START_PENDING|RUNNING)/.test((await run("sc.exe", ["query", "TailRemote"], 5000)).out);

/** Whether that service was approved from here, and is not somebody's own. */
export const approvedHere = async () => { await ending; return isOurs(settings().directNetwork ?? NOBODYS) && await serviceRuns(); };

/** What its own window may ask of it. TailRemote: windows/host/SettingsStore.h `"X-TailRemote-Local"` */
export function local<T>(method: string, path: string, body?: object, wait?: number) {
  const key = readFileSync(data("local.key"), "utf8").trim(), at = "127.0.0.1:" + OWN_PORT; // TailRemote: windows/host/SettingsStore.cpp `L"local.key"`
  return call<T>(OWN_PORT, method, path, { Host: at, Origin: "http://" + at, "X-TailRemote-Local": key }, body, wait);
}
/**
 * Opens or closes the way in of the service. Any other one would ask for an administrator on the PC's screen to change the firewall, where nobody may
 * be, and end its sessions (2026-12-26). TailRemote: windows/host/Host.cpp `Post("/api/direct"` `body["enabled"]` `return requestElevatedFirewallSync()`
 */
const door = (enabled: boolean) => local("POST", "/api/direct", { enabled });
/** TailRemote ended or hung, and is out of the way now. Another start is worth a try. */
export class Broke extends Error {}
/** Another try to put the settings back, which a new start makes needless. */
let again: ReturnType<typeof setTimeout> | undefined;
/** The last one on its way out. Only one can run, and until then the settings are its. */
let ending: Promise<unknown> | undefined;
/** At the latest. */
export function within(ms: number, what: Promise<unknown> | undefined) {
  let stop = () => {};
  return Promise.race([what, new Promise(done => { const timer = setTimeout(done, ms); stop = () => clearTimeout(timer); })]).finally(() => stop());
}

/**
 * One running TailRemote, unmodified (AGPL-3.0) and as a program of its own. Viewers are introduced through Paseo only:
 * its web page would ask for a token, which is made here and never leaves this PC. All its start options, settings and
 * HTTP calls are in this file; what goes through its channels is in shared/tailremote.ts. Its start: TailRemote: windows/host/Main.cpp `L"--host"`
 */
export class Host {
  program = program();
  running = true;
  /** Of every viewer, until someone says that it is over, and when that viewer was last heard of. */
  private readonly sessions = new Map<string, number>();
  private closing?: Promise<unknown>;
  private idle?: NodeJS.Timeout;
  private child?: ChildProcess;
  private gone?: Promise<unknown>;
  private direct!: Direct;
  /** Undoes what was changed to let viewers in. */
  private restore?: () => void;
  private ip = "";
  /** It ended by itself, and nobody asked it to. */
  private broke = false;
  private readonly ready: Promise<void>;

  constructor(private readonly onEnd: (why: string) => void) {
    this.ready = this.start();
    this.ready.catch((error: Error) => this.stop(false, error.message));
    this.touch();
  }
  /** Someone is still watching. */
  touch(session = "") {
    if (!this.running) return;
    if (this.sessions.has(session)) this.sessions.set(session, Date.now());
    if (this.idle) this.idle.refresh();
    // The project also loads React Native timer typings. This file runs in Node.
    else this.idle = setTimeout(() => this.stop(false, t("No active viewers")), IDLE_MS) as unknown as NodeJS.Timeout;
  }
  /** By anyone who may still come back. A phone that was switched off never says that it is over. */
  get watched() { return [...this.sessions.values()].some(at => Date.now() - at < IDLE_MS); }
  /** `now` where this program itself is about to end and cannot wait for anything. `why` is for the log. */
  stop(now = false, why = t("Stopped on PC")) {
    if (!this.running) return;
    this.running = false;
    clearTimeout(this.idle);
    // One that was given up while it still waited for the one before has nothing to end itself.
    ending = Promise.all([ending, this.leave(now)]);
    this.onEnd(why);
  }
  /** Only the end of a session lets go of the keys and buttons that a viewer holds. Killed before, they stay down on the PC. */
  private async leave(now: boolean) {
    for (const session of now ? [] : [...this.sessions.keys()]) void this.close(session);
    if (!now && this.closing) await within(GOODBYE_MS, this.closing);
    this.child?.kill();
    this.putBack();
    // Mostly at once, but a graphics driver may hold it for a while. One that is started before that ends by itself. TailRemote: windows/host/Main.cpp `L"Global\\TailRemote.Host"`
    await within(GONE_MS, this.gone);
  }
  /** Not left open for a TailRemote that someone starts by hand later. The file may be busy for a moment. */
  private putBack(tries = 40) {
    try { this.restore?.(); }
    catch { if (tries) again = setTimeout(() => this.putBack(tries - 1), 250); }
  }
  async wake() {
    this.touch();
    await this.ready;
    if (!this.running) throw Error(t("Remote session ended."));
  }

  private async start() {
    if (process.platform !== "win32") throw Error(t("Remote is only available on Windows PCs."));
    if (!existsSync(this.program)) throw Error(t("Remote helper is missing from the plugin. Reinstall the plugin."));
    await ending;
    clearTimeout(again);
    const [ip, service] = await Promise.all([this.allowed(), serviceRuns(), tidy(), mkdir(home(), { recursive: true }), mkdir(data(""), { recursive: true })]);
    this.ip = ip ?? "127.0.0.1";
    if (!this.running) return;
    // Only one can run. Were this one first, the service's would never start and clicks would stay blocked.
    if (service) await this.until(() => answers(OWN_PORT));
    if (service || await answers(OWN_PORT)) return this.join(service);
    this.program = await lasting();
    const found = settings().directNetwork ?? NOBODYS;
    // An open door with a token from here was left behind by a daemon that ended badly. It is nobody's wish.
    const back = isOurs(found) ? { ...found, enabled: false } : found;
    this.direct = { enabled: true, port: await freePort(), token: newToken() };
    if (!this.running) return;
    this.restore = () => {
      write(back);
      rmSync(keptFile(), { force: true });
    };
    // Read once at its start. Turning this on while it runs would ask for an administrator on the PC's screen.
    writeFileSync(keptFile(), JSON.stringify(back));
    write(this.direct);
    const refused = (why: string) => Error(t("Remote helper exited immediately ({0}). If security software blocked it, allow this file on your PC.\n{1}", why, this.program));
    let child: ChildProcess;
    try {
      child = await starting(() => {
        if (!this.running) throw Error(t("Remote session ended."));
        return this.child = spawn(this.program, ["--host"], { cwd: dirname(this.program), windowsHide: true, stdio: "ignore" });
      });
    } catch (error) { throw refused((error as Error).message); }
    let ended = "";
    this.gone = new Promise(done => child.once("exit", done));
    child.once("error", error => { ended = error.message; });
    child.once("exit", code => { ended ||= t("code {0}", code); this.broke = this.running; this.stop(false, t("Helper exited unexpectedly, {0}", ended)); });
    if (child.pid) await writeFile(pidFile(), String(child.pid));
    await this.until(() => {
      if (ended) throw refused(ended);
      return answers(this.direct.port);
    });
  }
  /**
   * tailnet(), but one that hangs does not keep everybody out, also from the relay, which needs no Tailscale (2026-12-26: half a minute). While it hangs
   * TailRemote cannot publish itself either: it asks the same program. So what was true the last time is enough to begin with, and a no that comes late ends it.
   */
  private async allowed() {
    if (!known()) return tailnet();
    const told = this.insist();
    told.catch((error: Error) => this.stop(false, error.message));
    return Promise.race([told, new Promise<void>(done => setTimeout(done, TAILNET_MS)).then(() => addresses().find(address => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address)))]);
  }
  /** Until it says something. */
  private async insist(): Promise<string | undefined> {
    try { return await tailnet(); } catch (error) { if (!(error instanceof Silent)) throw error; }
    await new Promise(done => setTimeout(done, TAILNET_MS));
    return this.running ? this.insist() : undefined;
  }
  private async until(ready: () => Promise<boolean>) {
    for (const end = Date.now() + START_MS; this.running && !await ready();) {
      if (Date.now() > end) throw Error(t("Remote helper didn't start in time. Check if security software is blocking it."));
      await new Promise(done => setTimeout(done, 25));
    }
  }

  /** Only one can run: the approved service (pc.ts), or one that somebody or another copy of this plugin started, which stays as it is. */
  private async join(service: boolean) {
    const own = settings().directNetwork, ours = service && !!own && isOurs(own);
    if (own?.enabled && own.token && !ours) { this.direct = own; return; }
    if (!ours) throw Error(t("Close the standalone TailRemote on your PC, or enable LAN / VPN in its settings."));
    this.restore = () => void door(false).catch(() => {});
    if (!this.running) return this.restore();
    if (!own.enabled) await door(true);
    // Stopped while it was being opened: that closed a door that was not open yet.
    if (!this.running) return this.restore();
    this.direct = { ...own, enabled: true };
  }

  /** The `Host` tells it which of the PC's addresses the picture should come from. TailRemote: windows/host/HostAuth.cpp `tr_direct` `get_header_value("Host")` `get_header_value("Origin") != (hostLocal ? "http://"` */
  private async api<T>(method: string, path: string, body?: object, headers?: Record<string, string>): Promise<T> {
    const { port, token } = this.direct, at = `${this.ip}:${port}`;
    const ask = <Told,>(...[method, path, more, body, wait]: [string, string, object?, object?, number?]) => call<Told>(port, method, path, { Host: at, Origin: "http://" + at, Cookie: "tr_direct=" + token, ...more }, body, wait);
    try { return await ask<T>(method, path, headers, body, path === STATUS ? STATUS_MS : CALL_MS); }
    catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // It said no.
      if (!code || !LOST.test(code)) throw error;
      // Not ours to end, or somebody has just ended it. Where nobody listens any more, one that was there before us is gone.
      const gone = this.broke || (this.running && !this.child && code === "ECONNREFUSED");
      if (!gone && (!this.child || !this.running)) throw Error(t("Lost connection to the remote helper. Reconnect to continue."));
      // Slow with one thing, as with a large file, is not hung. One that cannot even say how it is would let nobody in any more.
      if (!gone && code === SILENT && path !== STATUS && await ask("GET", STATUS, {}, undefined, STATUS_MS / 2).then(() => true, () => false)) throw error;
      const why = code === SILENT ? t("Remote helper stopped responding and was closed. Reconnect to continue.") : t("Remote helper closed unexpectedly. Reconnect to continue.");
      this.stop(false, why);
      throw new Broke(why);
    }
  }
  /** TailRemote: windows/host/HostRoutes.cpp `Get("/api/status"` `addArr("displays")` `"pixelWidth"` `"pixelHeight"` `"primary"` */
  private async displays() {
    const { displays } = await this.api<{ displays: Screen[] }>("GET", STATUS);
    if (!displays?.length) throw Error(t("No monitor found on this PC."));
    return displays.map(({ id, pixelWidth, pixelHeight, primary }) => ({ id, width: pixelWidth, height: pixelHeight, main: primary }));
  }

  // A session: begin, another monitor, less data, end. Then the clipboard.
  // TailRemote: windows/host/HostSessionRoutes.cpp `Post("/api/offer"` `"displayID"` `"codec"` `"audio"` `"showCursor"` `"clientId"` `"maxBitrateMbps"` `"maxWidth"` `"maxHeight"`
  // TailRemote: windows/host/HostSessionRoutes.cpp `"sessionID"` `Post("/api/sessions/{session}/display"` `"displayId"` `Post("/api/sessions/{session}/stream"` `"updateBitrate"` `Delete("/api/sessions/{session}"`
  // TailRemote: windows/host/HostSessionRoutes.cpp `Get("/api/clipboard"` `Post("/api/clipboard"` `Post("/api/files/upload"` `"X-Filename"` `"X-Transfer-Id"` `"X-Destination"`
  async open(sdp: string, quality: Quality, old?: string, most: number = QUALITIES[quality].mbps) {
    await this.wake();
    if (old) void this.close(old);
    const displays = await this.displays(), display = (displays.find(({ main }) => main) ?? displays[0]).id, { fps, side } = QUALITIES[quality];
    const answer = await this.api<{ sdp: string; sessionID: string }>("POST", "/api/offer", {
      sdp, displayID: display, codec: "H264", audio: true, showCursor: false, clientId: "paseo", fps, maxBitrateMbps: most, ...side ? { maxWidth: side, maxHeight: side } : {},
    });
    this.sessions.set(answer.sessionID, Date.now());
    // Ended meanwhile. Someone's own TailRemote goes on and would keep it.
    if (!this.running) void this.close(answer.sessionID);
    return { sdp: everyAddress(answer.sdp, localAddresses()), program: this.program, session: answer.sessionID, display, displays };
  }
  private of(session: string, what = "") { return `/api/sessions/${encodeURIComponent(session)}${what}`; }
  async show(session: string, display: string): Promise<RemoteScreens> {
    await this.wake();
    await this.api("POST", this.of(session, "/display"), { displayId: display });
    return { display, displays: await this.displays() };
  }
  /** Frames a second (30 or 60) and the most megabits, while it runs. */
  async tune(session: string, fps: number, mbps: number) {
    await this.wake();
    await this.api("POST", this.of(session, "/stream"), { fps, updateBitrate: true, maxBitrateMbps: Math.max(1, Math.round(mbps)) });
  }
  /** What was copied on the PC. */
  async copied() { await this.wake(); return (await this.api<{ text?: string }>("GET", "/api/clipboard")).text; }
  /** Puts text or files into the PC's clipboard. A single picture can then be pasted as one, too. */
  async copy(what: { text: string } | { files: string[] }) { await this.wake(); await this.api("POST", "/api/clipboard", what); }
  /** Brings a file to where the clipboard's files are kept on the PC, and tells what it is called there. */
  async bring(id: string, name: string, data: Buffer) {
    await this.wake();
    const { path, name: called } = await this.api<{ path?: string; name: string }>("POST", "/api/files/upload", data, { "X-Filename": encodeURIComponent(name), "X-Transfer-Id": id, "X-Destination": "clipboard" });
    return path || `${id}/${called}`;
  }
  /** Also one from before this plugin was started again. */
  async close(session: string) {
    if (this.sessions.delete(session) || this.running) await (this.closing = Promise.all([this.closing, this.api("DELETE", this.of(session)).catch(() => {})]).then(() => {}));
  }
}

/** Before it is installed as a service: that one reads its settings once, and must know a token nobody can guess. Gives what undoes it. */
export async function prepareService() {
  await Promise.all([tailnet(), ending]);
  // Putting back what was there before the last session may still be waiting for the file. Done later, it would take the new token away again.
  clearTimeout(again);
  await tidy();
  await mkdir(data(""), { recursive: true });
  const { directNetwork: before = NOBODYS } = settings();
  write({ enabled: false, port: await freePort(), token: newToken() });
  return () => write(before);
}

function answers(port: number) {
  return new Promise<boolean>(resolve => {
    const asked = request({ host: "127.0.0.1", port, path: "/api/device", timeout: 1500 }, response => { response.resume(); resolve(true); });
    asked.on("timeout", () => asked.destroy()).on("error", () => resolve(false)).end();
  });
}
function call<T>(port: number, method: string, path: string, headers: Record<string, string>, body?: object, wait = CALL_MS): Promise<T> {
  const sent = Buffer.isBuffer(body) ? body : body && JSON.stringify(body), type = sent === body ? "application/octet-stream" : "application/json";
  return new Promise((resolve, reject) => {
    const asked = request({
      host: "127.0.0.1", port, path, method, timeout: wait,
      headers: { ...headers, ...sent ? { "Content-Type": type, "Content-Length": Buffer.byteLength(sent) } : {} },
    }, response => {
      const parts: Buffer[] = [];
      response.on("data", part => parts.push(part)).on("error", reject).on("end", () => {
        let answer: T & { error?: string };
        try { answer = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}"); } catch { return reject(Error(t("Couldn't read the response from the remote helper."))); }
        if ((response.statusCode ?? 500) >= 300) return reject(Error(t("Remote helper: {0}", answer.error ?? response.statusCode)));
        resolve(answer);
      });
    });
    asked.on("timeout", () => asked.destroy(Object.assign(Error(t("Remote helper isn't responding.")), { code: SILENT }))).on("error", reject).end(sent);
  });
}
