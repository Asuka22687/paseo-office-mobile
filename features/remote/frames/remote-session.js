// The connection to the PC: made, lost and made again. The scripts of this page share their names, so each may use what those before it have while it loads.
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// ---- Connection ----
let link, wanted = false, fresh = false, shown = true, tries = 0, retry, quality = "high", asked = 0, answers = new Map();
let displays = [], display, sound = false, watchOnly = false, admin = false;
/** Somebody sees this page: its tab is open, and the app in front. */
const inSight = () => shown && !document.hidden;
/** What is seen is what a finger would reach: no other monitor is on its way, and the picture is not one from before the phone slept. */
const reachable = () => link?.live && link.requested === undefined && !link.unsure;

function say(text = "", ms = 0) {
  $("#state").textContent = text;
  clearTimeout(say.timer);
  if (ms) say.timer = setTimeout(() => { $("#state").textContent = ""; }, ms);
}
/** Something that may be done now, for a moment. */
function hint(text, label, run, ms) {
  const [button, close] = $("#hint").querySelectorAll("button"), hide = () => { clearTimeout(hint.timer); $("#hint").hidden = true; };
  hide();
  $("#hint p").textContent = text;
  button.textContent = label;
  button.onclick = () => { hide(); run(); };
  close.onclick = hide;
  $("#hint").hidden = false;
  hint.timer = setTimeout(hide, ms);
}
/** Asks the plugin, which passes it to the PC. */
function ask2pc(message, ms = frozen ? 12_000 : 32_000) {
  const id = ++asked;
  post({ ...message, id });
  return new Promise((resolve, reject) => {
    // `offline`: it was the way to the PC that failed, not the PC.
    answers.set(id, message => { answers.delete(id); message.type === "answer" ? resolve(message) : reject(Object.assign(Error(message.message), { offline: message.offline })); });
    setTimeout(() => answers.get(id)?.({ message: tr("PC isn't responding."), offline: true }), ms);
  });
}
const waited = (target, event, done, ms) => new Promise(resolve => {
  const finish = () => { clearTimeout(timer); target.removeEventListener(event, check); resolve(done()); };
  const check = () => { if (done()) finish(); };
  const timer = setTimeout(finish, ms);
  target.addEventListener(event, check);
  check();
});

/** Direct first, as it is the fastest, and through Paseo's own connection where that is not possible. */
let way = "auto", route = "";
function toRelay() {
  if (way !== "auto" || route === "relay") return false;
  route = "relay";
  connect();
  return true;
}
async function connect() {
  clearTimeout(retry);
  drop();
  const me = link = { live: false, heard: performance.now(), relayed: way === "relay" || (way === "auto" && route === "relay") };
  const still = () => { if (link !== me) throw Error("stale"); };
  busy(me.relayed ? tr("Streaming via Paseo Relay.") : tr("Trying direct connection."));
  try {
    const answer = await (me.relayed ? viaPaseo : viaPeer)(me, still);
    still();
    me.heard = performance.now();
    welcome(answer);
  } catch (error) {
    // Answered after all, but nobody waits for it any more.
    if (link !== me) return void (me.session && post({ type: "end", session: me.session }));
    drop();
    if (error.unreachable && toRelay()) return;
    // What will not get better by itself is shown at once.
    if (!frozen && !error.offline && (tries || !me.live)) tries = Math.max(tries, me.hands ? 0 : 3);
    again(error.message, error.offline);
  }
}
/**
 * Paseo's relay may be on another continent. While it is used, the direct way is tried again now and then behind its picture,
 * as when Tailscale was turned on or was slow to begin, and taken without a gap once it shows the same monitor.
 */
let behind, climbs = 0, nextClimb = 0;
async function climb() {
  const from = link, me = behind = { live: false, heard: performance.now() }, start = display;
  const still = () => { if (link !== from || behind !== me || from.requested !== undefined || display !== start || !inSight()) throw Error("stale"); };
  nextClimb = performance.now() + (climbs++ ? 300_000 : 60_000);
  try {
    const answer = await viaPeer(me, still);
    still();
    if (answer.display !== start.id) await ask2pc({ type: "show", session: me.session, display: start.id });
    const fits = () => video.videoWidth > 0 && Math.abs(video.videoWidth / video.videoHeight - start.width / start.height) < .01;
    me.ping();
    if (!await waited(video, "resize", fits, 4000)) throw Error("no picture");
    await new Promise(done => setTimeout(done, 300));
    // Tailscale has relays of its own, and never in the middle of a touch.
    if (!(me.delay < from.delay)) throw Error("no faster");
    for (let i = 0; hand || gliding || down.size || pressed !== undefined; i++) { still(); if (i > 100) throw Error("busy"); await new Promise(done => setTimeout(done, 100)); }
    still();
    releaseInput();
    link = Object.assign(me, { after: from, black: from.black, live: true, pictured: true, heard: performance.now(), painted: performance.now() });
    own(me);
    behind = before = undefined;
    stats = "";
    route = "direct";
    audio.stop();
    from.stop();
    from.hands.close();
    from.player.close();
    place();
    if (sound) audio.start(); else me.sound(false);
    me.said?.forEach(hear);
  } catch {
    me.pc?.close();
    if (behind === me) { behind = undefined; video.srcObject = null; }
    // The PC would go on drawing for it.
    if (me.session) post({ type: "end", session: me.session });
  }
}
const lostBy = me => (why, how) => { if (link === me) lose(why, how); };

// ---- Lost and back ----
/**
 * A phone loses its connection whenever it changes between Wi-Fi and mobile data. What was last seen stays on the screen,
 * in memory only, and the session goes on where it was as soon as the PC can be reached: same monitor, place and zoom.
 */
let frozen, covering;
const still = $("#still"), FROZEN_MS = 600_000;
/** What is seen now, laid over the picture. */
function snapshot() {
  const from = canvas.hidden ? video : canvas;
  still.width = from.videoWidth || from.width;
  still.height = from.videoHeight || from.height;
  still.getContext("2d", { alpha: false }).drawImage(from, 0, 0);
  still.style.cssText = video.style.cssText;
  still.hidden = false;
}
const seen = () => !!display && !!(link?.painted || link?.pictured || link?.player?.frames);
function freeze() {
  if (frozen || !seen()) return;
  uncover();
  // What is written or pressed now would go nowhere. The way may still be chosen.
  show(panel === "none" ? "none" : "bar");
  if (sheetNow !== "screens") closeSheet();
  snapshot();
  // There is nothing to point at until the PC is back.
  stage.style.pointerEvents = "none";
  $("#app").classList.toggle("lost", true);
  frozen = { since: performance.now(), tried: 0, fails: 0, display, zoom: view.zoom, x: view.x, y: view.y, pointer: [pointer.x, pointer.y] };
}
/** The next pictures may still be of the monitor before. It stays as it was until one of the new shape comes. */
function cover() {
  if (frozen || covering || !seen()) return;
  snapshot();
  covering = setTimeout(uncover, 700);
}
function uncover() {
  if (!covering) return;
  clearTimeout(covering);
  covering = undefined;
  still.hidden = true;
  still.width = still.height = 1;
}
/** A picture is on the screen. */
function presented(width, height) {
  if (link) link.painted = performance.now();
  if (link?.switching && display && link.requested === undefined && Math.abs(width / height - display.width / display.height) < .01) { link.switching = false; say(); }
  if (covering && display && link?.requested === undefined && Math.abs(width / height - display.width / display.height) < .01) uncover();
  thaw(width, height);
}
/** The first picture of the monitor that was shown is there. */
function thaw(width, height) {
  if (!frozen || !display || !reachable()) return;
  if (height && Math.abs(width / height - display.width / display.height) > .01) return;
  const { display: seen, zoom, x, y, pointer: at } = frozen;
  melt();
  if (!sameScreen(display, seen)) return;
  [pointer.x, pointer.y] = at;
  Object.assign(view, { zoom, x, y });
  place();
}
if ("requestVideoFrameCallback" in video) {
  const step = () => { if (!link?.player || link.player.simple) presented(video.videoWidth, video.videoHeight); video.requestVideoFrameCallback(step); };
  video.requestVideoFrameCallback(step);
}
function melt() {
  frozen = undefined;
  $("#app").classList.toggle("lost", false);
  still.hidden = true;
  still.width = still.height = 1;
  stage.style.pointerEvents = "";
}
/** `how` is for the PC's log. */
function lose(why, how = why) {
  freeze();
  drop(how);
  again(why, true);
}
/**
 * Somebody looks at this page again. What it knows of the connection is from before: a phone that sleeps stops its clocks, the browser's among them, and
 * after 45 s the PC has given up a viewer that says nothing. A dead picture stood there for ten seconds, with "Direct · 54ms" to it (2026-12-26). So the
 * PC has to send something, several times, before anything is clicked in that picture and called connected. Otherwise it is connected anew at once.
 */
const PROOF_MS = 150, PROOFS = 8, GLANCE_MS = 2000;
let hiddenAt = 0;
function lookAgain(away = hiddenAt ? Date.now() - hiddenAt : 0) {
  const me = link, anew = () => { tries = 0; freeze(); drop(tr("No response after returning ({0}s)", Math.round(away / 1000))); connect(); };
  hiddenAt = 0;
  ticked = Date.now();
  // The time for trying is for whoever looks.
  if (frozen) Object.assign(frozen, { since: performance.now(), tried: 0, fails: 0 });
  if (!me) return void (wanted && !installing && anew());
  doze(false);
  if (away < GLANCE_MS && !me.unsure) return;
  // Its question to the PC went with the app's own connection, and nobody answers it.
  if (!me.live) return anew();
  const since = performance.now();
  Object.assign(me, { looked: since, unsure: true, got: undefined, delay: undefined, rates: [], seconds: 0, bad: 0 });
  stats = "";
  before = undefined;
  me.word(words.keyframe);
  // Counted and not timed: a phone that has just been woken is busy.
  let signs = 0, last = me.heard, left = me.relayed ? 2 * PROOFS : PROOFS;
  const check = () => {
    if (link !== me || me.looked !== since || !inSight()) return;
    // One may still have been on its way when the phone fell asleep.
    if (me.heard !== last) { last = me.heard; signs++; }
    if (signs > 1) return void (me.unsure = false);
    if (!left--) return anew();
    me.ping();
    setTimeout(check, PROOF_MS);
  };
  check();
}
/** Whether the app itself reaches the PC. Once it does again, what waits for its next try goes on. */
let reached = true;
function online(now) {
  const back = now && !reached;
  reached = now;
  if (back && wanted && !link && !installing && inSight()) connect();
}
// Told by the phone. A dead connection would otherwise only be noticed by its silence.
let network = navigator.connection?.type;
function networkChanged() {
  const now = navigator.connection?.type, changed = now !== network;
  network = now;
  nextClimb = 0;
  if (!wanted || !inSight() || installing) return;
  // Back on Wi-Fi the direct way may be open again.
  if (changed && now === "wifi" && way === "auto" && route === "relay") route = "";
  if (frozen && !link?.live) { clearTimeout(retry); drop(); retry = setTimeout(connect, 400); }
  else if (link?.live && changed) {
    const me = link, since = performance.now();
    me.ping();
    setTimeout(() => { if (link === me && me.heard < since) lose(tr("Disconnected."), tr("Network changed")); }, 2500);
  }
}
addEventListener("online", networkChanged);
// This event also comes for every new guess of the speed.
navigator.connection?.addEventListener?.("change", () => { if (navigator.connection.type !== network) networkChanged(); });

const sameScreen = (a, b) => a.id === b.id && a.width === b.width && a.height === b.height;

/** How the link before this one was and why it ended, for the PC's log. Afterwards nobody can tell. */
let story;
function drop(how = tr("Reconnect")) {
  const old = link;
  if (old?.live) story = [how.slice(0, 100), wayOf(old), stats].filter(Boolean).join(" · ");
  behind?.pc?.close();
  behind = undefined;
  releaseInput();
  before = link = undefined;
  stats = "";
  audio.stop();
  uncover();
  if (!old) return;
  lastSession = old.session ?? lastSession;
  if (old.pc) { old.pc.onconnectionstatechange = null; old.pc.close(); }
  old.stop?.();
  old.hands?.close();
  old.player?.close();
  display = undefined;
  pointer.moved = 0;
  cursor.hidden = true;
  video.srcObject = null;
  obstructed();
}
/** Shown over everything until the picture is there. */
function busy(step) {
  if (frozen) return say(tr("Disconnected. Reconnecting."));
  $("#start").hidden = $("#busy").hidden = false;
  $("#idle").hidden = true;
  $("#to").textContent = tr("Connecting to {0}", $("#name").textContent);
  $("#step").textContent = step;
}
function again(why, offline = false) {
  // Whoever comes back starts it again. Tries that nobody waits for would only be used up.
  if (!wanted || !inSight()) return;
  if (frozen) {
    if (performance.now() - frozen.since > FROZEN_MS) return end(why);
    // No way to the PC is no fault of the engine: wait for as long as it takes. A PC that answers and cannot is another matter.
    if (!offline && ++frozen.fails >= 5) return void (toRelay() || end(why));
    busy();
    retry = setTimeout(connect, [300, 1000, 2000][frozen.tried++] ?? 3000);
    return;
  }
  if (tries >= 4) return end(why);
  busy(tr("Disconnected. Reconnecting.##2"));
  retry = setTimeout(connect, [300, 1000, 2000, 4000][tries++]);
}
function end(why = "") {
  wanted = installing = false;
  clearTimeout(retry);
  drop(why || tr("Disconnect"));
  waiting = undefined;
  melt();
  say();
  closeSheet();
  unask();
  field.blur();
  video.srcObject = null;
  cursor.hidden = true;
  blank = false;
  show("bar");
  $("#why").textContent = why;
  $("#trouble").hidden = !why;
  $("#start").hidden = $("#idle").hidden = false;
  $("#busy").hidden = true;
  post({ type: "wanted", on: false, manual: !why });
}
/** The hands on the PC, if they may touch it now. */
/** Only watching, or not any more. What is held is let go first: its button would show a key as down that the PC does not have. */
function watch(only) { releaseInput(); watchOnly = only; obstructed(obstacle); }
/** Whoever has forgotten it takes what goes nowhere for a dead connection. */
const watching = () => hint(tr("View-only mode."), tr("Control"), () => watch(false), 4000);
const touch = () => watchOnly || !link?.live ? undefined : waiting ? later : link.hands;
let ticked = Date.now();
setInterval(() => {
  // By the time of day, as the other clock stands still in a phone that sleeps.
  const now = performance.now(), passed = Date.now() - ticked, slept = passed > 3000;
  ticked = Date.now();
  tellWay();
  if (!link?.live) return;
  // The phone had stopped this page. Its silence says nothing yet: the PC may well still be there.
  if (slept) { link.heard = Math.max(link.heard, now - 2500); if (inSight()) lookAgain(passed); }
  if (!link?.live) return;
  link.ping();
  if (inSight() && now - checked > 4000) checkInput();
  if (link.relayed && way === "auto" && !behind && !link.player?.simple && now > nextClimb && inSight()) void climb();
  doze(!inSight());
  if (now - link.heard > 5500) lose(tr("Disconnected."), tr("No data for over 5s"));
  else measure();
}, 1000);

let before, stats = "";
async function measure() {
  const me = link, now = { at: performance.now(), frames: 0 };
  if (me.player?.simple) {
    const playback = video.getVideoPlaybackQuality();
    now.frames = playback.totalVideoFrames - playback.droppedVideoFrames;
  } else if (me.player) now.frames = me.player.frames;
  else for (const item of (await me.pc.getStats()).values()) {
    if (item.type === "inbound-rtp" && item.kind === "video") Object.assign(now, { frames: item.framesDecoded ?? 0, packets: item.packetsReceived ?? 0, lost: item.packetsLost ?? 0, dropped: item.framesDropped ?? 0 });
  }
  if (link !== me) return;
  if (!watchPicture(me, now)) return;
  if (before?.of !== me) before = undefined;
  now.of = me;
  if (before && now.frames >= before.frames && me.delay !== undefined) {
    // The most of the last ten seconds: of a still screen the PC sends hardly any, however good the way is.
    me.rates = [...(me.rates ?? []).slice(-9), Math.round((now.frames - before.frames) / (now.at - before.at) * 1000)];
    stats = `${Math.round(me.delay)}ms · ${Math.max(...me.rates)}fps`;
    if (now.packets !== undefined) advise(me, now);
  }
  before = now;
}

/** Once in a session, after some bad seconds in a row. */
function advise(me, { packets, lost, dropped }) {
  const gone = Math.max(0, lost - before.lost), all = packets - before.packets + gone;
  me.seconds = (me.seconds ?? 0) + 1;
  const bad = (all >= 20 && gone / all * 100 >= WEAK.loss) || (all >= 10 && (me.delay >= WEAK.delay || dropped - before.dropped >= WEAK.dropped));
  me.bad = bad && me.seconds > WEAK.after ? (me.bad ?? 0) + 1 : 0;
  if (me.bad < WEAK.times || me.advised || quality === "low") return;
  me.advised = true;
  hint(tr("Slow connection may stutter."), tr("Data saver"), () => setQuality("low"), 12_000);
}

/**
 * Connected is not yet seen: an engine may answer and send no picture, or the page may stop showing what it decodes, as
 * after a phone's app was in the background. First a new picture is asked for, then the connection is made again.
 */
function watchPicture(me, { at, frames }) {
  if (!me.live || !inSight()) { me.waited = 0; return true; }
  if (!me.pictured) {
    if (frames) { me.pictured = true; me.waited = tries = 0; thaw(); return true; }
    // Windows shows its own screen to no ordinary program. The picture comes by itself once somebody at the PC has closed it, and the notice says so.
    me.waited = obstacle === "secure" ? 0 : (me.waited ?? 0) + 1;
    if (me.waited === 2) me.word(words.keyframe);
    if (me.waited < 8) return true;
    drop(tr("No video for 8s"));
    if (toRelay()) return false;
    if (!frozen) tries = Math.max(tries, 3);
    again(tr("Connected, but no video received."));
    return false;
  }
  // A still screen sends nothing. Only pictures that were decoded and not painted count.
  const stuck = me.pc && me.painted && before?.of === me && frames - before.frames >= 10 && at - me.painted > 1000;
  me.waited = stuck ? me.waited + 1 : 0;
  if (me.waited === 2) { video.srcObject = null; video.srcObject = me.media; video.play().catch(() => {}); me.word(words.keyframe); }
  if (me.waited < 6) return true;
  lose(tr("Video froze. Reconnecting."));
  return false;
}

/** Connected: the monitors, and the one that was looked at before. */
function welcome(answer) {
  link.live = true;
  story = undefined;
  pointer.visible = pointer.onScreen = true;
  useShape("arrow");
  arrange(answer);
  if (way === "auto") route = link.relayed ? "relay" : "direct";
  climbs = 0;
  nextClimb = performance.now() + 15_000;
  // Nothing of it into this session, which may stand somewhere else.
  waiting ? say(UNPASTED, 5000) : say();
  waiting = undefined;
  $("#start").hidden = true;
  show(panel === "none" ? "none" : "bar");
  post({ type: "adminStatus" });
  if (fresh) post({ type: "live" });
  fresh = false;
  if (sound) audio.start(); else link.sound(false);
  if (!inSight()) doze(true);
  // It ended with the session before, and whoever left the PC like that counts on it.
  if (blank) {
    const me = link;
    ask2pc({ type: "blank", on: true }).catch(() => ({ on: false })).then(({ on }) => {
      if (!stillWatching(me)) return;
      blanked(on);
      if (!on) uncovered();
    });
  }
  const start = frozen && displays.find(item => sameScreen(item, frozen.display));
  if (start && start.id !== display.id) selectDisplay(start);
}
/** The main monitor is number 1, whatever order Windows has them in. */
function arrange({ display: shown, displays: list }) {
  displays = [...list].sort((a, b) => Number(!!b.main) - Number(!!a.main));
  setDisplay(displays.find(({ id }) => id === shown) ?? displays[0]);
  refreshScreens();
}
/** What the PC says while it is watched. */
function hear(message) {
  link.heard = performance.now();
  if (message?.t === "pointer") {
    pointer.visible = message.form !== "none";
    if (pointer.visible) useShape(message.form === "text" ? "text" : "arrow");
    draw();
  } else if (message?.t === "pointerInVideo") { pointer.visible = pointer.onScreen = !message.on; draw(); }
  else if (message?.t === "clipboard") { if (performance.now() - acted < 5000) hint(tr("Text copied on PC."), tr("Copy to phone"), bringCopied, 6000); }
  else if (message?.t === "sas") { if (!message.ok) say(tr("Ctrl+Alt+Del isn't available on this PC."), 3500); }
  else if (message?.t === "replaced") end(tr("Remote moved to another device."));
  else if (message?.t === "changed") lose(tr("PC display setup changed."));
}
/** The monitor that was asked for, also while its picture is still on the way. */
function displayLabel() {
  const number = displays.findIndex(item => item.id === (link?.requested ?? display?.id)) + 1;
  const button = $('[data-do="screens"]');
  button.dataset.number = displays.length > 1 && number ? String(number) : "";
  button.setAttribute("aria-label", button.dataset.number ? tr("Screen · Monitor {0}", number) : tr("Screen"));
}
function refreshScreens() {
  if (!$("#shade").hidden && sheetNow === "screens") openSheet("screens");
}
function setDisplay(next) {
  if (link.requested === next.id || !displays.some(item => item.id === link.requested)) link.requested = undefined;
  const same = display && display.id === next.id && display.width === next.width && display.height === next.height;
  display = next;
  displayLabel();
  if (same) return;
  cancelPointer();
  for (const { style } of [video, canvas]) {
    style.width = next.width + "px";
    style.height = next.height + "px";
  }
  view.zoom = 1;
  pointer.x = pointer.y = .5;
  pointer.moved = 0;
  layout();
}
