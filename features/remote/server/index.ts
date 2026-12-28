import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { QUALITIES, remoteAdminRpc, remoteAliveRpc, remoteBlankRpc, remoteClipboardRpc, remoteEndRpc, remoteFileRpc, remoteOpenRpc, remotePowerRpc, remoteRelaySubscription, remoteRestRpc, remoteSendRpc, remoteShowRpc, remoteWakeRpc } from "../shared";
import { FILES } from "../shared/tailremote";
import { workerPath } from "../../../core/server/workers";
import type { FeatureServer, ServerFeature } from "../../../core/server/features";
import type { Note } from "../../../core/shared/features";
import { Front } from "./front";
import { Broke, Host, program, serviceRuns, tidy, within } from "./host";
import { approve, approved, behind, Curtain, power, renew } from "./pc";
import type { Relay } from "./relay";
import { t } from "../../../core/shared/words";

// A normal dynamic import still puts werift into the single bundle Paseo parses
// on every plugin load. Git installs and runtime ZIPs carry it as a file of its own.
declare const PLUGIN_RELAY: string | undefined;
async function loadRelay(): Promise<typeof import("./relay")> {
  if (typeof PLUGIN_RELAY === "undefined") return import("./relay");
  const file = workerPath(PLUGIN_RELAY);
  return createRequire(file)(file);
}

/** For whoever looks for a fault afterwards, in Paseo's log. Nothing of what was seen or lets someone in. */
const log = (what: string) => console.info("[remote] " + what);

/** The service is looked after once the plugin has started and nobody has come back for so long. Whoever connects just then waits a little. */
const QUIET_MS = 30_000, WAIT_MS = 25_000;

export function registerRemote(server: FeatureServer) {
  let host: Host | undefined;
  const relays = new Map<string, Relay>(), curtain = new Curtain(), front = new Front();
  let asking = false, refused: string | undefined;
  /** Files on their way to the PC's clipboard, by their transfer, and only until the session ends. `at` is when the last piece came. */
  const coming = new Map<string, { files: string[]; pieces: Buffer[]; bytes: number; at: number }>();
  const stop = () => host?.stop(), leave = () => host?.stop(true);
  // Paseo's daemon may end without a goodbye. What it cannot even tell this program is done at the next start.
  process.once("exit", leave);
  Promise.resolve().then(tidy).catch(() => {});

  let renewing: Promise<void> | undefined, quiet: NodeJS.Timeout | undefined;
  /** An approved service is a copy of its own, which an update of the plugin does not reach. */
  const freshen = () => {
    clearTimeout(quiet);
    quiet = setTimeout(() => {
      if (!host) renewing ??= renew().then(done => { if (done) log(t("TailRemote service {0}", done)); }, (error: Error) => log(t("Failed to update TailRemote service: {0}", error.message))).finally(() => { renewing = undefined; });
    }, QUIET_MS) as unknown as NodeJS.Timeout;
    quiet.unref();
  };
  const off = () => { stop(); clearTimeout(quiet); };
  server.onEnable(freshen);
  server.onDisable(off);
  /** Another program now would keep the new service from starting. */
  async function begin() {
    if (renewing) await within(WAIT_MS, renewing);
    if (renewing) throw Error(t("Updating TailRemote. Reconnect shortly."));
    return started();
  }
  /** One for every viewer. Each has its own monitor and quality. */
  function started() {
    if (host) return host;
    // It would be in the way of the service that is just being installed.
    if (asking) throw Error(t("Waiting for you to select Yes in the admin prompt on your PC."));
    const since = Date.now(), current = host = new Host(why => {
      log(t("Stopped: {0}", why));
      if (host !== current) return;
      host = undefined;
      coming.clear();
      void curtain.set(false);
      void front.set(false);
      for (const relay of relays.values()) relay.close();
      freshen();
    });
    void front.set(true);
    current.wake().then(() => log(t("Started in {0}ms", Date.now() - since)), () => {});
    return current;
  }
  const running = () => { if (!host) throw Error(t("Remote session ended.")); return host; };

  server.handle(remoteWakeRpc, async () => { await (await begin()).wake(); return {}; });
  /** Who has asked to be let in and has no session yet. */
  const entering = new Set<{ viewer?: string }>();
  // What broke down while it was asked is started anew at once: the viewer would only be told to press the same button again.
  server.handle(remoteOpenRpc, async ({ sdp, quality, viewer, old, why }) => {
    if (why) log(t("Previous session: {0}", why));
    const one = { viewer };
    entering.add(one);
    try { return await (await begin()).open(sdp, quality, old).catch(error => { if (error instanceof Broke) return started().open(sdp, quality); throw error; }); }
    finally { entering.delete(one); }
  });
  server.handle(remoteShowRpc, ({ session, display }) => running().show(session, display));
  server.handle(remoteRestRpc, async ({ session, quality, rest }) => {
    const { fps, mbps } = QUALITIES[quality], current = running();
    if ([...relays.values()].some(relay => relay.rest(session, rest))) return {};
    await current.tune(session, rest ? 30 : fps, rest ? 1 : mbps);
    return {};
  });
  server.handle(remoteEndRpc, async ({ session, left, viewer }) => {
    const current = host, closed = session && current?.close(session);
    // The black screen, too, is only for as long as someone watches. Not after the session has closed, which may take a second:
    // whoever connects again by then would be in the program that is ended here.
    if (left && !current?.watched && ![...entering].some(other => other.viewer !== viewer)) current?.stop(false, t("Disconnect"));
    await closed;
    return {};
  });
  server.stream(remoteRelaySubscription, async ({ id, quality, old, why }, push, signal) => {
    if (signal.aborted) return;
    if (why) log(t("Previous session: {0}", why));
    const current = await begin(), { Relay } = await loadRelay();
    if (signal.aborted || current !== host) return;
    relays.get(id)?.close();
    const relay = new Relay(current, quality, push, old);
    relays.set(id, relay);
    try { await relay.run(signal); } finally { if (relays.get(id) === relay) relays.delete(id); }
  });
  server.handle(remoteSendRpc, ({ id, seq, items, got, held }) => {
    const relay = relays.get(id);
    relay?.receive(seq, items, got, held);
    return { running: !!relay };
  });
  server.handle(remoteAliveRpc, ({ session }) => { host?.touch(session); return { running: !!host }; });
  server.handle(remoteAdminRpc, async ({ install }) => {
    if (install && !await approved() && !asking) {
      asking = true;
      refused = undefined;
      stop();
      // Not waited for: nobody may be at the PC for minutes, and a call from a phone does not last that long.
      approve().catch((error: Error) => { refused = error.message; }).finally(() => { asking = false; });
    }
    const installed = !asking && await approved();
    return { installed, asking, error: refused, blocked: installed ? undefined : front.blocked, blank: curtain.on };
  });
  server.handle(remoteClipboardRpc, async ({ write }) => {
    if (write === undefined) return { text: await running().copied() };
    await running().copy({ text: write });
    return {};
  });
  server.handle(remoteFileRpc, async ({ id, name, piece, first, last, done }) => {
    const current = running();
    // A phone waits half a minute for each piece. Then it has given up, and up to 32 MB would stay here.
    if (first) for (const [other, { at }] of coming) if (Date.now() - at > 60_000) coming.delete(other);
    if (first && !coming.has(id)) coming.set(id, { files: [], pieces: [], bytes: 0, at: 0 });
    const mine = coming.get(id), data = Buffer.from(piece, "base64");
    // The session it began in is over, and half a file must not be pasted as a whole one.
    if (!mine) throw Error(t("Connection dropped while sending the file. Send it again."));
    mine.at = Date.now();
    if (first) { mine.pieces = []; mine.bytes = 0; }
    mine.pieces.push(data);
    if ((mine.bytes += data.length) > FILES.most << 20) { coming.delete(id); throw Error(t("Files can be up to {0} MB.", FILES.most)); }
    if (last) mine.files.push(await current.bring(id, name, Buffer.concat(mine.pieces.splice(0))));
    if (!done) return {};
    coming.delete(id);
    await current.copy({ files: mine.files });
    return {};
  });
  server.handle(remotePowerRpc, async ({ action }) => { await power(action); return {}; });
  server.handle(remoteBlankRpc, async ({ on }) => { if (on) running(); await curtain.set(on); return { on: curtain.on }; });
  return () => { process.off("exit", leave); off(); };
}

async function note(): Promise<Note> {
  if (!existsSync(program())) return { bad: true, text: t("Remote helper is missing. Reinstall the plugin.") };
  if (behind()) return { bad: true, text: t("TailRemote is out of date. Update it from the TailRemote window on your PC.") };
  return { bad: false, text: t("Admin windows and lock screen control {0}", await serviceRuns() ? t("enabled") : t("unavailable")) };
}
export const remote: ServerFeature = { id: "remote", register: registerRemote, note };
