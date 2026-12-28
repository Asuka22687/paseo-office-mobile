// What a viewer and TailRemote's Windows host say to each other, byte by byte, and every value that was taken over from it. The
// page in the frame, the server and the tests all take them from here. Only server/remote/host.ts knows more: it starts
// TailRemote and calls its HTTP API. No imports.
//
// `npm run engine -- --update` reads the comments that begin with the name of TailRemote and a file of it (scripts/engine.cjs):
//   least: 140, // TailRemote: <file> INERTIA_MIN_SPEED     the same constant there. A new number is written here.
//   start: 12, // TailRemote: <file> `totalTravel) < #`     the number at # where it has no name there. ~ is any other number.
//   TailRemote: <file> `createDataChannel('input')`         code that follows that file and needs these words in it.
// What it finds no more has to be looked at by someone. A value that shall differ from TailRemote's gets no such comment.

/** The channels a viewer opens: one for everything that must arrive, one for free pointer moves. TailRemote: web/session.js `createDataChannel('input')` `createDataChannel('mouse', { ordered: false, maxRetransmits: 0 })` */
export const channels = { input: ["input", { ordered: true }], mouse: ["mouse", { ordered: false, maxRetransmits: 0 }] } as const;
/** TailRemote: windows/host/rtc/Session.cpp `msg == "request-keyframe"` `msg == "sas"` */
export const words = { keyframe: "request-keyframe", sas: "sas" } as const;
/** The first byte of a message. */
const Kind = {
  MOVE: 1, // TailRemote: web/input-sender.js BIN_MOUSE_MOVE
  DOWN: 2, // TailRemote: web/input-sender.js BIN_MOUSE_DOWN
  UP: 3, // TailRemote: web/input-sender.js BIN_MOUSE_UP
  WHEEL: 4, // TailRemote: web/input-sender.js BIN_WHEEL
  KEY_DOWN: 5, // TailRemote: web/input-sender.js BIN_KEY_DOWN
  KEY_UP: 6, // TailRemote: web/input-sender.js BIN_KEY_UP
  TEXT: 7, // TailRemote: web/input-sender.js BIN_TEXT
  POINTER_IN_VIDEO: 0x10, // TailRemote: web/input-sender.js BIN_CURSOR_EMBEDDED
  POINTER: 0x11, // TailRemote: web/input-sender.js BIN_CURSOR_SHAPE
  CLIPBOARD: 0x12, // TailRemote: web/input-sender.js BIN_CLIPBOARD_TEXT
  SAS: 0x14, // TailRemote: web/input-sender.js BIN_SAS_RESULT
} as const;

/** What the picture may take: frames and megabits a second, and the longest side where it is made smaller. */
export const QUALITIES = {
  low: {
    fps: 30, // TailRemote: web/app.js `dataSaver ? # : Math.min`
    mbps: 3, // TailRemote: web/app.js `maxBitrateMbps: dataSaver ? # :`
    side: 1920, // TailRemote: web/display-mode.js `longCap = dataSaver ? # :`
  },
  normal: { fps: 30, mbps: 8, side: 0 }, high: { fps: 60, mbps: 20, side: 0 },
} as const;

/** Files for the PC's clipboard: the largest, in MB, which a picture may be to get in as one, and how many bytes of it go at once. */
export const FILES = {
  most: 32, // TailRemote: windows/host/transfer/TransferClipboard.cpp `kMaxEncodedClipboardImageBytes = #u * 1024u * 1024u`
  piece: 384 * 1024,
} as const;

/** Browsers offer H.264 for 720p whatever they can play, and the host would shrink the screen to that. TailRemote: web/codec.js `profile-level-id=` */
export const wholeScreen = (sdp: string) => sdp.replace(/(profile-level-id=[0-9a-f]{4})[0-9a-f]{2}/gi, "$134");

// ---- How the phone's page feels ----
/**
 * Two fingers mean something once their middle or their distance has changed by `start` px. They zoom if the distance has by at
 * least `spread`, and by `share` of the way of the middle, and scroll otherwise. That is decided once and holds until they leave.
 */
export const PAIR = {
  start: 12, // TailRemote: web/input-touch.js `totalTravel) < #`
  spread: 10, // TailRemote: web/input-touch.js `totalSpread >= #`
  share: 0.7, // TailRemote: web/input-touch.js `totalTravel * #`
};
/** Going on after a flick, in px and seconds: from `least` on, never faster than `most`, until `stop`. A touch that catches it faster than `caught` is no click. */
export const GLIDE = {
  least: 140, // TailRemote: web/input-touch.js INERTIA_MIN_SPEED
  most: 2800, // TailRemote: web/input-touch.js INERTIA_MAX_SPEED
  stop: 18, // TailRemote: web/input-touch.js INERTIA_STOP_SPEED
  caught: 180, // TailRemote: web/input-touch.js INERTIA_CATCH_SPEED
  friction: 5.5, // TailRemote: web/input-touch.js SCROLL_INERTIA_FRICTION
  idleMs: 65, // TailRemote: web/input-touch.js INERTIA_MAX_IDLE_MS
  smooth: 0.03, // TailRemote: web/input-touch.js `Math.min(1, dt / #)`
};
/** Dragging in the touch mode, a finger this near to the edge brings what is beyond it, faster the nearer it is. In px and seconds. */
export const BORDER = {
  width: 40, // TailRemote: web/input-touch.js EDGE_MARGIN
  slow: 140, // TailRemote: web/input-touch.js EDGE_MIN_SPEED
  fast: 360, // TailRemote: web/input-touch.js EDGE_MAX_SPEED
};
/** What a finger feels that was held, in ms. */
export const BUZZ = 4; // TailRemote: web/input-touch.js `vibrate?.(#)`
/** From when on a direct connection is too slow for what is sent. Over Paseo's the PC sends less by itself (server/remote/relay.ts). */
export const WEAK = {
  loss: 5, // TailRemote: web/overlay.js `&& loss >= #`
  delay: 220, // TailRemote: web/overlay.js `rtt >= # && pkts`
  dropped: 5, // TailRemote: web/overlay.js `dropped >= #`
  times: 4, // TailRemote: web/overlay.js `requiredStreak = #`
  after: 5, // TailRemote: web/overlay.js `warmupTicks = #`
};
const POINTER = {
  slow: 0.35, // TailRemote: web/input-touch.js `(speedPxPerMs - #) / ~`
  range: 1.15, // TailRemote: web/input-touch.js `(speedPxPerMs - ~) / #`
  more: 0.6, // TailRemote: web/input-touch.js `return 1 + # * t`
  before: 0.55, // TailRemote: web/input-touch.js `mouseVelEma * # + instSpeed`
  now: 0.45, // TailRemote: web/input-touch.js `instSpeed * #`
};
const share = (value: number) => Math.min(1, Math.max(0, value));
/** How much further than the finger the pointer goes: as far while the finger is slow (px a ms), so that a small target is hit, and up to 1.6 times as far when it is fast. */
export function quicker(speed: number) {
  const fast = share((speed - POINTER.slow) / POINTER.range);
  return 1 + POINTER.more * fast * fast * (3 - 2 * fast);
}
/** The finger's speed goes by its last few events: one alone jumps, as a phone reports them once per picture of its screen. */
export const pace = (before: number, way: number, passed: number) => {
  const now = way / Math.min(80, Math.max(4, passed));
  return passed > 80 ? 0 : before ? before * POINTER.before + now * POINTER.now : now;
};
const WAIT = {
  long: 80, // TailRemote: web/codec.js `rttMs >= #) applyVideo(50)`
  most: 50, // TailRemote: web/codec.js `rttMs >= 80) applyVideo(#)`
  middle: 20, // TailRemote: web/codec.js `rttMs >= #) applyVideo(30)`
  some: 30, // TailRemote: web/codec.js `rttMs >= 20) applyVideo(#)`
  none: 3, // TailRemote: web/codec.js `rttMs < #) applyVideo(0)`
  short: 15, // TailRemote: web/codec.js `rttMs < #) applyVideo(null)`
};
/**
 * How long pictures wait for late ones before they are shown, in ms, by the delay of the connection. Nothing where there is
 * hardly any, and with much of it enough that they do not come in jerks. null leaves it to the browser, undefined as it is.
 */
export const patience = (delay: number) =>
  delay >= WAIT.long ? WAIT.most : delay >= WAIT.middle ? WAIT.some : delay < WAIT.none ? 0 : delay < WAIT.short ? null : undefined;

// ---- What is sent and heard ----
const encoder = new TextEncoder(), decoder = new TextDecoder();
const unit = (value: number) => Math.round(share(value) * 65535);

// The layouts. TailRemote: windows/host/rtc/Input.cpp `mods(u8), x(u16), y(u16), seq(u32)` `mods(u8), button(u8), x(u16), y(u16), seq(u32)`
// TailRemote: windows/host/rtc/Input.cpp `flags(u8: bit0=pixel, bit1=hasCoords), x(u16), y(u16), dx(f32), dy(f32)`
// TailRemote: windows/host/rtc/Input.cpp `mods(u8), repeat(u8), codeLen(u8), utf8(code)` `byteLen(u16le), utf8(text)`
/** `seq` counts moves and buttons together, so that an old position never undoes a newer one. */
function pointer(kind: number, x: number, y: number, seq: number, button?: number) {
  const press = button !== undefined, view = new DataView(new ArrayBuffer(press ? 11 : 10)), at = press ? 3 : 2;
  view.setUint8(0, kind);
  if (press) view.setUint8(2, button);
  view.setUint16(at, unit(x), true);
  view.setUint16(at + 2, unit(y), true);
  view.setUint32(at + 4, seq, true);
  return new Uint8Array(view.buffer);
}
function wheel(x: number, y: number, dx: number, dy: number) {
  const view = new DataView(new ArrayBuffer(15));
  view.setUint8(0, Kind.WHEEL);
  view.setUint8(2, 3); // In pixels, and at this place.
  view.setUint16(3, unit(x), true);
  view.setUint16(5, unit(y), true);
  view.setFloat32(7, dx, true);
  view.setFloat32(11, dy, true);
  return new Uint8Array(view.buffer);
}
function key(code: string, down: boolean) {
  const name = encoder.encode(code);
  return Uint8Array.of(down ? Kind.KEY_DOWN : Kind.KEY_UP, 0, 0, name.length, ...name);
}
const PIECE = 4096;
/** Whole letters in every piece. */
export function text(value: string): Uint8Array[] {
  const bytes = encoder.encode(value), pieces: Uint8Array[] = [];
  for (let at = 0, end; at < bytes.length; at = end) {
    end = Math.min(at + PIECE, bytes.length);
    while ((bytes[end] & 0xc0) === 0x80) end--;
    const piece = new Uint8Array(3 + end - at);
    piece[0] = Kind.TEXT;
    new DataView(piece.buffer).setUint16(1, end - at, true);
    piece.set(bytes.subarray(at, end), 3);
    pieces.push(piece);
  }
  return pieces;
}

type Send = (bytes: Uint8Array) => void;
/** Someone's hands on the PC. `sure` arrives always and in order, `fast` may get lost. */
export function hands(sure: Send, fast: Send = sure) {
  let x = 0, y = 0, seq = 0, held = 0, settle: ReturnType<typeof setTimeout> | undefined;
  const next = () => seq = (seq + 1) >>> 0 || 1, move = () => pointer(Kind.MOVE, x, y, next());
  return {
    move(toX: number, toY: number) {
      x = toX; y = toY;
      clearTimeout(settle);
      const bytes = move();
      if (fast !== sure) fast(bytes);
      // One lost packet holds up everything after it on the sure channel. The host drops whichever of the two comes later.
      if (held || fast === sure) sure(bytes);
      // Where the pointer comes to rest must arrive, and be newer than a press that was overtaken.
      if (fast !== sure) settle = setTimeout(() => sure(move()), 40);
    },
    button(button: number, down: boolean) {
      clearTimeout(settle);
      held = down ? held | 1 << button : held & ~(1 << button);
      sure(pointer(down ? Kind.DOWN : Kind.UP, x, y, next(), button));
    },
    wheel(dx: number, dy: number) { clearTimeout(settle); sure(wheel(x, y, dx, dy)); },
    key(code: string, down: boolean) { sure(key(code, down)); },
    text(value: string) { text(value).forEach(sure); },
    close() { clearTimeout(settle); },
  };
}
/** Of two free moves in a row only the last one matters. */
export const isMove = (bytes: Uint8Array) => bytes[0] === Kind.MOVE;

export type Said =
  | { t: "pointer"; form: string } | { t: "pointerInVideo"; on: boolean } | { t: "clipboard"; text?: string } | { t: "sas"; ok: boolean }
  | { t: "replaced" } | { t: "changed" };
/**
 * What the host says in the input channel. Anything unknown is nothing.
 * TailRemote: windows/host/rtc/Session.cpp `0x10u, embedded` `frame[0] = 0x11u` `0x14u, ok` `display-configuration-changed`
 * TailRemote: windows/host/HostSessionRoutes.cpp `direction-switched` `session-replaced`
 * TailRemote: windows/host/transfer/TransferClipboard.cpp `frame.push_back(0x12u)`
 */
export function heard(data: string | Uint8Array): Said | undefined {
  if (typeof data === "string") return data === "session-replaced" ? { t: "replaced" } : /^(display-configuration-changed|direction-switched)$/.test(data) ? { t: "changed" } : undefined;
  if (data.length < 2) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength), words = (at: number, length: number) => decoder.decode(data.subarray(at, at + length));
  switch (data[0]) {
    case Kind.POINTER: return { t: "pointer", form: words(2, data[1]) };
    case Kind.POINTER_IN_VIDEO: return { t: "pointerInVideo", on: data[1] !== 0 };
    // Its lowest bit says that the text is too long for here. It has to be fetched.
    case Kind.CLIPBOARD: return data.length < 6 ? undefined : { t: "clipboard", text: data[1] & 1 ? undefined : words(6, view.getUint32(2, true)) };
    case Kind.SAS: return { t: "sas", ok: data[1] !== 0 };
  }
}

/** The keys it knows, by where they are on a keyboard (`KeyboardEvent.code`). TailRemote: windows/host/rtc/Input.cpp `kHangulSlot` */
export const KEYS = new Set([
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map(letter => "Key" + letter), ..."0123456789".split("").flatMap(digit => ["Digit" + digit, "Numpad" + digit]),
  ...Array.from({ length: 24 }, (_, i) => "F" + (i + 1)),
  ..."Escape Minus Equal Backspace Tab BracketLeft BracketRight Enter Semicolon Quote Backquote Backslash IntlBackslash Comma Period Slash Space CapsLock".split(" "),
  ..."ControlLeft ControlRight ShiftLeft ShiftRight AltLeft AltRight MetaLeft MetaRight ContextMenu Lang1 Lang2".split(" "),
  ..."ArrowUp ArrowDown ArrowLeft ArrowRight Home End PageUp PageDown Insert Delete PrintScreen ScrollLock Pause NumLock".split(" "),
  ..."NumpadMultiply NumpadSubtract NumpadAdd NumpadDecimal NumpadEnter NumpadDivide AudioVolumeMute AudioVolumeDown AudioVolumeUp".split(" "),
]);
