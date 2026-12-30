const $ = selector => document.querySelector(selector);
const post = message => parent.postMessage(message, "*");
const video = $("video"), canvas = $("#frame"), cursor = $("#cursor"), stage = $("#stage"), field = $("#field");
// The two ways to the PC: directly, and through Paseo's own connection. Both give the page the same link: `hands` for the
// pointer and keys, word(), ping(), sound() and stop(). What the bytes mean is in features/remote/shared/tailremote.ts (here `Remote`), which
// the PC's relay does not touch either. Nothing after this file knows which way is used or which program is at the other end.
const { channels, words, hands, heard, wholeScreen, isMove, patience, quicker, pace, FILES, KEYS, QUALITIES, PAIR, GLIDE, BORDER, BUZZ, WEAK, Down, Up } = Remote;
const unreachable = message => Object.assign(Error(message), { unreachable: true });

/** The browser's own WebRTC, in the same Wi-Fi or Tailscale. TailRemote: web/session.js `setRemoteDescription` */
async function viaPeer(me, still) {
  const pc = me.pc = new RTCPeerConnection({ iceServers: [] });
  me.got = 0;
  const sure = pc.createDataChannel(...channels.input), fast = pc.createDataChannel(...channels.mouse);
  sure.binaryType = "arraybuffer";
  playVideo(pc, me);
  pc.addTransceiver("audio", { direction: "recvonly" });
  // The program starts while this side still gets ready. The offer tells what went wrong with it.
  ask2pc({ type: "wake" }).catch(() => {});
  await pc.setLocalDescription(await pc.createOffer());
  await waited(pc, "icegatheringstatechange", () => pc.iceGatheringState === "complete", 1200);
  still();
  const answer = await ask2pc({ type: "offer", sdp: wholeScreen(pc.localDescription.sdp), old: lastSession, why: story });
  own(me, answer.session);
  still();
  await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
  const open = ms => waited(sure, "open", () => sure.readyState === "open", ms);
  // Where the PC cannot be reached nothing answers at all. Only a slow way that did gets more time before Paseo's own is taken.
  if (!await open(way === "auto" ? 3000 : 15_000) && !(way === "auto" && /connected|completed/.test(pc.iceConnectionState) && await open(5000)))
    throw unreachable(tr("Direct connection failed. Check Tailscale.\nIf a security app blocks it, allow this file: {0}", answer.program));
  still();
  const lost = lostBy(me);
  pc.onconnectionstatechange = () => { if (/failed|closed/.test(pc.connectionState) && me.live) lost(tr("Disconnected."), "WebRTC " + pc.connectionState); };
  sure.onclose = () => { if (me.live) lost(tr("Disconnected."), tr("Closed by PC")); };
  sure.onmessage = ({ data }) => {
    const said = heard(typeof data === "string" ? data : new Uint8Array(data));
    if (link === me) hear(said); else (me.said ??= []).push(said);
  };
  return Object.assign(me, {
    hands: hands(bytes => { if (sure.readyState === "open") sure.send(bytes); }, bytes => { if (fast.readyState === "open" && !fast.bufferedAmount) fast.send(bytes); }),
    word(text) { if (sure.readyState === "open") sure.send(text); },
    sound(on) { video.muted = !on; },
    // The host has no ping of its own. The connection's checks tell the same, and that something came: the browser calls it connected for seconds after the PC has gone.
    ping() {
      const { looked } = me;
      pc.getStats().then(all => {
        // What was counted before the phone slept says nothing about now.
        if (me.looked !== looked) return;
        const pairs = [...all.values()].filter(({ type }) => type === "candidate-pair"), got = pairs.reduce((sum, { bytesReceived = 0, responsesReceived = 0 }) => sum + bytesReceived + responsesReceived, 0);
        // The PC answers at all its addresses, and more than one may work. TailRemote: web/rtc-stats.js `selectedCandidatePairId` `r.selected`
        const used = all.get([...all.values()].find(({ type }) => type === "transport")?.selectedCandidatePairId) ?? pairs.find(({ selected }) => selected) ?? pairs.find(({ nominated, state }) => nominated && state === "succeeded");
        const news = me.got !== undefined && got !== me.got, { currentRoundTripTime: took = 0, remoteCandidateId } = used ?? {};
        me.got = got;
        if (!news) return;
        me.heard = performance.now();
        // Tailscale goes its own ways, some of them slow ones through its servers. Whoever looks at the delay should know that it is there.
        me.over = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(all.get(remoteCandidateId)?.address ?? "") ? "Tailscale" : "";
        // A check that was on its way while the phone slept took as long as that.
        if (took * 1000 < me.heard - (me.looked ?? 0)) { me.delay = took * 1000; settle(me); }
      }, () => {});
    },
  }), answer;
}
/** The app says that it is over when this page goes with its screen. One that is only tried behind the picture ends by itself. */
function own(me, session = me.session) {
  me.session = session;
  if (link === me) post({ type: "session", session });
}
/** Of the link before this one. The PC may not know yet that it is lost, and would go on drawing for it and hold what was pressed. */
let lastSession;

/** Every few seconds, as each change is a small jerk itself. */
function settle(me) {
  const wait = patience(me.delay), now = performance.now();
  if (wait === undefined || wait === me.wait || now - me.settled < 5000) return;
  me.settled = now;
  keepBack(me, wait);
}
function keepBack(me, wait) {
  me.wait = wait;
  // WebKit can freeze video when the target changes. TailRemote: web/codec.js `if (isWebKit(nav))`
  if (me.receiver && !/AppleWebKit(?!.*(?:Chrome|Chromium|Android))/.test(globalThis.navigator?.userAgent ?? "")) try {
    if ("jitterBufferTarget" in me.receiver) me.receiver.jitterBufferTarget = wait;
    else me.receiver.playoutDelayHint = wait === null ? null : wait / 1000;
  } catch { /* Older browsers. */ }
}

/** The PC's video straight into the page. */
function playVideo(pc, me) {
  const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
  const codecs = RTCRtpReceiver.getCapabilities("video").codecs.filter(codec => /rtx/i.test(codec.mimeType) || (/h264/i.test(codec.mimeType) && /packetization-mode=1/.test(codec.sdpFmtpLine ?? "")));
  if (!codecs.some(codec => /h264/i.test(codec.mimeType))) throw unreachable(tr("This device can't play H.264 video."));
  transceiver.setCodecPreferences(codecs);
  pc.ontrack = ({ track, receiver }) => {
    if (link !== me && behind !== me) return;
    // The newest picture at once, until the delay is known.
    if (track.kind === "video") { me.receiver = receiver; keepBack(me, 0); }
    (me.media ??= new MediaStream()).addTrack(track);
    video.srcObject = me.media;
    video.play().catch(() => {});
  };
}

const toBase64 = bytes => { let text = ""; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(text); };
function fromBase64(text) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text);
  const raw = atob(text), bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
/** Set by the test, to try the players for devices without WebCodecs. */
let simplePlayer = false;
/** Coalesce acknowledgements and motion. Discrete commands leave in the current turn. */
function viaPaseo(me, still) {
  const id = [...crypto.getRandomValues(new Uint8Array(12))].map(value => value.toString(16).padStart(2, "0")).join("");
  const waiting = [], encoder = new TextEncoder(), decoder = new TextDecoder();
  let seq = 0, told = 0, timer, urgent = false, last = 0, got = 0, gotAt = 0, due = 0, every = 33;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    urgent = false;
    if (link !== me || (!waiting.length && got === told)) return;
    last = performance.now();
    told = got;
    // remote.send accepts up to 500 entries, including when pasting text with many lines.
    do {
      const batch = waiting.splice(0, 500);
      // Number input before crossing the app bridge. A lost video acknowledgement can be skipped.
      post({ type: "up", id, got, held: Math.round(last - (gotAt || last)), seq: batch.length ? seq++ : undefined, items: batch.map(([kind, bytes]) => [kind, toBase64(bytes)]) });
    } while (waiting.length);
  };
  /** At the latest `ms` after the time before. */
  const soon = ms => {
    const at = Math.max(performance.now(), last + ms);
    if (timer && due <= at) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(flush, at - performance.now());
  };
  function send(kind, bytes) {
    const before = waiting[waiting.length - 1];
    // Of several moves in a row only the last one matters.
    if (kind === Up.bytes && before?.[0] === Up.bytes && isMove(bytes) && isMove(before[1])) before[1] = bytes;
    else waiting.push([kind, bytes]);
    // Each time costs the phone as much as a picture. The pointer is drawn here, so its way may be told less often than it goes.
    if (kind === Up.bytes && isMove(bytes)) soon(33);
    else if (!urgent) { urgent = true; queueMicrotask(flush); }
  }
  return new Promise((resolve, reject) => {
    const lost = lostBy(me);
    me.stop = why => { clearTimeout(timer); clearTimeout(slow); post({ type: "relay" }); reject(Error(why ?? "stale")); };
    const slow = setTimeout(() => { try { still(); reject(Object.assign(Error(tr("PC isn't responding.")), { offline: true })); } catch { /* Another one runs. */ } }, frozen ? 12_000 : 40_000);
    me.down = data => {
      const bytes = fromBase64(data), body = bytes.subarray(1), stamp = () => new DataView(body.buffer, body.byteOffset);
      me.heard = performance.now();
      if (bytes[0] === Down.video) { got += body.length; gotAt = me.heard; soon(every); me.player?.push(body.subarray(5), body[0] === 1, stamp().getUint32(1)); }
      else if (bytes[0] === Down.sound) audio.packet(body.subarray(4), stamp().getUint32(0));
      else if (bytes[0] === Down.bytes) hear(heard(body));
      else if (bytes[0] === Down.words) hear(heard(decoder.decode(body)));
      else if (bytes[0] === Down.pong) { const delay = performance.now() - stamp().getFloat64(0); me.delay = me.delay === undefined ? delay : me.delay * .7 + delay * .3; }
      else if (bytes[0] === Down.hello) {
        clearTimeout(slow);
        const answer = JSON.parse(decoder.decode(body));
        own(me, answer.session);
        every = answer.told ?? every;
        Object.assign(me, {
          hands: hands(bytes => send(Up.bytes, bytes)),
          word: text => send(Up.words, encoder.encode(text)), sound: on => send(Up.sound, Uint8Array.of(on ? 1 : 0)),
          ping() { const now = new DataView(new ArrayBuffer(8)); now.setFloat64(0, performance.now()); send(Up.ping, new Uint8Array(now.buffer)); },
        });
        me.player = remotePlayer({ video, canvas, fps: QUALITIES[quality].fps, size: () => [display?.width ?? 1280, display?.height ?? 720], simple: simplePlayer || undefined,
          onShown: () => { if (!me.player.simple) presented(canvas.width, canvas.height); }, onLost: () => me.word(words.keyframe) });
        resolve(answer);
      }
    };
    me.closed = (why, offline) => { clearTimeout(slow); if (me.live) lost(why || tr("Disconnected.")); else reject(Object.assign(Error(why || tr("Couldn't connect to PC.")), { offline })); };
    me.relayId = id;
    post({ type: "relay", id, old: lastSession, why: story });
  });
}
