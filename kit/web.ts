import type { TextStyle, ViewStyle } from "react-native";
import { t } from "../core/shared/words";
import { hasMouse, isDesk, isWeb } from "./os";

// This plugin typechecks without the DOM library. Declare only what this module uses.
declare const localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void } | undefined;

interface DomEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  pointerType?: string;
  pageX?: number;
  pageY?: number;
  target?: unknown;
  clipboardData?: { getData(type: string): string; setData(type: string, value: string): void } | null;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

interface DomNode {
  id: string;
  tabIndex: number;
  style: Record<string, string>;
  scrollLeft: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  tagName: string;
  isContentEditable: boolean;
  parentElement: DomNode | null;
  getClientRects(): { length: number };
  getBoundingClientRect(): { left: number; bottom: number };
  click(): void;
  setAttribute(name: string, value: string): void;
  value: string;
  append(node: DomNode): void;
  remove(): void;
  scrollIntoView(options: { block: "nearest" }): void;
  contains(node: unknown): boolean;
  querySelectorAll(selector: string): Iterable<DomNode>;
  addEventListener(type: string, listener: (event: DomEvent) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event: DomEvent) => void, options?: unknown): void;
  focus(options?: { preventScroll?: boolean }): void;
  querySelector(selector: string): DomNode | null;
}

declare const document:
  | {
      activeElement: unknown;
      createElement(tag: string): DomNode;
      body: unknown;
      execCommand(command: string, showUi: boolean, value: string): boolean;
      addEventListener(type: string, listener: (event: DomEvent) => void, options?: unknown): void;
      removeEventListener(type: string, listener: (event: DomEvent) => void, options?: unknown): void;
    }
  | undefined;
declare const getComputedStyle: (node: DomNode) => Record<string, string>;
declare const navigator: { clipboard?: { readText(): Promise<string>; write?(items: unknown[]): Promise<void> } } | undefined;
declare const ClipboardItem: (new (data: Record<string, Promise<unknown>>) => unknown) | undefined;
declare const Blob: new (parts: Uint8Array[], how: { type: string }) => unknown;

/** Web-only style keys (outline, userSelect, cursor, boxShadow) that React Native's types omit. */
export const webStyle = (style: Record<string, unknown>) => style as ViewStyle & TextStyle;

/** On web, a React Native View ref is its DOM element. */
function asNode(ref: unknown): DomNode | null {
  if (!isWeb || !ref || typeof (ref as DomNode).addEventListener !== "function") return null;
  return ref as DomNode;
}

/** Hears events of a node, or of the whole page, until the function it returns is called. */
function hear(node: Pick<DomNode, "addEventListener" | "removeEventListener">, events: Record<string, (event: DomEvent) => void>, options?: unknown): () => void {
  const all = Object.entries(events);
  all.forEach(([type, run]) => node.addEventListener(type, run, options));
  return () => all.forEach(([type, run]) => node.removeEventListener(type, run, options));
}

/** Reads a value the Paseo app stored for itself. Web and desktop only; null elsewhere. */
export function readAppStorage(key: string): string | null {
  if (!isWeb || typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Remembers something of ours in this app of this computer, or forgets it. */
export function keepAppStorage(key: string, value: string | null) {
  try { if (value === null) localStorage?.removeItem(key); else localStorage?.setItem(key, value); } catch { /* Then it is as long as the page is open. */ }
}

let pointerType = "touch";
let shiftDown = false;
let tracking = false;

function track() {
  if (!isWeb || tracking || typeof document === "undefined") return;
  tracking = true;
  pointerType = "mouse";
  document.addEventListener(
    "pointerdown",
    (event) => {
      pointerType = event.pointerType || "mouse";
      shiftDown = event.shiftKey;
    },
    true,
  );
  document.addEventListener("keydown", (event) => (shiftDown = event.shiftKey), true);
  document.addEventListener("keyup", (event) => (shiftDown = event.shiftKey), true);
}

/** "mouse", "pen" or "touch": the device behind the latest press. Off the web it is always the same one. */
export function lastPointerType(): string {
  track();
  return isWeb ? pointerType : hasMouse ? "mouse" : "touch";
}

/** Follows a pointer that is down until it is let go, `done`, or taken away. Meanwhile a finger does not scroll. Does nothing off the web. */
export function followPointer(move: (pageY: number, pageX: number) => void, end: (done: boolean) => void): () => void {
  if (!isWeb || typeof document === "undefined") return () => {};
  const hold = (event: DomEvent) => event.preventDefault();
  return hear(document, { pointermove: event => move(event.pageY ?? 0, event.pageX ?? 0), pointerup: () => end(true), pointercancel: () => end(false), touchmove: hold, selectstart: hold }, { capture: true, passive: false });
}

/** For what is pressed while a field is written in: the field keeps the focus, which would end the writing, and with it what is there to press. Web only. */
export const keepsFocus = isWeb ? { onMouseDown: (event: { preventDefault(): void }) => event.preventDefault() } : {};

/** Whether Shift was held at the latest press or key. Web only. */
export function isShiftDown(): boolean {
  track();
  return shiftDown;
}

interface GridKey {
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
}

interface GridDomHandlers {
  /** Returns true when the key was handled, which stops the browser's default action. */
  onKey(key: GridKey): boolean;
  /** All that has been typed since a key was last handled, while it is being typed. Returns false where nothing can be. */
  onType(text: string): boolean;
  /** The focus goes elsewhere. */
  onLeave(): void;
  onPaste(text: string): void;
  /** The text to put on the clipboard for copy and cut, or null to leave the event alone. */
  onCopy(cut: boolean): string | null;
  onCut(): void;
}

/**
 * Makes a grid element focusable like a spreadsheet: keys, and the browser's own copy, cut and
 * paste events, which need no clipboard permission. Web only; returns a no-op elsewhere.
 */
export function bindGridDom(ref: unknown, handlers: GridDomHandlers): () => void {
  const node = asNode(ref);
  if (!node) return () => {};
  node.tabIndex = 0;
  node.style.outline = "none";
  // A drag picks cells. Without this the browser marks the letters in them as well.
  node.style.userSelect = node.style.webkitUserSelect = "none";
  // Hangul is only composed in a text box. So one that nobody sees has the focus for the grid, but not on a phone, whose keyboard would come up.
  const box = document!.createElement("textarea");
  Object.assign(box.style, { position: "absolute", left: "0", top: "0", width: "1px", height: "1px", padding: "0", border: "0", opacity: "0", resize: "none", pointerEvents: "none" });
  box.tabIndex = -1;
  box.setAttribute("aria-label", t("Edit cell"));
  node.append(box);
  const toBox = () => box.focus({ preventScroll: true }), onFocus = () => { box.value = ""; if (lastPointerType() !== "touch") toBox(); };
  const onInput = () => { if (!handlers.onType(box.value)) box.value = ""; }, onLeave = () => handlers.onLeave();
  const onKeyDown = (event: DomEvent) => {
    if (event.isComposing) return;
    const handled = handlers.onKey({
      key: event.key,
      ctrl: event.ctrlKey || event.metaKey,
      shift: event.shiftKey,
      alt: event.altKey,
    });
    if (handled) {
      box.value = "";
      event.preventDefault();
      event.stopPropagation();
    } else if (event.target === node) toBox();
  };
  // With nothing selected, browsers fire copy, cut and paste at the body, not at the focused element, so these listen
  // on the document and act only while the grid has focus. In the middle of typing they are for what was typed.
  const focused = () => document?.activeElement === node || document?.activeElement === box && !box.value;
  const onPaste = (event: DomEvent) => {
    if (!focused()) return;
    const text = event.clipboardData?.getData("text/plain");
    if (text === undefined) return;
    event.preventDefault();
    handlers.onPaste(text);
  };
  const copyHandler = (cut: boolean) => (event: DomEvent) => {
    if (!focused()) return;
    if (!event.clipboardData) return;
    const text = handlers.onCopy(cut);
    if (text === null) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    if (cut) handlers.onCut();
  };
  hear(box, { input: onInput, blur: onLeave });
  const ends = [hear(node, { keydown: onKeyDown, focus: onFocus }), hear(document!, { paste: onPaste, copy: copyHandler(false), cut: copyHandler(true) }), () => box.remove()];
  return () => ends.forEach(end => end());
}

/**
 * For a text box of several lines that is only one line high: shows the line with the cursor in
 * full while typing, and the start of the text otherwise. Web only; a no-op elsewhere.
 */
export function bindOneLine(ref: unknown, lineHeight: number): () => void {
  const node = asNode(ref);
  if (!node) return () => {};
  const onScroll = () => {
    const top = Math.round(node.scrollTop / lineHeight) * lineHeight;
    if (Math.abs(node.scrollTop - top) >= 1) node.scrollTop = top;
  };
  // Browsers do not follow the cursor after an undo or a line break typed by a program.
  const onInput = () => {
    const { value, selectionStart } = ref as { value: string; selectionStart: number };
    node.scrollTop = (value.slice(0, selectionStart).split("\n").length - 1) * lineHeight;
  };
  const onBlur = () => { node.scrollTop = node.scrollLeft = 0; };
  return hear(node, { scroll: onScroll, input: onInput, blur: onBlur });
}

const tips = new Map<string, { ref(view: unknown): void }>();
/** What a button without words says when the pointer rests on it: in a browser the element's title, in the app without one a prop of its Views. */
export function tip(label: string): { ref?(view: unknown): void } | undefined {
  if (!isWeb) return isDesk ? { tooltip: label } as object : undefined;
  if (!tips.has(label)) tips.set(label, { ref: view => { asNode(view)?.setAttribute("title", label); } });
  return tips.get(label);
}

/** Whether keys go into this as text. */
const typedIn = ({ tagName, isContentEditable }: DomNode) => isContentEditable || /^(input|textarea|select)$/i.test(tagName);

const ROW = "paseo-office-row";
/** Marks the row that the keys of a computer are at, for `showRow`. */
export const cursorRow = (on: boolean) => isWeb && on ? { id: ROW } : undefined;

/**
 * Keys pressed in a list or on one of its rows, before the row has them. `own` says that no row has the focus, `other` that something
 * has it which is not the marked row, as a button. What is typed into a box in the list stays there. Web only; returns a no-op elsewhere.
 */
export function bindListKeys(ref: unknown, onKey: (key: GridKey & { own: boolean; other: boolean }) => boolean): () => void {
  const node = asNode(ref);
  if (!node) return () => {};
  node.tabIndex = 0;
  node.style.outline = "none";
  const listener = (event: DomEvent) => {
    const target = event.target as DomNode, own = target === node;
    if (event.isComposing || typedIn(target)) return;
    if (!onKey({ key: event.key, ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey, alt: event.altKey, own, other: !own && target.id !== ROW })) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return hear(node, { keydown: listener }, true);
}

/** Scrolls a list only as far as its marked row needs to be seen. One too far away to be drawn is looked for at its `share` of the list. */
export function showRow(ref: unknown, share: number): (() => void) | undefined {
  const node = asNode(ref), row = () => node?.querySelector(`[id="${ROW}"]`);
  if (row()) return void row()!.scrollIntoView({ block: "nearest" });
  if (node) for (const view of node.querySelectorAll("div")) if (view.scrollHeight > view.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(view).overflowY)) {
    view.scrollTop = share * view.scrollHeight - view.clientHeight / 2;
    break;
  }
  const timer = setTimeout(() => row()?.scrollIntoView({ block: "nearest" }), 80);
  return () => clearTimeout(timer);
}

export const holdsFocus = (ref: unknown) => typeof document !== "undefined" && !!asNode(ref)?.contains(document.activeElement);
/** The same, but for a box in it that is typed in: the keys are for that. */
export const holdsKeys = (ref: unknown) => holdsFocus(ref) && !typedIn(document!.activeElement as DomNode);
/** Whether the keys are for something outside of this View. Where nothing has the focus they are not. */
export const focusElsewhere = (ref: unknown) =>
  typeof document !== "undefined" && !!document.activeElement && document.activeElement !== document.body && !holdsFocus(ref);

/** Below what has the focus: where a menu opens that a key asked for, as such a press says 0, 0. Web only. */
export function belowFocus(): { pageX: number; pageY: number } | undefined {
  const node = isWeb && typeof document !== "undefined" && document.activeElement as DomNode | null;
  if (!node || node === document?.body) return undefined;
  const { left, bottom } = node.getBoundingClientRect();
  return { pageX: left, pageY: bottom };
}

/**
 * While a menu is open over a panel the keys there are its own: the arrows, Home and End go through its lines, Enter and space press one,
 * Escape closes it, and the others do nothing behind it. A press anywhere else closes it too, and what is typed there, as in the chat, goes
 * where it should. What had the focus has it again after. `keyed`: a key opened it, so that its first line is at hand. Web only.
 */
export function closeOnLeave(ref: unknown, close: () => void, keyed = false): () => void {
  const node = asNode(ref), panel = node?.parentElement;
  if (!panel || typeof document === "undefined") return () => {};
  const before = document.activeElement as DomNode | null, linesOf = () => [...node.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"])')];
  if (keyed) linesOf()[0]?.focus({ preventScroll: true });
  const onKey = (event: DomEvent) => {
    // A key while nothing has the focus is still meant for the menu, but not for one that is behind another tab.
    if (event.target === document?.body ? !node.getClientRects().length : !panel.contains(event.target)) return;
    const lines = linesOf(), at = lines.indexOf(document?.activeElement as DomNode);
    const to = { ArrowDown: (at + 1) % lines.length, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
    if (to !== undefined) lines.at(to)?.focus();
    else if (event.key === "Enter" || event.key === " ") lines[at]?.click();
    else if (event.key === "Escape") close();
    event.preventDefault();
    event.stopPropagation();
  };
  const onPress = (event: DomEvent) => { if (!panel.contains(event.target)) close(); };
  const leave = hear(document, { keydown: onKey, pointerdown: onPress }, true);
  return () => {
    leave();
    // The line that had it is gone by now, and who opened the menu may have given it to something else.
    if (document?.activeElement === document?.body) before?.focus?.({ preventScroll: true });
  };
}

/** Breaks the line at the cursor of the focused text box, in a way Ctrl+Z takes back. Web only. */
export function typeLineBreak() {
  document?.execCommand("insertText", false, "\n");
}

/**
 * A browser puts a space for every line break in what is pasted into a field of one line, which makes one name of a column out of
 * Excel. This puts commas there, for fields that take several. For as long as the field is there. Web only.
 */
export function pasteLines(ref: unknown) {
  asNode(ref)?.addEventListener("paste", event => {
    const lines = (event.clipboardData?.getData("text/plain") ?? "").split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
    if (lines.length < 2) return;
    event.preventDefault();
    document?.execCommand("insertText", false, lines.join(", "));
  });
}

/** Focuses a View's element without scrolling the page. Web only. */
export function focusDom(ref: unknown) {
  asNode(ref)?.focus({ preventScroll: true });
}

export interface DomScroller {
  scrollTo(x: number, y: number): void;
  cleanup(): void;
}

/**
 * Turns a View into a two-way scrolling element, which React Native's ScrollView is not on the
 * web. Reports every scroll position. Web only; null elsewhere.
 */
export function enableDomScroll(
  ref: unknown,
  onScroll: (x: number, y: number) => void,
): DomScroller | null {
  const node = asNode(ref);
  if (!node) return null;
  node.style.overflow = "auto";
  // Two-finger pinch zooms the sheet, not the whole page.
  node.style.touchAction = "pan-x pan-y";
  node.style.overscrollBehavior = "contain";
  const cleanup = hear(node, { scroll: () => onScroll(node.scrollLeft, node.scrollTop) }, { passive: true });
  return {
    scrollTo(x, y) {
      node.scrollLeft = x;
      node.scrollTop = y;
    },
    cleanup,
  };
}

/** What a wheel says, here and in the app without a browser. `deltaMode` is not 0 where it counts lines. */
export interface Wheel { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean; pageX: number; pageY: number }
/** How much larger a turn of the wheel makes what is under it. */
export const wheelZoom = (deltaY: number) => Math.exp(-deltaY / 300);

/**
 * Ctrl+wheel and trackpad pinch over an element, which browsers report as a wheel event with
 * Ctrl held. Calls back with the zoom factor and the pointer's page position. Web only.
 */
export function onZoomWheel(ref: unknown, onZoom: (factor: number, pageX: number, pageY: number) => void): () => void {
  const node = asNode(ref);
  if (!node) return () => {};
  const listener = (event: DomEvent & { deltaY?: number; pageX?: number; pageY?: number }) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    onZoom(wheelZoom(event.deltaY ?? 0), event.pageX ?? 0, event.pageY ?? 0);
  };
  return hear(node, { wheel: listener }, { passive: false });
}

/**
 * Puts a text on the clipboard together with a page that says the same, of which Excel, Word and Outlook take the page. The browser's own way
 * to write both cleans the page of what is meant for Excel, so this answers a copy of its own. False where it did not come to that. Within a press, web only.
 */
export function copyPage(page: string, text: string): boolean {
  if (!isWeb || typeof document === "undefined") return false;
  let done = false;
  const end = hear(document, { copy: event => {
    event.clipboardData?.setData("text/html", page);
    event.clipboardData?.setData("text/plain", text);
    event.preventDefault();
    // Paseo has one that would put there what is marked in a message.
    event.stopImmediatePropagation();
    done = !!event.clipboardData;
  } }, true);
  try { document.execCommand("copy", false, ""); } catch { /* Then the text alone will do. */ } finally { end(); }
  return done;
}

export const canCopyPng = () => isWeb && typeof ClipboardItem !== "undefined" && typeof navigator !== "undefined" && !!navigator.clipboard?.write;
/** Puts a picture on the clipboard that is still being made: the browser wants to be asked while the button is pressed. In base64. Web only. */
export const copyPng = (png: Promise<string>) => navigator!.clipboard!.write!([new ClipboardItem!({
  "image/png": png.then(data => new Blob([Uint8Array.from(atob(data), sign => sign.charCodeAt(0))], { type: "image/png" })) })]);

/** The system clipboard's text, when the browser allows reading it. */
export async function readClipboardText(): Promise<string | null> {
  if (!isWeb || typeof navigator === "undefined" || !navigator.clipboard) return null;
  try {
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}
