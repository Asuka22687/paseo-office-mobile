import { RTCPeerConnection, RTCRtpCodecParameters, useH264, useNACK, useOPUS, usePLI, useTransportWideCC, useTWCC, type RTCDataChannel, type RtpPacket } from "werift";
import { Down, Up } from "../shared/channel";
import type { Quality } from "../shared";
import { channels, QUALITIES, wholeScreen, words } from "../shared/tailremote";
import type { Host } from "./host";
import { t } from "../../../core/shared/words";

const CONNECT_MS = 12_000;
/** Pictures are skipped once one takes this much longer than the way itself and a whole one, which has to come after a gap. */
const LATE_MS = 250;
/** How often the viewer tells what it got. Each time costs a phone as much as a picture. */
const TOLD_MS = 100;
/** From these megabits on the pictures come 60 times a second, which costs a phone more than their bytes. */
const FAST_MBPS = 3;
/** More than a phone's radio makes by itself: something is piling up. For `LASTING_MS` it does behind a single large picture, too. */
const PILING_MS = 60, LASTING_MS = 1000;
const FLOOR_MS = 10_000;
/** What the way is taken to need until its first answer. A phone that is lost before that would be sent pictures for as long as Paseo does not notice. */
const UNKNOWN_MS = 1000;
/** Its viewer is gone. The engine waits no longer for anyone either (host.ts), but another viewer keeps that one going. */
const SILENT_MS = 45_000;
/**
 * Until it is known what fits through. The engine never makes a whole picture larger than half a second of the rate it was
 * opened with: 450 KB at its own first rate, for which Paseo's relay in Singapore and a phone that decrypts it need a second.
 */
const START_MBPS = 2;
/** One picture of a large screen comes as a burst of hundreds of packets. Windows keeps 64 KB, which is less than that. */
const SOCKET_BYTES = 8 * 1024 * 1024;

/** Puts RTP packets back in order and H.264 pictures back together, each part behind its length. */
export function h264Frames(onFrame: (parts: Buffer[], key: boolean, stamp: number) => void, onLoss: () => void) {
  const waiting = new Map<number, RtpPacket>();
  let next: number | undefined, late: ReturnType<typeof setTimeout> | undefined, parts: Buffer[] = [], split: Buffer[] = [], key = false, broken = true, hole = false, stamp = -1;
  const add = (...nal: Buffer[]) => {
    const type = nal[0][0] & 31;
    // After a loss the beginning of a picture may be missing. Its parameters show that it is there.
    if (type === 7) hole = false;
    if (type === 5) key = !hole;
    // Only parameters and slices: players need nothing else.
    if (type !== 1 && type !== 5 && type !== 7 && type !== 8) return;
    const size = Buffer.alloc(4);
    size.writeUInt32BE(nal.reduce((sum, part) => sum + part.length, 0));
    parts.push(size, ...nal);
  };
  const lose = () => { parts = []; split = []; key = false; broken = hole = true; stamp = -1; };
  const take = ({ header, payload }: RtpPacket) => {
    if (header.timestamp !== stamp) { hole &&= stamp < 0; parts = []; split = []; key = false; stamp = header.timestamp; }
    const type = payload.length ? payload[0] & 31 : 0;
    if (type === 28 && payload.length > 2) {
      if (payload[1] & 128) split = [Buffer.from([(payload[0] & 0xe0) | (payload[1] & 31)])];
      if (split.length) split.push(payload.subarray(2));
      if (payload[1] & 64 && split.length) { add(...split); split = []; }
    } else if (type === 24) {
      for (let at = 1; at + 2 < payload.length;) { const size = payload.readUInt16BE(at); if (size) add(payload.subarray(at + 2, at + 2 + size)); at += 2 + size; }
    } else if (type > 0 && type < 24) add(payload);
    if (!header.marker) return;
    if (key) broken = false;
    if (parts.length && !broken) onFrame(parts, key, stamp);
    parts = [];
    key = false;
  };
  const drain = () => {
    for (let packet; next !== undefined && (packet = waiting.get(next)); next = (next + 1) & 0xffff) { waiting.delete(next); take(packet); }
    // New arrivals behind the same missing packet must not keep postponing recovery.
    if (!waiting.size) { clearTimeout(late); late = undefined; }
    else late ??= setTimeout(skip, 120);
  };
  /** What is missing will not come any more. A burst leaves many holes, and waiting for each would never catch up. */
  const skip = () => {
    late = undefined;
    const from = next!, rest = [...waiting].sort(([a], [b]) => ((a - from) & 0xffff) - ((b - from) & 0xffff));
    waiting.clear();
    for (const [seq, packet] of rest) {
      if (seq !== next) lose();
      next = (seq + 1) & 0xffff;
      take(packet);
    }
    if (broken) onLoss();
  };
  return {
    packet(packet: RtpPacket) {
      const { sequenceNumber: seq } = packet.header;
      next ??= seq;
      if (((seq - next) & 0xffff) > 0x8000) return;
      // Most packets on loopback are already in order.
      if (seq === next && !waiting.size) { next = (seq + 1) & 0xffff; take(packet); return; }
      waiting.set(seq, packet);
      drain();
    },
    close() { clearTimeout(late); waiting.clear(); },
  };
}

/**
 * The way to the viewer, seen from here: Paseo queues whatever it is given, so only the viewer's answers tell. What counts is
 * how much longer than the shortest round trip a picture takes, as Paseo's relay alone may be 40 or 400 ms away. The host only
 * sees the short way to this relay and has to be told how many megabits a second fit through.
 */
export class Way {
  private readonly flying: { until: number; at: number }[] = [];
  private sent = 0;
  private got = 0;
  /** The shortest round trip of the last ten to twenty seconds. A phone changes its way. */
  private floors = [Infinity, Infinity];
  private since = 0;
  /** What came through while something was waiting: bytes, and the time they took. */
  private bytes = 0;
  private time = 0;
  private waits = 0;
  /** Bytes a ms that came through when it was last measured. */
  private pace = START_MBPS * 125;
  private heardAt = 0;
  private now: number;
  private before = 0;
  /** What the host should be told. */
  mbps: number;
  private grownAt = 0;
  private cutAt = 0;
  private used = 0;

  constructor(private readonly most: number) { this.now = this.mbps = Math.min(most, START_MBPS); }

  private get floor() { return Math.min(...this.floors); }
  send(bytes: number, at: number) { this.flying.push({ until: this.sent += bytes, at }); this.used += bytes; }
  /** How long this many bytes take, in ms. */
  takes(bytes: number) { return bytes / this.pace; }
  /** Whether no more is on its way than the way itself holds. A whole picture asked for now comes just behind it. */
  get free() { return !this.flying.length || this.flying.at(-1)!.at - this.flying[0].at <= this.floor; }
  /** How long the oldest picture on its way takes beyond what the way itself does. */
  late(at: number) { return this.flying.length ? Math.max(0, at - this.flying[0].at - (this.floor < Infinity ? this.floor : UNKNOWN_MS)) : 0; }

  /** A round trip of anything. */
  trip(took: number, at: number) {
    if (at - this.since > FLOOR_MS) { this.floors = [this.floors[1], Infinity]; this.since = at; }
    this.floors[1] = Math.min(this.floors[1], took);
  }
  heard(got: number, at: number) {
    if (got <= this.got) return;
    let sentAt = at;
    while (this.flying.length && this.flying[0].until <= got) sentAt = this.flying.shift()!.at;
    const trip = at - sentAt;
    this.trip(trip, at);
    const waited = trip - this.floor;
    if (waited > PILING_MS) {
      if (!this.time) { this.before = this.now; this.waits = at; }
      // Older measurements fade: a phone's bandwidth changes within moments.
      const passed = Math.max(1, Math.min(waited, at - this.heardAt)), keep = Math.exp(-passed / 100);
      this.bytes = this.bytes * keep + got - this.got;
      this.time = this.time * keep + passed;
      this.pace = this.bytes / this.time;
      if (this.time > 80) this.cut(at);
    } else this.bytes = this.time = 0;
    this.got = got;
    this.heardAt = at;
  }
  private cut(at: number) {
    this.cutAt = at;
    // Less than what fits, or every whole picture would hold up those after it. One stall of the radio halves it at most:
    // what really became slower is heard of again at once, and what comes fast after a stall counts.
    const least = at - this.waits > LASTING_MS ? 1 : Math.min(this.now, START_MBPS);
    this.now = Math.max(least, this.now / 2, Math.min(this.before, .75 * this.pace / 125));
  }
  /** Whether the host should be told something else than before. */
  rate(at: number) {
    // Only what was really used up shows that there may be room for more, and only after a round trip whether it was too much.
    if (at - this.grownAt >= Math.max(this.cutAt ? 1000 : 500, 2 * this.floor)) {
      if (at - this.cutAt > 2000 && this.used * 8 / 1000 / (at - this.grownAt) > this.now * .5) this.now = Math.min(this.most, this.now * (this.cutAt ? 1.25 : 1.5));
      this.grownAt = at;
      this.used = 0;
    }
    const mbps = Math.max(1, Math.floor(this.now));
    if (mbps === this.mbps) return false;
    this.mbps = mbps;
    return true;
  }
}

/** A viewer on this PC that passes everything on over Paseo's own connection. */
export class Relay {
  private readonly pc: RTCPeerConnection;
  private input?: RTCDataChannel;
  private readonly done: Promise<void>;
  private finish!: (error?: Error) => void;
  private readonly frames;
  private askKey = () => {};
  private asked = 0;
  private session = "";
  private sound = false;
  private skipping = false;
  /** The bytes of the last whole picture. */
  private whole = 0;
  private greeted = 0;
  private heardAt = 0;
  private resting = false;
  private told = Promise.resolve();
  private readonly later = new Map<number, [number, string][]>();
  private nextSeq = 0;
  private gap?: ReturnType<typeof setTimeout>;
  private opening?: ReturnType<typeof setTimeout>;
  private closed = false;
  private readonly way: Way;

  constructor(private readonly host: Host, private readonly quality: Quality, private readonly push: (event: Uint8Array) => Promise<void>, private readonly old?: string) {
    this.done = new Promise((resolve, reject) => { this.finish = error => error ? reject(error) : resolve(); });
    this.done.catch(() => {});
    this.way = new Way(QUALITIES[quality].mbps);
    // transport-cc lets the host grow beyond its first rate, and rtx send again what got lost.
    // The way to TailRemote stays inside this PC. Without servers the library would ask one of Google's for the PC's address.
    this.pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false, headerExtensions: { video: [useTransportWideCC()] }, codecs: { audio: [useOPUS()], video: [
      useH264({ payloadType: 102, rtcpFeedback: [useTWCC(), useNACK(), usePLI()], parameters: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f" }),
      new RTCRtpCodecParameters({ mimeType: "video/rtx", clockRate: 90000, payloadType: 103, parameters: "apt=102" }),
    ] } });
    this.frames = h264Frames((frame, key, stamp) => this.picture(frame, key, stamp), () => this.askKey());
  }

  close() { this.finish(Error(t("Remote session ended."))); }

  /** Settles when the session ends. */
  async run(signal: AbortSignal) {
    const stop = () => this.finish();
    signal.addEventListener("abort", stop, { once: true });
    let meter;
    try {
      if (signal.aborted) return;
      await Promise.race([this.done, this.open()]);
      if (signal.aborted) return;
      meter = setInterval(() => this.report(), 1000);
      await this.done;
    } finally {
      signal.removeEventListener("abort", stop);
      this.closed = true;
      clearTimeout(this.opening);
      clearInterval(meter);
      clearTimeout(this.gap);
      this.frames.close();
      if (this.session) void this.host.close(this.session);
      await this.pc.close().catch(() => {});
    }
  }

  private async open() {
    const { pc } = this, input = pc.createDataChannel(...channels.input);
    pc.connectionStateChange.subscribe(state => { if (state === "failed" || state === "closed" || state === "disconnected") this.finish(Error(t("Remote connection dropped."))); });
    const video = pc.addTransceiver("video", { direction: "recvonly" }), audio = pc.addTransceiver("audio", { direction: "recvonly" });
    video.onTrack.subscribe(track => {
      this.askKey = () => { if (track.ssrc) void video.receiver.sendRtcpPLI(track.ssrc).catch(() => {}); };
      track.onReceiveRtp.subscribe(packet => { try { this.frames.packet(packet); } catch { this.askKey(); } });
    });
    audio.onTrack.subscribe(track => track.onReceiveRtp.subscribe(packet => this.noise(packet)));
    await pc.setLocalDescription(await pc.createOffer());
    hasten(pc);
    if (this.closed) return;
    const { sdp, program, session, display, displays } = await this.host.open(wholeScreen(pc.localDescription!.sdp), this.quality, this.old, this.way.mbps);
    this.session = session;
    if (this.closed) return void this.host.close(session);
    await pc.setRemoteDescription({ type: "answer", sdp });
    if (this.closed) return;
    this.opening = setTimeout(() => this.finish(Error(t("Your PC's firewall is blocking the remote helper. Allow this file.\n{0}", program))), CONNECT_MS);
    if (input.readyState !== "open") await input.stateChanged.watch(state => state === "open");
    clearTimeout(this.opening);
    if (this.closed) return;
    this.input = input;
    input.onMessage.subscribe(data => typeof data === "string" ? this.pass(Down.words, Buffer.from(data)) : this.pass(Down.bytes, data));
    this.tune();
    this.greeted = this.heardAt = Date.now();
    this.pass(Down.hello, Buffer.from(JSON.stringify({ session, display, displays, told: TOLD_MS })));
    // Pictures from before are of no use to a viewer that did not know yet what to do with them.
    this.askKey();
  }

  private pass(kind: number, ...data: Buffer[]) {
    this.push(Buffer.concat([Buffer.from([kind]), ...data])).catch(() => this.finish());
  }

  /** Behind pictures that are this late it would come too late to be played, and pile up on its way to a phone that is gone. */
  private noise({ header, payload }: RtpPacket) {
    if (this.sound && payload.length && this.way.late(Date.now()) < LASTING_MS) this.pass(Down.sound, stamped(header.timestamp), payload);
  }
  private picture(parts: Buffer[], key: boolean, stamp: number) {
    if (!this.input) return;
    const now = Date.now();
    if (this.way.late(now) > LATE_MS + this.way.takes(this.whole)) this.skipping = true;
    // Pictures build on each other: after a gap only a whole one helps.
    if (this.skipping && !(key && this.way.free)) return;
    this.skipping = false;
    // Join NALs and both headers once, only for frames that will actually be sent.
    const packet = Buffer.concat([Buffer.from([Down.video, key ? 1 : 0]), stamped(stamp), ...parts]);
    // The viewer acknowledges payload bytes, excluding the channel byte.
    this.way.send(packet.length - 1, now);
    if (key) this.whole = packet.length;
    this.push(packet).catch(() => this.finish());
  }
  /** One after the other: the host must not be left with a rate from before. */
  private tune() {
    this.told = this.told.then(() => {
      const { mbps } = this.way, { fps } = QUALITIES[this.quality];
      return this.host.tune(this.session, this.resting || mbps < FAST_MBPS ? 30 : fps, this.resting ? 1 : mbps);
    }).catch(() => {});
  }
  /** Nobody looks. Afterwards what fits through is still as much as before. */
  rest(session: string, on: boolean) {
    if (session !== this.session) return false;
    this.resting = on;
    this.tune();
    return true;
  }
  /** Lets the host draw what fits through, and after a gap begin anew as soon as the way is free. */
  private report() {
    const now = Date.now(), changed = this.way.rate(now);
    if (now - this.heardAt > SILENT_MS) this.close();
    if (changed) this.tune();
    if (this.skipping && this.way.free && now - this.asked > 250) { this.asked = now; this.askKey(); }
  }

  /** From the viewer, which got the last of it `held` ms before it said so. Calls overtake each other on the way, so they are put in order. */
  receive(seq: number | undefined, items: [number, string][], got: number, held = 0) {
    // The phone may not know yet that it is over.
    if (this.closed) return;
    const now = this.heardAt = Date.now();
    this.host.touch(this.session);
    // Its first words answer the greeting, which had nothing in its way.
    if (this.greeted) { this.way.trip(now - this.greeted, now); this.greeted = 0; }
    this.way.heard(got, now - held);
    this.report();
    if (seq === undefined || seq < this.nextSeq) return;
    this.later.set(seq, items);
    for (let batch; (batch = this.later.get(this.nextSeq)); this.nextSeq++) {
      this.later.delete(this.nextSeq);
      for (const [kind, data] of batch) this.take(kind, Buffer.from(data, "base64"));
    }
    if (!this.later.size) { clearTimeout(this.gap); this.gap = undefined; }
    else this.gap ??= setTimeout(() => {
      // An unknown gap may be a missing UP. Closing the input channel releases held buttons
      // and keys. Replaying the rest could click or drag at a stale position.
      this.nextSeq = Infinity;
      this.later.clear();
      this.finish(Error(t("Input stream lost sync.")));
    }, 750);
  }
  private take(kind: number, data: Buffer) {
    if (kind === Up.ping) return this.pass(Down.pong, data);
    if (kind === Up.sound) { this.sound = !!data[0]; return; }
    const word = data.toString();
    // The keyframe is asked for in the way that also works before the channel is open.
    if (kind === Up.words && word === words.keyframe) return this.askKey();
    if (this.input?.readyState === "open") try { this.input.send(kind === Up.words ? word : data); } catch { /* Closing. */ }
  }
}

const stamped = (stamp: number) => { const out = Buffer.alloc(4); out.writeUInt32BE(stamp >>> 0); return out; };

type Inside = {
  onStateChange?: { subscribe(run: (state: string) => void): void };
  iceTransport?: { iceGather?: { connection?: { protocols?: { transport?: { socket?: { setRecvBufferSize?(size: number): void } } }[] } } };
};
/** What werift has no options for. Where a later version has these elsewhere, everything still works, only slower. */
function hasten(pc: RTCPeerConnection) {
  const { dtlsTransport } = pc.getTransceivers()[0].receiver as unknown as { dtlsTransport?: Inside };
  // Packets lost in a burst are sent again, which takes time.
  for (const { transport } of dtlsTransport?.iceTransport?.iceGather?.connection?.protocols ?? []) {
    try { transport?.socket?.setRecvBufferSize?.(SOCKET_BYTES); } catch { /* Windows may refuse the size. */ }
  }
  // It gives the other side a second to begin with the channels. TailRemote never does. False means: not ready for it yet.
  const begin = async (tries: number): Promise<void> => {
    const { sctp } = (pc.sctpTransport ?? {}) as unknown as { sctp?: { startPassiveFallbackInit?(): Promise<boolean> } };
    if (tries && await sctp?.startPassiveFallbackInit?.() === false) setTimeout(() => void begin(tries - 1).catch(() => {}), 5);
  };
  dtlsTransport?.onStateChange?.subscribe(state => { if (state === "connected") void begin(50).catch(() => {}); });
}
