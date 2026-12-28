// From letters and keyboards to keys. Keys go by where they are (KeyboardEvent.code); which letter they write is up to the PC.
const placeOf = ({ code }) => code === "Unidentified" ? "" : code || "";
/**
 * Windows with a Korean keyboard takes the right Alt for 한/영. A phone may not tell where a key of a Bluetooth keyboard is, but only what it does or writes.
 * Then that has to say it, or Ctrl+C and the letters typed without the phone's own keyboard would be lost.
 */
function codeOf(event) {
  const { key = "", location } = event;
  if (key === "HangulMode" || key === "HanjaMode") return key === "HangulMode" ? "Lang1" : "Lang2";
  if (placeOf(event)) return event.code;
  if (/^(Control|Shift|Alt|Meta)$/.test(key)) return key + (location === 2 ? "Right" : "Left");
  return KEYS.has(key) ? key : [...key].length === 1 ? remoteKeyOf(key) ?? "" : "";
}
/**
 * Which of the keys that are `down` (each with its place, if that was told) has been let go. It may have no name any more by then, as 한/영 has. Shift and
 * the like always have theirs: without one it was a letter that is written while they are held.
 */
function releasedBy(event, down) {
  const code = codeOf(event), place = placeOf(event);
  return down.has(code) || code && !place ? code : [...down].findLast(([name, held]) => held === place && (place || !/^(Control|Shift|Alt|Meta)/.test(name)))?.[0];
}
// The key a Korean letter sits on, so Ctrl with ㅊ is Ctrl+C.
const JAMO = "ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔㅁㄴㅇㄹㅎㅗㅓㅏㅣㅋㅌㅊㅍㅠㅜㅡㅃㅉㄸㄲㅆㅒㅖ", ON = "qwertyuiopasdfghjklzxcvbnmqwertop";
const SIGNS = Object.fromEntries("`~Backquote -_Minus =+Equal [{BracketLeft ]}BracketRight \\|Backslash ;:Semicolon '\"Quote ,<Comma .>Period /?Slash".split(" ").flatMap(item => [[item[0], item.slice(2)], [item[1], item.slice(2)]]));
function remoteKeyOf(char) {
  const at = JAMO.indexOf(char), letter = at >= 0 ? ON[at] : char;
  if (/^[a-z]$/i.test(letter)) return "Key" + letter.toUpperCase();
  if (/^\d$/.test(letter)) return "Digit" + letter;
  const digit = ")!@#$%^&*(".indexOf(letter);
  return digit >= 0 ? "Digit" + digit : { " ": "Space", "\t": "Tab", "\n": "Enter" }[letter] ?? SIGNS[letter];
}

/** The keys that a text was written with: 욤 is ㅇㅛㅁ. */
const FIRST = [..."ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"], SECOND = "ㅏ ㅐ ㅑ ㅒ ㅓ ㅔ ㅕ ㅖ ㅗ ㅗㅏ ㅗㅐ ㅗㅣ ㅛ ㅜ ㅜㅓ ㅜㅔ ㅜㅣ ㅠ ㅡ ㅡㅣ ㅣ".split(" "),
  THIRD = " ㄱ ㄲ ㄱㅅ ㄴ ㄴㅈ ㄴㅎ ㄷ ㄹ ㄹㄱ ㄹㅁ ㄹㅂ ㄹㅅ ㄹㅌ ㄹㅍ ㄹㅎ ㅁ ㅂ ㅂㅅ ㅅ ㅆ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ".split(" ");
const keysOf = text => text.replace(/[가-힣]/g, letter => { const at = letter.charCodeAt(0) - 0xac00; return FIRST[Math.floor(at / 588)] + SECOND[Math.floor(at % 588 / 28)] + THIRD[at % 28]; });

const HANGUL = /^[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]$/;
/**
 * Follows a text field that a phone keyboard rewrites as it likes, and types the difference on the PC.
 * The Korean letter being put together is held back until it is finished, so it is not typed and erased.
 * While `command` says that Ctrl or the like is held it is keys that count. The phone still joins them to the letter before.
 */
function remoteTyper({ type, erase, holding, command = () => false }) {
  /** `base` is what was in the field at the last `finish`. The phone may go on with its last letter, but that one is somewhere else on the PC. */
  let base = "", all = "", sent = [], held = "", timer;
  function since(value, spaced) {
    if (value.startsWith(base)) return value.slice(base.length);
    const old = [...base], now = [...value];
    let at = 0, keys = "";
    while (at < old.length && old[at] === now[at]) at++;
    const before = keysOf(old.slice(at).join(""));
    while (at < now.length && keys.length < before.length) keys += keysOf(now[at++]);
    if (keys.startsWith(before)) return keys.slice(before.length) + now.slice(at).join("");
    if (before.startsWith(keys)) {
      // Taken away.
      erase(Math.max(1, old.length - now.length));
      base = value;
      return "";
    }
    // Corrected, which would change what is there now. What was typed since stays, and only the space that made the phone do it is new.
    if (held) type(held);
    const end = spaced ? "" : /\s*$/.exec(value)[0];
    base = value.slice(0, value.length - end.length);
    sent = [];
    return end;
  }
  function update(value, composing) {
    clearTimeout(timer);
    const now = [...since(value, /\s$/.test(all))];
    all = value;
    let same = 0;
    while (same < sent.length && same < now.length && sent[same] === now[same]) same++;
    if (command()) {
      const before = keysOf(sent.join("") + held), keys = keysOf(now.join(""));
      if (keys.length > before.length && keys.startsWith(before)) { leave(); return type(keys.slice(before.length)); }
    }
    held = "";
    if (composing && same < now.length && HANGUL.test(now[now.length - 1]) && now.length >= sent.length) held = now.pop();
    if (sent.length > same) erase(sent.length - same);
    if (now.length > same) type(now.slice(same).join(""));
    sent = now;
    holding(held);
    if (held) timer = setTimeout(() => update(all, false), 900);
  }
  function leave() { base = all; sent = []; holding(held = ""); }
  /** Before a click or another key: the letter belongs to what was written so far, and not to where those lead. */
  const finish = () => { if (held) update(all, false); leave(); };
  return { update, type, finish, reset() { clearTimeout(timer); all = ""; leave(); } };
}
