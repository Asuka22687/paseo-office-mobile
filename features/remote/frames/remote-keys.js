// The keys, the phone's keyboard and the clipboard.

// ---- Keys ----
/** Modifiers held down for the next key: 1 for one key, 2 until tapped again. */
const held = {};
const key = (code, down) => { if (down && watchOnly) return watching(); touch()?.key(code, down); if (down) { acted = performance.now(); checkInput(); } };
const stroke = code => { key(code, true); key(code, false); spent(); };
const keys = (...codes) => { codes.forEach(code => key(code, true)); codes.reverse().forEach(code => key(code, false)); };
/** What is held already stays as it is, or it would be up on the PC while its button says otherwise. */
function chord(...codes) { typer.finish(); keys(...codes.filter(code => !held[code])); spent(); }
function spent() {
  for (const code of Object.keys(held)) if (held[code] === 1) { key(code, false); delete held[code]; }
  marks();
}
function release() { for (const code of Object.keys(held)) { key(code, false); delete held[code]; } marks(); }
function hold(code) {
  typer.finish();
  if (!held[code]) { held[code] = 1; key(code, true); }
  else if (held[code] === 1) held[code] = 2;
  else { key(code, false); delete held[code]; }
  marks();
}
function marks() {
  for (const button of document.querySelectorAll("#row [data-hold]")) button.className = held[button.dataset.hold] === 2 ? "lock" : held[button.dataset.hold] ? "on" : "";
}
for (const button of document.querySelectorAll("#row [data-hold]")) button.onclick = () => hold(button.dataset.hold);

// Lucide's, as everywhere in Paseo.
const ICONS = Object.fromEntries(Object.entries({
  close: "M18 6 6 18M6 6l12 12", back: "m12 19-7-7 7-7M19 12H5", next: "m9 18 6-6-6-6", down: "m6 9 6 6 6-6", up: "m18 15-6-6-6 6", check: "M20 6 9 17l-5-5", more: "M5 12h.01M12 12h.01M19 12h.01",
  screens: "M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 21h8M12 17v4",
  keyboard: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM6 9h.01M10 9h.01M14 9h.01M18 9h.01M8 13h.01M12 13h.01M16 13h.01M7 16h10",
  mouse: "M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z",
  touch: "M18 11v-1a2 2 0 0 0-4 0M14 10V9a2 2 0 0 0-4 0v1M10 9.5V4a2 2 0 0 0-4 0v10M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15",
  quick: "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z",
  shortcuts: "M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3",
  windows: "M3 3h8v8H3zM13 3h8v8h-8zM3 13h8v8H3zM13 13h8v8h-8z",
  shield: "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
  lock: "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM7 11V7a5 5 0 0 1 10 0v4", restart: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5",
  blank: "M17 17H4a2 2 0 0 1-2-2V5c0-1.5 1-2 1-2M22 15V5a2 2 0 0 0-2-2H9M8 21h8M12 17v4M2 2l20 20",
  fit: "M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3", sound: "M11 5 6 9H2v6h4l5 4zM15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7zM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0", clipboard: "M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2",
  backspace: "M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zM12 9l6 6M18 9l-6 6",
  arrowUp: "m5 12 7-7 7 7M12 19V5", arrowDown: "M12 5v14M19 12l-7 7-7-7", arrowLeft: "m12 19-7-7 7-7M19 12H5", arrowRight: "M5 12h14M12 5l7 7-7 7",
}).map(([name, path]) => [name, `<svg viewBox="0 0 24 24"><path d="${path}"/></svg>`]));
for (const item of document.querySelectorAll("[data-icon]")) item.innerHTML = ICONS[item.dataset.icon];

const PAD_KEYS = [["Esc", "Escape"], ...[1, 2, 3, 4, 5, 6].map(n => ["F" + n, "F" + n]), ["Tab", "Tab"], ...[7, 8, 9, 10, 11, 12].map(n => ["F" + n, "F" + n]), 0,
  [tr("Kor/Eng"), "Lang1"], ["backspace", "Backspace"], ["Enter", "Enter"], ["Ins", "Insert", 1], ["Home", "Home"], ["PgUp", "PageUp"], ["arrowUp", "ArrowUp", 6], ["Del", "Delete", 1], ["End", "End"], ["PgDn", "PageDown"], ["arrowLeft", "ArrowLeft", 5], ["arrowDown", "ArrowDown"], ["arrowRight", "ArrowRight"]];
/** Down as long as it is touched, and repeated like a real key. */
const repeating = new Set();
function keyButton(button, code) {
  let wait;
  const up = () => { if (wait === undefined) return; clearTimeout(wait); wait = undefined; repeating.delete(up); button.classList.remove("down"); key(code, false); spent(); };
  button.addEventListener("pointerdown", event => {
    event.preventDefault();
    if (wait !== undefined) return;
    repeating.add(up);
    button.setPointerCapture(event.pointerId);
    button.classList.add("down");
    typer.finish();
    key(code, true);
    const again = () => { key(code, true); wait = setTimeout(again, 45); };
    wait = setTimeout(again, 420);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) button.addEventListener(type, up);
}
for (const item of PAD_KEYS) {
  if (!item) { $("#pad").append(document.createElement("hr")); continue; }
  const [label, code, column] = item, button = document.createElement("button");
  if (label in ICONS) { button.innerHTML = ICONS[label]; button.ariaLabel = code; } else button.textContent = label;
  button.dataset.key = code;
  if (column) button.style.gridColumn = column;
  keyButton(button, code);
  $("#pad").append(button);
}

const commanding = () => !!(held.ControlLeft || held.AltLeft || held.MetaLeft);
// Letters to erase when nothing was typed yet: a phone keyboard says nothing about Backspace in an empty field.
const EMPTY = "\u200b".repeat(12);
const typer = remoteTyper({
  type: write,
  erase: count => { while (count--) stroke("Backspace"); },
  holding(char) { $("#typing").textContent = char; },
  command: commanding,
});
function write(text) {
  if (!link?.live) return;
  if (watchOnly) return watching();
  // Several lines at once come from the phone's clipboard. Typed, each end of a line would send a message or run a command.
  if (/\n./s.test(text)) { setTimeout(clearField); release(); return put(text); }
  // Held keys need real keys, and a line's end is Enter.
  if (commanding()) { for (const char of text) { const code = remoteKeyOf(char); if (code) stroke(code); } return; }
  (held.ShiftLeft ? text.toUpperCase() : text).split("\n").forEach((line, i) => { if (i) stroke("Enter"); if (line) touch().text(line); });
  checkInput();
  spent();
}
let composing = false;
function clearField() { typer.reset(); field.value = EMPTY; field.setSelectionRange(EMPTY.length, EMPTY.length); }
function typed() {
  const value = field.value;
  if (!value.startsWith(EMPTY)) {
    typer.update("", false);
    for (let i = Math.max(1, EMPTY.length - value.length); i > 0; i--) stroke("Backspace");
    return clearField();
  }
  typer.update(value.slice(EMPTY.length), composing);
  if ((!composing && value.length > EMPTY.length + 40) || value.endsWith("\n")) clearField();
}
field.addEventListener("compositionstart", () => { composing = true; });
field.addEventListener("compositionend", () => { composing = false; typed(); });
field.addEventListener("input", typed);
field.addEventListener("paste", event => {
  const text = event.clipboardData?.getData("text/plain") ?? "";
  if (text.length < 200 && !text.includes("\n")) return;
  event.preventDefault();
  paste(text);
});
field.addEventListener("focus", clearField);
field.addEventListener("blur", () => { typer.finish(); clearField(); });

// ---- Clipboard ----
// A page cannot read a phone's clipboard. What is pasted into it, or chosen as a file, goes into the PC's and is pasted there.
// The direct way may have taken over from the relay meanwhile, on the same PC.
const stillWatching = me => link?.live && (link === me || link.after === me);
const canPaste = (me = link) => stillWatching(me) && !watchOnly;
/** What was done since a paste that the PC has not taken in yet. It comes after it, and the next paste, too: the PC's clipboard holds one. */
let waiting;
const later = Object.fromEntries(["move", "button", "wheel", "key", "text"].map(name => [name, (...what) => waiting.push(pasted => {
  // Enter would send a message without what was not pasted. What was held down before still has to go up.
  if (pasted && !watchOnly || what[1] === false) (waiting ? later : link.hands)[name](...what);
})]));
const UNPASTED = tr("Connection lost while pasting.");
/** `ask` puts something into the PC's clipboard, and then it is pasted there. `done` hears an error where it was not, with `told` where the user knows already. */
function take(ask, done) {
  if (waiting) return void waiting.push(pasted => pasted && canPaste() ? take(ask, done) : done(Error(tr("Couldn't paste.")), true));
  const me = link, mine = waiting = [];
  ask().then(() => {}, error => error).then(async error => {
    // Whoever has just come back does not know yet whether the PC is still there.
    while (waiting === mine && me.unsure && stillWatching(me)) await new Promise(again => setTimeout(again, PROOF_MS));
    // Another session is there by now and has told it.
    if (waiting !== mine || !stillWatching(me)) return done(Error(UNPASTED), waiting !== mine);
    waiting = undefined;
    // What the keyboard goes on with is not there either, and no Ctrl is down.
    if (error) { done(Error(tr("Couldn't paste. {0}", error.message))); clearField(); release(); }
    else { keys("ControlLeft", "KeyV"); done(); }
    for (const run of mine) run(!error);
  });
}
/** Until then nothing else reaches the PC, so it does not wait for as long as with other questions, unless the text is long. */
function put(text) { take(() => ask2pc({ type: "clipboard", text }, 10_000 + text.length / 100), (error, told) => { if (error && !told) say(error.message, 5000); }); }
/** What sends something to the PC, before the user is asked for it. */
const toPc = run => (...what) => watchOnly ? watching() : run(...what);
const paste = toPc(text => {
  if (!text || !canPaste()) return;
  typer.finish();
  // Ctrl+Shift+V is something else.
  release();
  put(text);
});
async function sendFiles(files) {
  const transfer = [...crypto.getRandomValues(new Uint8Array(8))].map(value => value.toString(16).padStart(2, "0")).join(""), me = link;
  try {
    for (const [i, file] of files.entries()) {
      if (file.size > FILES.most << 20) throw Error(tr("{0}: Maximum {1} MB per file.", file.name, FILES.most));
      for (let at = 0, last; !last; at += FILES.piece) {
        say(tr("Sending to PC. {0}{1}%", files.length > 1 ? `${i + 1}/${files.length} · ` : "", file.size ? Math.round(at / file.size * 100) : 0));
        const bytes = new Uint8Array(await file.slice(at, at + FILES.piece).arrayBuffer());
        // While the phone read it, the session may have ended and another begun.
        if (!canPaste(me)) throw Error(tr("Connection lost while sending file."));
        last = at + FILES.piece >= file.size;
        const done = last && i === files.length - 1, send = () => ask2pc({ type: "file", transfer, name: file.name.slice(-200) || "file", piece: toBase64(bytes), first: !at, last, done });
        if (!done) { await send(); continue; }
        // With the last piece they are in the PC's clipboard, which a text before them may still need.
        typer.finish();
        release();
        await new Promise((pasted, failed) => take(send, error => error ? failed(error) : pasted()));
      }
    }
    say(tr("Pasted on PC."), 2500);
  } catch (error) { say(error.message, 5000); }
}
$("#files").onchange = () => { const files = [...$("#files").files]; $("#files").value = ""; if (files.length) sendFiles(files); };
/** The PC's text into the phone's clipboard, also what was copied there before this session. */
function bringCopied() {
  ask2pc({ type: "clipboard" }).then(({ text }) => text ? post({ type: "copy", text }) : say(tr("Nothing copied on the PC."), 2500), error => say(error.message, 5000));
}

// A computer's own keyboard, by where the key is: which language it writes is up to the PC.
const down = new Map();
addEventListener("keydown", event => {
  const code = codeOf(event);
  if (!link?.live || !$("#shade").hidden || question || !KEYS.has(code)) return;
  // What a phone's keyboard writes comes with "input".
  if (event.target === field && (event.isComposing || event.keyCode === 229 || ((event.key.length === 1 || /^(Backspace|Enter)$/.test(code)) && !event.ctrlKey && !event.altKey && !event.metaKey))) return;
  event.preventDefault();
  down.set(code, placeOf(event));
  key(code, true);
});
addEventListener("keyup", event => { const code = releasedBy(event, down); if (down.delete(code)) key(code, false); });
function releaseInput() {
  cancelPointer();
  for (const up of repeating) up();
  for (const code of down.keys()) key(code, false);
  down.clear();
  release();
}
addEventListener("blur", releaseInput);
addEventListener("pagehide", releaseInput);
