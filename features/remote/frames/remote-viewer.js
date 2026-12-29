// A bar of seven, a key row over the phone's keyboard and sheets as in TeamViewer's phone app, the gestures of Chrome Remote Desktop, the looks of Paseo.

// ---- Bar, sheets and questions ----
let panel = "bar", blank = false;
/** What is under the picture: the bar, the phone's keyboard with its key row, more keys, or nothing. */
function show(next) {
  cancelPointer();
  panel = next;
  const live = !!(link?.live || frozen);
  $("#bar").hidden = !live || next !== "bar";
  $("#row").hidden = !live || !/type|keys/.test(next);
  $("#pad").hidden = !live || next !== "keys";
  $("#arrow").hidden = !live || next !== "none";
  post({ type: "typing", on: live && next === "type" });
  if (next === "type") field.focus({ preventScroll: true });
  else { release(); field.blur(); }
  const mode = $('[data-do="mode"]');
  mode.innerHTML = direct ? ICONS.touch : ICONS.mouse;
  mode.dataset.name = direct ? tr("Touch") : tr("Mouse");
  mode.setAttribute("aria-label", tr("{0} mode", mode.dataset.name));
  layout();
}

/** A question, asked by the app in Paseo's own dialog. `run` gets what was written, if it asks for that. */
let question, asks = 0;
function ask(title, text, label, run, danger = false, write = false) {
  closeSheet();
  cancelPointer();
  question = { id: ++asks, run };
  post({ type: "ask", question: { id: asks, title, text, label, danger, write } });
}
function unask() {
  if (!question) return;
  question = undefined;
  post({ type: "ask" });
}
function answered({ id, yes, text = "" }) {
  if (question?.id !== id) return;
  const { run } = question;
  question = undefined;
  if (yes) run(text);
}
function setMode(touch) {
  closeSheet();
  direct = touch;
  view.follow = !touch;
  show(panel);
}
function selectDisplay(item) {
  closeSheet();
  if (!link?.live || !display || item.id === (link.requested ?? display.id)) return;
  const me = link, mine = () => link === me && me.requested === item.id;
  cancelPointer();
  cover();
  me.requested = item.id;
  // Over a slow connection its picture takes a second or more.
  displayLabel();
  say(tr("Switching to monitor {0}.", displays.indexOf(item) + 1), 5000);
  me.switching = performance.now() + 5000;
  // Input waits for the new monitor.
  ask2pc({ type: "show", session: me.session, display: item.id }).then(answer => { if (mine()) arrange(answer); },
    error => { if (mine()) { me.requested = undefined; me.switching = false; displayLabel(); uncover(); say(error.message, 3500); } });
}
function nextDisplay() {
  if (!link?.live || !display) return;
  if (displays.length < 2) return openSheet("screens");
  selectDisplay(displays[(displays.findIndex(item => item.id === (link.requested ?? display.id)) + 1) % displays.length]);
}
/** What the PC said of its monitors. Only from then on its word that they are not black is news. */
function blanked(on) { blank = on; if (link) link.black = on; }
const uncovered = () => say(tr("Black screen turned off. PC screen is visible."), 5000);
function setBlank() {
  const on = !blank;
  // Also in the session after this one, as the monitors are the PC's. If they are no longer black it says so soon (learn).
  ask2pc({ type: "blank", on }).then(answer => { if (wanted) blanked(answer.on); }, error => say(error.message, 3500)).then(() => { if (!$("#shade").hidden && sheetNow === "quick") openSheet("quick"); });
}

// ---- What the PC lets through ----
/**
 * Windows drops the clicks and keys of ordinary programs while one that runs as administrator is in front, and says nothing.
 * The PC notices (features/remote/server/front.ts), so this asks now and then, and soon after whatever may have been dropped.
 */
let acted = -Infinity, checked = 0, checking, obstacle, dismissed, installing = false, polling;
function checkInput() {
  if (!link?.live || checking || ((admin || watchOnly) && !link.black)) return;
  // It takes the PC a moment to see what the click did. Many keys in a row ask once a second.
  checking = setTimeout(() => {
    checking = undefined;
    checked = performance.now();
    if (link?.live) post({ type: "adminStatus" });
  }, Math.max(500, 1000 - (performance.now() - checked)));
}
function obstructed(by) {
  if (by !== obstacle) dismissed = false;
  obstacle = by;
  const name = /^program (.+)/.exec(by ?? "")?.[1];
  $("#notice p").textContent = !by ? "" : name ? tr("An admin app ({0}) is in front, so Windows is blocking input.", name) : tr("The lock screen or an admin prompt is open on the PC. Close it on the PC to continue.");
  $("#notice").hidden = !by || dismissed || watchOnly;
  // Its lines are more or fewer by the program's name and the width. What is below stays clear of it.
  if (by) $("#app").style.setProperty("--told", $("#notice").offsetHeight + "px");
}
function askInstall() {
  ask(tr("Admin approval needed"), tr("Installs TailRemote on the PC so you can control admin prompts and the lock screen. Click ‘Yes’ on the PC; remote disconnects until then (up to 2 min)."), tr("Request approval"), install);
}
/** The session ends for it, as the PC runs only one TailRemote. It goes on by itself once someone has answered there. */
function install() {
  drop();
  melt();
  installing = true;
  busy(tr("Click ‘Yes’ in the admin prompt on the PC."));
  post({ type: "install" });
}
function learn({ installed, asking, error, lost, blocked, blank: black }) {
  if (link?.black && black === false) { blanked(false); uncovered(); }
  if (!lost) admin = installed;
  if (!installing) return error && lost ? say(error, 5000) : obstructed(link?.live ? blocked : undefined);
  clearTimeout(polling);
  if (asking || lost) { polling = setTimeout(() => { if (installing) post({ type: "adminStatus" }); }, 1500); return; }
  installing = false;
  if (!wanted) return;
  tries = 0;
  // It is another program file from here on, which security software may treat differently.
  route = "";
  connect().then(() => { if (link?.live) say(installed ? tr("Admin approval complete.") : error || tr("Couldn't verify admin approval status."), 5000); });
}
{
  const [yes, no] = document.querySelectorAll("#notice button");
  yes.onclick = askInstall;
  no.onclick = () => { dismissed = true; obstructed(obstacle); };
}

const SHORTCUTS = [[tr("Switch window"), "Alt + Tab", "AltLeft", "Tab"], [tr("Show desktop"), "⊞ + D", "MetaLeft", "KeyD"], [tr("Explorer"), "⊞ + E", "MetaLeft", "KeyE"], [tr("Task Manager"), "Ctrl + Shift + Esc", "ControlLeft", "ShiftLeft", "Escape"],
  [tr("Close window"), "Alt + F4", "AltLeft", "F4"], [tr("Screenshot"), "⊞ + Shift + S", "MetaLeft", "ShiftLeft", "KeyS"], 0,
  [tr("Copy"), "Ctrl + C", "ControlLeft", "KeyC"], [tr("Paste"), "Ctrl + V", "ControlLeft", "KeyV"], [tr("Cut##2"), "Ctrl + X", "ControlLeft", "KeyX"], [tr("Undo"), "Ctrl + Z", "ControlLeft", "KeyZ"],
  [tr("Select all"), "Ctrl + A", "ControlLeft", "KeyA"], [tr("Save"), "Ctrl + S", "ControlLeft", "KeyS"]];

const wayOf = ({ relayed, over }) => relayed ? tr("Paseo Relay") : over ? tr("Direct ({0})", over) : tr("Direct");
/** Only what is so now: a connection that is being made, or has to show that it is still there, has no numbers. */
const wayNow = () => tr("Connection · {0}", (link?.live && !link.unsure ? tr("Currently {0}", [wayOf(link), stats].filter(Boolean).join(" · ")) : tr("Connecting##2")));
/** While its sheet is open. */
function tellWay() { const line = $("#way"); if (line) line.textContent = wayNow(); }

let sheetNow;
function closeSheet() { $("#shade").hidden = true; }
/** A sheet from below. "b" is drawn as a switch and "u" as one of several to choose from; both leave it open. */
function openSheet(name) {
  cancelPointer();
  const sheet = $("#sheet"), top = sheetNow === name && !$("#shade").hidden ? sheet.scrollTop : 0;
  sheetNow = name;
  sheet.textContent = "";
  const add = (tag, value = "") => { const item = document.createElement(tag); item.textContent = value; sheet.append(item); return item; };
  const title = value => add("h2", value);
  const row = (label, run, { icon, mark, on, more, keys } = {}) => {
    const button = add("button"), words = document.createElement("span");
    button.className = on ? "item on" : "item";
    if (icon) button.innerHTML = icon;
    words.textContent = label;
    if (more) words.append(Object.assign(document.createElement("small"), { textContent: more }));
    button.append(words);
    if (keys) button.append(Object.assign(document.createElement("div"), { className: "keys", textContent: keys }));
    if (mark === "b") button.append(document.createElement("b"));
    else if (mark) button.insertAdjacentHTML("beforeend", ICONS.check.replace("<svg", '<svg class="tick"'));
    button.onclick = () => { if (!mark) closeSheet(); run(); if (mark && link?.live && !$("#shade").hidden) openSheet(name); };
  };
  if (name === "quick") {
    title(tr("Quick actions"));
    row(tr("Paste text from this device"), toPc(() => ask(tr("Paste to PC"), tr("Touch and hold to paste here. It goes into the active field on the PC."), tr("Paste##2"), paste, false, true)), { icon: ICONS.clipboard });
    row(tr("Paste photos or files to PC"), toPc(() => $("#files").click()), { icon: ICONS.up, more: tr("Up to {0} MB per file", FILES.most) });
    row(tr("Copy text from PC to device"), bringCopied, { icon: ICONS.down });
    add("h3");
    row(tr("Send Ctrl+Alt+Del"), () => admin ? link?.word(words.sas) : askInstall(), { icon: ICONS.keyboard });
    row(tr("Lock PC"), () => admin ? post({ type: "power", action: "lock" }) : ask(tr("Lock PC"), tr("You'll need to unlock it at the PC."), tr("Lock"), () => post({ type: "power", action: "lock" })), { icon: ICONS.lock });
    row(tr("Restart remote PC"), () => ask(tr("Restart"), tr("Unsaved work will be lost and running agents will stop. Sign in on the PC to reconnect."), tr("Restart"), () => post({ type: "power", action: "restart" }), true), { icon: ICONS.restart });
    row(tr("Black screen"), setBlank, { icon: ICONS.blank, mark: "b", on: blank, more: tr("Hides the screen and blocks local input.") });
    if (!admin) row(tr("Control admin prompts & lock screen"), askInstall, { icon: ICONS.shield, more: tr("Approve once on the PC.") });
    row(tr("Quality, sound, connection"), () => openSheet("screens"), { icon: ICONS.screens, more: tr("Also available by holding 「Screen」.") });
  } else if (name === "screens") {
    title(tr("Screen"));
    if (displays.length > 1) add("h3", tr("Monitors"));
    if (displays.length > 1) displays.forEach((item, i) => row(tr("Monitor {0}{1}", i + 1, item.main ? tr(" (Primary)") : ""), () => selectDisplay(item), { mark: "u", on: item.id === display?.id, more: `${item.width} × ${item.height}` }));
    add("h3", tr("View##2"));
    row(tr("Fit to screen##2"), () => { view.zoom = 1; layout(); }, { icon: ICONS.fit });
    row(tr("PC audio"), () => { sound = !sound; sound ? audio.start() : audio.stop(true); }, { icon: ICONS.sound, mark: "b", on: sound });
    row(tr("View only"), () => watch(!watchOnly), { icon: ICONS.eye, mark: "b", on: watchOnly });
    const [width, height] = canvas.hidden ? [video.videoWidth, video.videoHeight] : [canvas.width, canvas.height];
    add("h3", width ? tr("Quality · {0} × {1}", width, height) : tr("Quality"));
    for (const [value, label, more] of [["low", tr("Data saver"), tr("Slightly softer text. Up to 3 Mbps")], ["normal", tr("Normal"), tr("Up to 8 Mbps")], ["high", tr("Native resolution"), tr("Sharpest. Up to 20 Mbps")]]) row(label, () => setQuality(value), { mark: "u", on: quality === value, more });
    add("h3", wayNow()).id = "way";
    for (const [value, label, more] of [["auto", tr("Auto"), tr("Try Direct, then fall back to Paseo Relay")], ["direct", tr("Direct only"), tr("Same network or Tailscale")], ["relay", tr("Paseo Relay only"), tr("Works anywhere Paseo connects")]]) row(label, () => setWay(value), { mark: "u", on: way === value, more });
  } else if (name === "mode") {
    title(tr("Input mode"));
    row(tr("Mouse"), () => setMode(false), { mark: "u", on: !direct });
    row(tr("Touch"), () => setMode(true), { mark: "u", on: direct });
  } else {
    title(tr("Shortcuts"));
    for (const item of SHORTCUTS) item ? row(item[0], () => chord(...item.slice(2)), { keys: item[1] }) : add("h3");
  }
  $("#shade").hidden = false;
  sheet.scrollTop = top;
}
$("#shade").onclick = event => { if (event.target === $("#shade")) closeSheet(); };

const askLeave = () => ask(tr("End remote session"), blank ? tr("The PC screen will become visible again.") : tr("Disconnect from {0}?", $("#name").textContent), tr("Disconnect"), () => end());
const act = {
  // Nothing is lost by it: one press on the name of the PC brings it back. Only a black screen shows again what is on it.
  leave: () => link?.live && blank ? askLeave() : end(),
  screens: nextDisplay, mode: () => setMode(!direct), quick: () => openSheet("quick"), shortcuts: () => openSheet("shortcuts"),
  type: () => show("type"), bar: () => show("bar"), hide: () => show("none"),
  more: () => show(panel === "keys" ? "type" : "keys"),
};
function toolbarButton(button) {
  const name = button.dataset.do;
  button.addEventListener("pointerdown", cancelPointer);
  button.onclick = () => act[name]();
  if (name !== "mode" && name !== "screens") return;
  // Held, these two open a sheet. A thumb rolls while it presses, so what counts is that it stays on the button, and the
  // browser's own click, which does not come after such a press or goes to the sheet that is under the finger by then, is not used.
  const AROUND = 12;
  let pending, finger, since, done = -Infinity;
  const sheet = () => { if (link?.live && shown && panel === "bar") openSheet(name); };
  const release = () => { clearTimeout(pending); finger = undefined; done = performance.now(); };
  button.onclick = event => { if (!event.detail || performance.now() - done > 700) act[name](); };
  button.addEventListener("touchend", event => event.preventDefault(), { passive: false });
  button.oncontextmenu = event => event.preventDefault();
  button.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    button.setPointerCapture(event.pointerId);
    clearTimeout(pending);
    finger = event.pointerId;
    since = event.timeStamp;
    pending = setTimeout(() => { release(); sheet(); }, BUTTON_MS);
  };
  button.onpointermove = ({ pointerId, clientX: x, clientY: y }) => {
    const { left, right, top, bottom } = button.getBoundingClientRect();
    if (pointerId === finger && (x < left - AROUND || x > right + AROUND || y < top - AROUND || y > bottom + AROUND)) release();
  };
  // The timer comes late while the page is busy with pictures. How long it was really held is in the events themselves.
  button.onpointerup = ({ pointerId, timeStamp }) => { if (pointerId === finger) { release(); timeStamp - since >= BUTTON_MS ? sheet() : act[name](); } };
  button.onpointercancel = button.onlostpointercapture = ({ pointerId }) => { if (pointerId === finger) release(); };
}
document.querySelectorAll("[data-do]").forEach(toolbarButton);
$("#arrow").onclick = () => show("bar");
// Tapping a key must not take the phone's keyboard away.
for (const area of ["#row", "#pad"]) $(area).addEventListener("mousedown", event => event.preventDefault());

function setQuality(next) {
  if (quality === next) return;
  quality = next;
  post({ type: "quality", quality });
  if (!wanted) return;
  tries = 0;
  closeSheet();
  // Same monitor and place, as the PC is there.
  freeze();
  connect();
  if (frozen) say(tr("Changing quality."));
}
function setWay(next) {
  if (way === next) return;
  way = next;
  route = "";
  offerAuto();
  post({ type: "way", way });
  if (wanted) { tries = 0; closeSheet(); connect(); }
}
/** This covers the bar with the sheet where the way is chosen. Without it, a way that does not work could not be left again. */
function offerAuto() { $("#auto").hidden = way === "auto"; }
$("#auto").onclick = () => { setWay("auto"); $("#go").click(); };
$("#stop").onclick = () => end();
$("#leave").innerHTML = ICONS.back;
$("#leave").onclick = () => post({ type: "leave" });
/** Every PC of this device in one list, those in reach first. This page connects its own; the others have pages of their own, which the app opens. */
function offerPcs(pcs) {
  const go = $("#go"), rows = [...pcs].sort((a, b) => b.open - a.open).map(({ id, label, note, own, on, open }) => {
    const row = own ? go : document.createElement("button"), words = document.createElement("span"), name = document.createElement("b");
    row.className = on ? "pc on" : "pc";
    row.disabled = !open;
    row.innerHTML = ICONS.screens;
    name.textContent = label;
    if (own) name.id = "name";
    words.append(name, Object.assign(document.createElement("small"), { textContent: note }));
    row.append(words);
    if (open) row.insertAdjacentHTML("beforeend", ICONS.next);
    if (!own) row.onclick = () => post({ type: "pc", id });
    return row;
  });
  if (!rows.includes(go)) rows.unshift(go);
  $("#pcs").replaceChildren(...rows);
}
$("#again").onclick = () => $("#go").click();
$("#go").onclick = () => {
  wanted = fresh = true;
  post({ type: "wanted", on: true });
  tries = 0;
  // A new try, perhaps on another network.
  route = "";
  // Playing is allowed from here on, because it started with a tap.
  video.play().catch(() => {});
  connect();
};

// ---- The plugin around this page ----
addEventListener("message", ({ data }) => {
  if (!data || typeof data !== "object") return;
  if (data.type === "down") { if (data.id && link?.relayId === data.id) link.down(data.data); }
  else if (data.type === "relayClosed") { if (link && link.relayId === data.id) link.closed(data.message, data.offline); }
  else if (data.type === "back") back();
  // This PC was chosen on the page of another one.
  else if (data.type === "connect") { if (!wanted) $("#go").click(); }
  else if (data.type === "keyboard") { if (!data.on && panel === "type") show("bar"); }
  // Written in the app's own field, where the phone does not open its keyboard for this page.
  else if (data.type === "text") data.text ? typer.type(data.text) : stroke(data.key ?? "Enter");
  else if (data.type === "answer" || data.type === "failed") {
    if (answers.has(data.id)) answers.get(data.id)(data);
    // Too late: nobody would ever end what the PC began for it.
    else if (data.session && data.session !== link?.session) post({ type: "end", session: data.session });
  }
  else if (data.type === "asked") answered(data);
  else if (data.type === "copied") say(tr("Copied to phone."), 2000);
  else if (data.type === "admin") learn(data);
  else if (data.type === "settings") {
    if (data.quality) quality = data.quality;
    if (data.way) { way = data.way; offerAuto(); }
    if (data.name) $("#name").textContent = data.name;
    if (data.pcs) { offerPcs(data.pcs); online(data.pcs.some(({ own, on }) => own && on)); }
    if ("leave" in data) $("#leave").hidden = !data.leave;
    if ("names" in data) { $("#bar").classList.toggle("named", data.names); layout(); }
    for (const [name, color] of Object.entries(data.colors ?? {})) document.documentElement.style.setProperty("--" + name, color);
  }
  else if (data.type === "shown") {
    if (shown === data.on) return;
    shown = data.on;
    clearTimeout(leave);
    if (!shown) { hiddenAt ||= Date.now(); releaseInput(); show(panel === "none" ? "none" : "bar"); doze(true); leave = setTimeout(() => { freeze(); drop(tr("Away for 1 min")); }, 60_000); }
    else if (!document.hidden) lookAgain();
  }
});
let leave;
const doze = on => {
  const me = link;
  if (!me?.session || !!me.resting === on) return;
  me.resting = on;
  // Back from the background the app itself may not be connected yet, and the picture would stay poor. The clock above asks again.
  ask2pc({ type: "rest", session: me.session, rest: on }).catch(error => { if (error.offline && me.resting === on) me.resting = !on; });
};
/** Android's back button: closes what is open, and always asks before it ends the session, as it is easily pressed once too often. */
function back() {
  if (question) unask();
  else if (!$("#shade").hidden) closeSheet();
  else if (!link?.live) end();
  else if (/type|keys/.test(panel)) show("bar");
  else askLeave();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt ||= Date.now(); releaseInput(); doze(true); }
  else if (shown) lookAgain();
});
/** The phone's keyboard covers the page; what is left above it is the screen. */
function resize() {
  const area = window.visualViewport;
  $("#app").style.height = area ? area.height + "px" : "100%";
  $("#app").style.top = area ? area.offsetTop + "px" : "0";
  layout();
}
(window.visualViewport ?? window).addEventListener("resize", resize);
addEventListener("resize", resize);
clearField();
resize();
post({ type: "ready" });
