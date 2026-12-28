// Shows H.264 pictures that come as messages, for a session relayed by Paseo. WebCodecs draws each one at once;
// where a page may not use it, the browser's video player gets the same pictures wrapped as an endless MP4.
const box4 = (type, ...parts) => {
  const size = parts.reduce((sum, part) => sum + part.length, 8), out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let at = 8;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};
const u32 = (...values) => { const out = new DataView(new ArrayBuffer(values.length * 4)); values.forEach((value, i) => out.setUint32(i * 4, value)); return new Uint8Array(out.buffer); };
const u16 = (...values) => new Uint8Array(values.flatMap(value => [value >> 8 & 255, value & 255]));
const zeros = count => new Uint8Array(count);
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

/** The parts of a picture, each behind its length. */
function nals(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.length), out = [];
  for (let at = 0; at + 4 <= data.length;) { const size = view.getUint32(at); out.push(data.subarray(at + 4, at + 4 + size)); at += 4 + size; }
  return out;
}
function avcConfig(sps, pps) { return new Uint8Array([1, sps[1], sps[2], sps[3], 255, 225, ...u16(sps.length), ...sps, 1, ...u16(pps.length), ...pps]); }
const mp4Start = (config, width, height, fps) => mp4Track(fps, "vide", box4("vmhd", u32(1, 0, 0)),
  box4("avc1", zeros(6), u16(1), zeros(16), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), zeros(32), u16(24, 0xffff), box4("avcC", config)), width, height);
/** Opus in stereo, at 48 kHz as always. */
const mp4Sound = () => mp4Track(48000, "soun", box4("smhd", u32(0, 0)),
  box4("Opus", zeros(6), u16(1), zeros(8), u16(2, 16, 0, 0), u32(48000 << 16 >>> 0), box4("dOps", Uint8Array.of(0, 2), u16(0), u32(48000), Uint8Array.of(0, 0, 0))));
/** The beginning of an endless MP4 with one track. `ticks` a second are what its times count. */
function mp4Track(ticks, handler, header, entry, width = 0, height = 0) {
  const none = type => box4(type, u32(0, 0));
  const table = box4("stbl", box4("stsd", u32(0, 1), entry), none("stts"), none("stsc"), box4("stsz", u32(0, 0, 0)), none("stco"));
  const name = new TextEncoder().encode("isom");
  return [box4("ftyp", name, u32(512), name, new TextEncoder().encode("avc1")), box4("moov",
    box4("mvhd", u32(0, 0, 0, ticks, 0, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, zeros(24), u32(2)),
    box4("trak", box4("tkhd", u32(7, 0, 0, 1, 0, 0, 0, 0), u16(0, 0, handler === "soun" ? 0x100 : 0, 0), MATRIX, u32(width << 16 >>> 0, height << 16 >>> 0)),
      box4("mdia", box4("mdhd", u32(0, 0, 0, ticks, 0), u16(0x55c4, 0)), box4("hdlr", u32(0, 0), new TextEncoder().encode(handler), zeros(13)),
        box4("minf", header, box4("dinf", box4("dref", u32(0, 1), box4("url ", u32(1)))), table))),
    box4("mvex", box4("trex", u32(0, 1, 1, 0, 0, 0))))];
}
// The layout never changes. Copy a header once per picture, then fill the six
// variable fields. Offsets below are relative to the start of their MP4 boxes.
const mfhd = box4("mfhd", u32(0, 0));
const tfhd = box4("tfhd", u32(0x020000, 1));
const tfdt = box4("tfdt", u32(0, 0));
const trun = box4("trun", u32(0x000701, 1, 0, 0, 0, 0));
const fragment = box4("moof", mfhd, box4("traf", tfhd, tfdt, trun));
const mediaHeader = new Uint8Array(fragment.length + 8);
mediaHeader.set(fragment);
mediaHeader.set(box4("mdat"), fragment.length);
const decodeAt = 8 + mfhd.length + 8 + tfhd.length, runAt = decodeAt + tfdt.length;
new DataView(mediaHeader.buffer).setUint32(runAt + 16, mediaHeader.length);
function mp4Picture(number, time, length, key, data) {
  const header = mediaHeader.slice(), view = new DataView(header.buffer);
  view.setUint32(8 + 12, number);
  view.setUint32(decodeAt + 12, time);
  view.setUint32(runAt + 20, length);
  view.setUint32(runAt + 24, data.length);
  view.setUint32(runAt + 28, key ? 0x02000000 : 0x01010000);
  view.setUint32(fragment.length, 8 + data.length);
  return [header, data];
}
const joined = parts => { if (parts.length === 1) return parts[0]; const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.length; } return out; };

/** How long an Opus packet is, in samples. Its first byte tells. */
function opusTicks(data) {
  const mode = data[0] >> 3, frame = mode < 12 ? [480, 960, 1920, 2880][mode & 3] : mode < 16 ? [480, 960][mode & 1] : [120, 240, 480, 960][mode & 3];
  return frame * [1, 2, 2, data[1] & 63][data[0] & 3];
}
/** Sound for browsers without WebCodecs. */
function remoteSound() {
  const player = new Audio(), source = new MediaSource();
  let buffer, queue = mp4Sound(), number = 0, time = 0;
  const feed = () => { if (buffer && !buffer.updating && queue.length) try { buffer.appendBuffer(joined(queue)); queue = []; } catch { queue = []; } };
  source.addEventListener("sourceopen", () => {
    URL.revokeObjectURL(player.src);
    buffer = source.addSourceBuffer('audio/mp4; codecs="opus"');
    buffer.addEventListener("updateend", () => {
      const end = buffer.buffered.length ? buffer.buffered.end(buffer.buffered.length - 1) : 0;
      // Behind by more than this is caught up at once; a little is kept so that gaps are not heard.
      if (end - player.currentTime > .4) player.currentTime = end - .1;
      if (player.currentTime > 60 && !queue.length && buffer.buffered.start(0) < player.currentTime - 40) return buffer.remove(0, player.currentTime - 20);
      feed();
    });
    feed();
  });
  player.src = URL.createObjectURL(source);
  player.play().catch(() => {});
  return {
    player,
    push(data) { const ticks = opusTicks(data); if (!ticks) return; queue.push(...mp4Picture(++number, time, ticks, true, data)); time += ticks; feed(); },
    close() { player.pause(); player.removeAttribute("src"); },
  };
}

// A media tick is a picture.
/** `size` tells how large the picture is, for browsers that want to know before the first one. */
function remotePlayer({ video, canvas, fps, size, onShown, onLost, simple = typeof VideoDecoder === "undefined" }) {
  let decoder, codec, config, source, buffer, queue = [], number = 0, time = 0, pruneAt = 60, idle, lost = false;
  const player = { frames: 0, simple, push, close };
  const paint = canvas.getContext("2d", { alpha: false });

  function lose() { if (!lost) { lost = true; onLost(); } }
  /** `stamp` is the picture's time on the PC, told back once it is shown. */
  function push(data, key, stamp) {
    if (key) {
      const parts = nals(data), sps = parts.find(part => (part[0] & 31) === 7), pps = parts.find(part => (part[0] & 31) === 8);
      if (sps && pps) {
        const next = avcConfig(sps, pps);
        if (!config || next.length !== config.length || next.some((value, i) => value !== config[i])) {
          config = next;
          codec = "avc1." + [...sps.subarray(1, 4)].map(value => value.toString(16).padStart(2, "0")).join("");
          player.simple ? openSource() : openDecoder();
        } else if (lost) player.simple ? openSource() : openDecoder();
      }
    }
    if (!config || (lost && !key)) return;
    lost = false;
    if (!player.simple) {
      try { decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: stamp, data })); } catch { lose(); }
      return;
    }
    onShown(stamp);
    queue.push(...mp4Picture(++number, time++, 1, key, data));
    feed();
  }
  function openDecoder() {
    try { decoder?.close(); } catch { /* Closed by its error. */ }
    const mine = decoder = new VideoDecoder({
      output(frame) {
        if (mine === decoder) {
          if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) { canvas.width = frame.displayWidth; canvas.height = frame.displayHeight; }
          paint.drawImage(frame, 0, 0);
          player.frames++;
          onShown(frame.timestamp);
        }
        frame.close();
      },
      error() {
        if (mine !== decoder) return;
        // This device's decoder will not have it: the other way from now on.
        if (!player.frames && typeof MediaSource !== "undefined") { player.simple = canvas.hidden = true; config = undefined; }
        lose();
      },
    });
    decoder.configure({ codec, description: config, optimizeForLatency: true });
  }
  function openSource() {
    // A new monitor can have a different H.264 configuration. Reuse the current media
    // timeline when the decoder supports it, so changing resolution doesn't blank the video.
    if (!lost && buffer && source.readyState === "open" && buffer.codec === codec) {
      queue.push(...mp4Start(config, ...size(), fps));
      return;
    }
    clearTimeout(idle);
    const mine = source = new MediaSource(), type = `video/mp4; codecs="${codec}"`;
    buffer = undefined;
    queue = [joined(mp4Start(config, ...size(), fps))];
    time = 0;
    pruneAt = 60;
    source.addEventListener("sourceopen", () => {
      if (mine !== source || buffer) return;
      URL.revokeObjectURL(video.src);
      buffer = source.addSourceBuffer(type);
      buffer.codec = codec;
      buffer.addEventListener("updateend", () => { if (mine === source) { follow(); feed(); } });
      buffer.addEventListener("error", () => { if (mine === source) { config = undefined; lose(); } });
      feed();
    });
    video.src = URL.createObjectURL(source);
    video.play().catch(() => {});
  }
  function feed() {
    if (!buffer || buffer.updating || !queue.length) return;
    clearTimeout(idle);
    try { buffer.appendBuffer(joined(queue)); queue = []; } catch { config = undefined; lose(); }
  }
  /** The newest picture, at once. */
  function follow() {
    const end = buffer.buffered.length ? buffer.buffered.end(buffer.buffered.length - 1) : 0;
    if (end - video.currentTime > .1) video.currentTime = end - 1 / fps;
    if (video.paused) {
      // endOfStream leaves the element ended. play() there starts over from 0, showing an old picture.
      if (video.ended) video.currentTime = Math.max(0, end - 1.5 / fps);
      video.play().catch(() => {});
    }
    // remove() fires updateend too. Advance the threshold before it can call us back.
    if (video.currentTime >= pruneAt && !buffer.updating && !queue.length) {
      pruneAt = video.currentTime + 40;
      try { buffer.remove(0, video.currentTime - 20); return; } catch { /* The browser may already have trimmed it. */ }
    }
    // The player keeps the last picture back in case more follow. Told that this is the end, it shows it.
    clearTimeout(idle);
    idle = setTimeout(() => { if (source?.readyState === "open" && !buffer.updating && !queue.length) try { source.endOfStream(); } catch { /* More came. */ } }, 130);
  }
  function close() {
    clearTimeout(idle);
    try { decoder?.close(); } catch { /* Closed by its error. */ }
    decoder = source = buffer = config = undefined;
    queue = [];
    video.removeAttribute("src");
  }
  return player;
}

// ---- Sound ----
/** A direct connection plays it by itself. Relayed it comes as Opus packets: decoded here, or as an endless MP4 without WebCodecs. */
const audio = {
  start() {
    if (link?.relayed && typeof AudioDecoder !== "undefined" && !simplePlayer) {
      this.context ??= new AudioContext({ sampleRate: 48000 });
      this.context.resume();
      this.next = 0;
    }
    link?.sound?.(true);
  },
  stop(tell) {
    if (tell) link?.sound?.(false);
    try { this.decoder?.close(); } catch { /* Closed by an error. */ }
    this.decoder = undefined;
    this.context?.suspend();
    this.simple?.close();
    this.simple = undefined;
  },
  /** Made again after an error, as one bad packet must not end the sound for good. */
  open() {
    const decoder = new AudioDecoder({ output: data => { this.play(this.read(data)); data.close(); }, error: () => { if (this.decoder === decoder) this.decoder = undefined; } });
    decoder.configure({ codec: "opus", sampleRate: 48000, numberOfChannels: 2 });
    return decoder;
  },
  packet(data, stamp) {
    if (!sound) return;
    if (typeof AudioDecoder === "undefined" || simplePlayer) return (this.simple ??= remoteSound()).push(data);
    (this.decoder ??= this.open()).decode(new EncodedAudioChunk({ type: "key", timestamp: Math.round(stamp / 48 * 1000), data }));
  },
  read(data) {
    const buffer = this.context.createBuffer(data.numberOfChannels, data.numberOfFrames, data.sampleRate);
    for (let channel = 0; channel < data.numberOfChannels; channel++) data.copyTo(buffer.getChannelData(channel), { planeIndex: channel, format: "f32-planar" });
    return buffer;
  },
  play(buffer) {
    const now = this.context.currentTime;
    // Late by more than this is caught up at once; a little is kept so that gaps are not heard.
    if (this.next < now || this.next > now + .25) this.next = now + .06;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    source.start(this.next);
    this.next += buffer.duration;
  },
};
