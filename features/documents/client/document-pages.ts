import { itemAt as pageAt } from "../../../kit/offsets";
import { t } from "../../../core/shared/words";
export { pageAt };

export const PAGE_GAP = 12;
const READING_LINE = 0.35;

/** Anchor the document edges on rotation, even when several slides fit in portrait. */
export function resizeAnchor(top: number, maxY: number, pad: number, height: number, nextHeight: number) {
  if (top <= 0) return { from: pad, to: pad };
  if (maxY - top < 1) return { from: height - pad, to: nextHeight - pad };
  return { from: height * READING_LINE, to: nextHeight * READING_LINE };
}

export function pageTop(tops: readonly number[], page: number, height: number): number {
  const max = Math.max(0, tops[tops.length - 1] - height);
  return Math.min(max, tops[page] - tops[0]);
}

export function pageWindow(tops: readonly number[], top: number, height: number, target: number | null = null) {
  // A gap above a page must not trigger a full image request for the preceding page.
  const first = pageAt(tops, top + PAGE_GAP);
  const last = Math.max(first, pageAt(tops, top + height - 1));
  // Several short slides can share the same scroll position near the end.
  if (target !== null && target >= first && target <= last) {
    return { first, last, current: target };
  }
  const end = tops[tops.length - 1];
  const current = top <= 0 ? 0 : top + height >= end ? last : pageAt(tops, top + height * READING_LINE);
  return { first, last, current };
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/**
 * How far the text at a point goes to the left and right, all as shares of the page: its column where the page has several, or else
 * everything on the page. `ink` is what `Ink` in workers/office.cs found out. Null where nothing is known.
 */
export function textAt(ink: string | undefined, x: number, y: number): { left: number; right: number } | null {
  if (!ink) return null;
  const six = Array.from(ink, letter => LETTERS.indexOf(letter)), cols = six[0] << 2 | six[1] >> 4, rows = (six[1] & 15) << 4 | six[2] >> 2;
  /** How many of the lines of squares in this part of the page have something in each column of squares. */
  const look = (from: number, to: number) => {
    const hits = new Array<number>(cols).fill(0);
    let lines = 0;
    for (let row = Math.max(0, from); row < Math.min(rows, to); row++) {
      let any = 0;
      for (let col = 0, at = 16 + row * cols; col < cols; col++, at++) if (six[Math.floor(at / 6)] >> 5 - at % 6 & 1) any = ++hits[col];
      if (any) lines++;
    }
    // A title across two columns, or a line that runs over, does not join them.
    const full = hits.map(count => count > lines * 0.1);
    return { hits, lines, full, first: full.indexOf(true), last: full.lastIndexOf(true) };
  };
  const row = Math.floor(y * rows), looks = [0.08, 0.2, 0.4, 1].map(share => look(row - Math.round(rows * share), row + Math.round(rows * share) + 1)), [near, , , page] = looks;
  // A speck is no text.
  const some = page.hits.map(count => count > 1), left = some.indexOf(true), right = some.lastIndexOf(true);
  if (left < 0) return null;
  // What is blank here parts two columns if something stands on both sides of it, here or farther up and down. A few lines alone might
  // only have their words end at the same place.
  const blank = (col: number) => !near.full[col] && looks.some(({ full, lines, first, last }) => !full[col] && lines > 10 && col > first && col < last);
  const gap = (col: number) => blank(col) && (blank(col - 1) || blank(col + 1));
  let from = Math.max(left, Math.min(right, Math.floor(x * cols)));
  for (let step = 1; gap(from) && step < cols; step++) from = !gap(from - step) && from - step >= left ? from - step : !gap(from + step) && from + step <= right ? from + step : from;
  let to = from;
  while (from > left && !gap(from - 1)) from--;
  while (to < right && !gap(to + 1)) to++;
  // The cell of a table is not worth a view of its own.
  return to - from < cols * 0.22 ? { left: left / cols, right: (right + 1) / cols } : { left: from / cols, right: (to + 1) / cols };
}

/**
 * Runs `most` requests at a time. A page flung past before its turn is never sent, or the page where
 * the fling ends would come after all of them. One still wanted after `patience` goes without a turn:
 * the PC draws what was asked for last first, so it must hear of the page somebody is looking at.
 */
export function inTurn(most: number, patience: number) {
  const waiting = new Set<() => void>();
  let busy = 0;
  return async <T>(signal: AbortSignal, request: () => Promise<T>): Promise<T> => {
    if (busy >= most) await new Promise<void>(go => {
      const start = () => { clearTimeout(timer); waiting.delete(start); go(); };
      const timer = setTimeout(start, patience);
      waiting.add(start);
    });
    busy++;
    try {
      if (signal.aborted) throw new Error(t("Page is no longer needed."));
      return await request();
    } finally {
      busy--;
      if (busy < most) for (const start of waiting) { start(); break; }
    }
  };
}
