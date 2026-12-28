import {
  forwardRef, type ReactNode, startTransition, useEffect, useImperativeHandle, useLayoutEffect,
  useMemo, useRef, useState,
} from "react";
import { Animated, type LayoutChangeEvent, PanResponder, Platform, View } from "react-native";
import type { CellStyle, SheetInfo } from "../shared";
import { type ImageSource } from "./drawings";
import {
  BLOCK_COLS, BLOCK_ROWS, blocksAround, type CellMap, HEADER_BG, HEADER_BORDER, indexAt, type Layout,
  type MergeIndex, mergeAt, type Range,
} from "./model";
import { useSlots } from "./slots";
import { flingDistance } from "../../../kit/fling";
import { useUnder } from "../../../kit/design/fold";
import { TOUCH_SLOP, useViewportMotion } from "../../../kit/viewport";
import { isShiftDown, lastPointerType } from "../../../kit/web";
import {
  Hit, GridSelection, GridEditing, BlockSpan, DrawContext, Region, Headers,
} from "./layers";

const isWeb = Platform.OS === "web";

/** Holding this long without moving starts a range selection. */
const LONG_PRESS_MS = 420;

export interface SheetGridHandle {
  scrollToCell(r: number, c: number): void;
  /** The grid's element on the web, for keyboard focus. */
  node(): unknown;
  /** How many rows further the one is that is a screen away, up (-1) or down (1). */
  pageFrom(row: number, way: 1 | -1): number;
}

export interface PointerInfo {
  mouse: boolean;
  shift: boolean;
  double: boolean;
}

interface SheetGridProps {
  sheet: SheetInfo;
  layout: Layout;
  /** This sheet's looks, cells and unsaved inputs, all updated in place. */
  styles: Map<number, CellStyle>;
  cells: CellMap;
  pending: Map<number, string>;
  /** Tells how each cell looks with what was typed and done to it. */
  data: DrawContext["data"];
  /** Changes whenever a row's block of cells loads or is edited, so only that block redraws. */
  versionOf(row: number): number;
  /** Changes on any data or edit change, for layers that span blocks. */
  revision: number;
  merges: MergeIndex;
  /** What a filter has found. Where it is another one, the rows that are gone were not hidden by hand. */
  found?: unknown;
  /** Loads the pictures the sheet's drawings show. */
  images: ImageSource;
  selection: GridSelection;
  editing: GridEditing | null;
  /** Find results on this sheet, by cell key; true marks the current one. */
  marks: Map<number, boolean> | null;
  touchHandles: boolean;
  /** How much of its lower end lies behind the foot of a phone's screen. */
  behind?: number;
  /** Smallest and largest zoom, as factors. */
  zoomRange: [number, number];
  /** Mouse presses and drags; touch taps arrive as "end" alone, long-press selection as "start" and "move". "done" ends a drag. */
  onPointer(hit: Hit, phase: "start" | "move" | "end" | "done", info: PointerInfo): void;
  /** `first` begins a drag. */
  onHandle(which: "start" | "end", hit: Hit, first: boolean): void;
  /** Rows now on screen or about to be, so their data can load. End exclusive. */
  onRowsNeeded(first: number, end: number): void;
  /** A finished pinch or Ctrl+wheel: the new zoom factor. The grid keeps the pinched point in place. */
  onZoom(zoom: number): void;
  /** How far down the user is. */
  onDown?(y: number): void;
}

interface PendingZoom {
  /** The pinched point, relative to the grid. */
  fx: number;
  fy: number;
  /** That point in unzoomed sheet coordinates. */
  sheetX: number;
  sheetY: number;
}

/** Frozen rows or columns wider than this part of the screen would leave no room to scroll the rest. */
const FROZEN_SHARE = 0.6;

export const SheetGrid = forwardRef<SheetGridHandle, SheetGridProps>(function SheetGrid(given, ref) {
  const { layout, selection, editing, merges } = given;
  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null);
  const frozen = (count: number, edges: number[], room = Number.POSITIVE_INFINITY) => edges[count] > room * FROZEN_SHARE ? 0 : count;
  const frozenRows = frozen(given.sheet.frozenRows, layout.rowY, viewport?.height);
  const frozenCols = frozen(given.sheet.frozenCols, layout.colX, viewport?.width);
  const sheet = useMemo(() => ({ ...given.sheet, frozenRows, frozenCols }), [given.sheet, frozenRows, frozenCols]);
  const props = { ...given, sheet };
  const propsRef = useRef(props);
  propsRef.current = props;

  const [span, setSpan] = useState<BlockSpan>({ br0: 0, br1: 2, bc0: 0, bc1: 2 });
  const spanRef = useRef(span);

  const zoom = layout.zoom;
  const fr = sheet.frozenRows;
  const fc = sheet.frozenCols;
  const frozenW = layout.colX[fc];
  const frozenH = layout.rowY[fr];
  const headerZoom = Math.min(Math.max(zoom, 0.7), 1.6);
  const rowHeaderW = Math.round((String(sheet.rows).length * 7 + 14) * headerZoom);
  const colHeaderH = Math.round(20 * headerZoom);
  const mainLeft = rowHeaderW + frozenW;
  const mainTop = colHeaderH + frozenH;
  const mainW = Math.max(0, (viewport?.width ?? 0) - mainLeft);
  const mainH = Math.max(0, (viewport?.height ?? 0) - mainTop);
  const seenH = Math.max(0, mainH - (props.behind ?? 0));
  const contentW = layout.width - frozenW;
  const contentH = layout.height - frozenH;
  const maxX = Math.max(0, contentW - mainW);
  const maxY = Math.max(0, contentH + useUnder().room - mainH);

  const dimensions = { mainLeft, mainTop, mainW, mainH, seenH, rowHeaderW, colHeaderH, maxY };
  const geometry = useRef(dimensions);
  geometry.current = dimensions;

  // Everything below reads props and geometry through refs, so the gesture handlers created on the
  // first render stay correct.

  const computeSpan = (): BlockSpan => {
    const { layout: current, sheet: info } = propsRef.current;
    const g = geometry.current;
    const left = current.colX[info.frozenCols] + scroll.x;
    const top = current.rowY[info.frozenRows] + scroll.y;
    const c0 = indexAt(current.colX, left);
    const c1 = indexAt(current.colX, left + Math.max(g.mainW, 1));
    const r0 = indexAt(current.rowY, top);
    const r1 = indexAt(current.rowY, top + Math.max(g.mainH, 1));
    return { br0: Math.floor(r0 / BLOCK_ROWS), br1: Math.floor(r1 / BLOCK_ROWS), bc0: Math.floor(c0 / BLOCK_COLS), bc1: Math.floor(c1 / BLOCK_COLS) };
  };

  const updateSpan = (urgent = false) => {
    propsRef.current.onDown?.(scroll.y);
    const next = computeSpan();
    const previous = spanRef.current;
    if (previous.br0 === next.br0 && previous.br1 === next.br1 && previous.bc0 === next.bc0 && previous.bc1 === next.bc1) return;
    spanRef.current = next;
    // New blocks render at low priority, so a pan never waits for them.
    if (urgent) setSpan(next);
    else startTransition(() => setSpan(next));
  };

  const {
    rootRef, scrollerRef, negativeX, negativeY,
    controls: { scroll, origin, motion, fling, applyScroll, measure,
      resetPreview, previewTransform, touchHandlers, panResponder },
  } = useViewportMotion({
    viewport, maxX, maxY, zoom, zoomRange: props.zoomRange, onScroll: updateSpan, onZoom: requestZoom,
    onWebTap(x, y, duration) {
      if (duration > 600 || lastPointerType() === "mouse") return;
      point(x, y, "end");
    },
  });

  // Ask for the rows on screen plus a good stretch either way, so data is there before it shows.
  const onRowsNeeded = props.onRowsNeeded;
  useEffect(() => {
    const [first, last] = blocksAround(layout.rowY, BLOCK_ROWS, span.br0, span.br1, 3, 7);
    onRowsNeeded(first * BLOCK_ROWS, (last + 1) * BLOCK_ROWS);
    if (fr > 0) onRowsNeeded(0, fr);
  }, [span, fr, onRowsNeeded, layout]);

  // A new sheet starts at its top left, and a saved one stays where it is. A zoom from a pinch keeps the pinched point under the fingers, and one with the
  // buttons the cell in the corner, as does a filter that is taken off. One that hides rows shows what it found from the top.
  const shown = useRef({ layout, fr, fc, name: sheet.name, cells: given.cells, found: given.found, mainH });
  const pendingZoom = useRef<PendingZoom | null>(null);
  /** A cell asked for before the grid had a size. */
  const awaited = useRef<[r: number, c: number] | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: run on layout and viewport changes
  useLayoutEffect(() => {
    const focus = pendingZoom.current, old = shown.current;
    shown.current = { layout, fr, fc, name: sheet.name, cells: given.cells, found: given.found, mainH };
    const kept = (edges: number[], before: number[], position: number) => {
      // Saving can leave fewer of them.
      const i = Math.min(indexAt(before, position), edges.length - 2), size = before[i + 1] - before[i];
      return edges[i] + (size ? (position - before[i]) / size * (edges[i + 1] - edges[i]) : 0);
    };
    if (old.name !== sheet.name) {
      fling.stop();
      pendingZoom.current = null;
      applyScroll(0, 0);
    } else if (focus) {
      pendingZoom.current = null;
      const g = geometry.current;
      applyScroll(focus.sheetX * layout.zoom - layout.colX[fc] - (focus.fx - g.mainLeft), focus.sheetY * layout.zoom - layout.rowY[fr] - (focus.fy - g.mainTop));
      resetPreview();
    } else {
      const fewer = old.cells === given.cells && old.found !== given.found && layout.zoom === old.layout.zoom && layout.height < old.layout.height;
      applyScroll(kept(layout.colX, old.layout.colX, old.layout.colX[old.fc] + scroll.x) - layout.colX[fc],
        fewer ? 0 : kept(layout.rowY, old.layout.rowY, old.layout.rowY[old.fr] + scroll.y) - layout.rowY[fr]);
      // The keyboard or the bar came up over the cell that was picked, and with the bar the foot over the table.
      const { r2 } = selection.range, end = layout.rowY[r2 + 1] - layout.rowY[fr] - scroll.y;
      if (r2 >= fr && mainH < old.mainH && end > seenH && end <= old.mainH) applyScroll(scroll.x, downTo(r2));
    }
    if (viewport && awaited.current) {
      const [r, c] = awaited.current;
      awaited.current = null;
      scrollToCell(r, c);
    }
  }, [layout, viewport]);

  /** Converts the focal point to sheet coordinates, then asks the panel for the new zoom. */
  function requestZoom(next: number, fx: number, fy: number) {
    const { layout: current, sheet: info } = propsRef.current;
    const g = geometry.current;
    const sheetX = fx < g.mainLeft ? Math.max(0, fx - g.rowHeaderW) / current.zoom : (current.colX[info.frozenCols] + scroll.x + (fx - g.mainLeft)) / current.zoom;
    const sheetY = fy < g.mainTop ? Math.max(0, fy - g.colHeaderH) / current.zoom : (current.rowY[info.frozenRows] + scroll.y + (fy - g.mainTop)) / current.zoom;
    const request: PendingZoom = { fx, fy, sheetX, sheetY };
    pendingZoom.current = request;
    propsRef.current.onZoom(next);
    // If the panel kept the old zoom, nothing re-lays out; undo the preview anyway.
    setTimeout(() => {
      if (pendingZoom.current !== request) return;
      pendingZoom.current = null;
      resetPreview(true);
    }, 400);
  }

  /** How far down the table is with all of a row above the foot, or with its start below the headings where there is no room for that. */
  function downTo(r: number) {
    const { layout: { rowY }, sheet: { frozenRows } } = propsRef.current;
    return Math.min(rowY[r], rowY[r + 1] - geometry.current.seenH) - rowY[frozenRows];
  }

  function scrollToCell(r: number, c: number) {
    if (!viewport) {
      awaited.current = [r, c];
      return;
    }
    const { layout: current, sheet: info } = propsRef.current;
    const g = geometry.current;
    let { x, y } = scroll;
    if (c >= info.frozenCols) {
      const left = current.colX[c] - current.colX[info.frozenCols];
      const right = current.colX[c + 1] - current.colX[info.frozenCols];
      if (left < x) x = left;
      else if (right > x + g.mainW) x = Math.min(left, right - g.mainW);
    }
    if (r >= info.frozenRows) {
      const top = current.rowY[r] - current.rowY[info.frozenRows];
      const bottom = current.rowY[r + 1] - current.rowY[info.frozenRows];
      // One from more than a screen away comes with the rows before and after it.
      if (bottom <= y - g.seenH || top >= y + 2 * g.seenH) y = top - g.seenH / 3;
      else if (top < y) y = top;
      else if (bottom > y + g.seenH) y = downTo(r);
    }
    if (x !== scroll.x || y !== scroll.y) {
      fling.stop();
      applyScroll(x, y);
    }
  }

  useImperativeHandle(ref, () => ({
    scrollToCell,
    node: () => rootRef.current,
    pageFrom(row, way) {
      const { rowY } = propsRef.current.layout, height = rowY[row + 1] - rowY[row];
      return indexAt(rowY, rowY[row] + way * (geometry.current.mainH - height)) - row || way;
    },
  }));

  // ---- Hit testing

  const hitTest = (pageX: number, pageY: number): Hit => {
    const { layout: current, sheet: info } = propsRef.current;
    const g = geometry.current;
    const gx = pageX - origin.x;
    const gy = pageY - origin.y;
    // The space behind the last row and column that show counts as theirs, and not as the hidden ones that may follow.
    const colAt = (x: number) => indexAt(current.colX, Math.min(current.width - 1, x < g.mainLeft ? x - g.rowHeaderW : current.colX[info.frozenCols] + scroll.x + (x - g.mainLeft)));
    const rowAt = (y: number) => indexAt(current.rowY, Math.min(current.height - 1, y < g.mainTop ? y - g.colHeaderH : current.rowY[info.frozenRows] + scroll.y + (y - g.mainTop)));
    const inColHeader = gy < g.colHeaderH;
    const inRowHeader = gx < g.rowHeaderW;
    // Over the headings it is the first row or column that shows: a drag goes there to scroll, and not to pick all before.
    return { r: rowAt(Math.max(gy, g.colHeaderH)), c: colAt(Math.max(gx, g.rowHeaderW)), zone: inColHeader ? inRowHeader ? "corner" : "col" : inRowHeader ? "row" : "cell" };
  };

  // ---- Edge auto-scroll while selecting

  const autoScroll = useRef<{ timer: ReturnType<typeof setInterval> | null; pageX: number; pageY: number; onHit: ((hit: Hit) => void) | null }>({
    timer: null,
    pageX: 0,
    pageY: 0,
    onHit: null,
  });
  const stopAutoScroll = () => {
    const state = autoScroll.current;
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    state.onHit = null;
  };
  /** Reports the cell under the pointer, and scrolls while the pointer is near or past an edge. */
  const trackPointer = (pageX: number, pageY: number, onHit: (hit: Hit) => void) => {
    const state = autoScroll.current;
    state.pageX = pageX;
    state.pageY = pageY;
    state.onHit = onHit;
    onHit(hitTest(pageX, pageY));
    const margin = isWeb ? 0 : 28;
    /** How far to go for a pointer at `at`, when what scrolls has `size` from `start` on. */
    const step = (at: number, start: number, size: number) => {
      const distance = Math.min(0, at - start - margin) || Math.max(0, at - start - size + margin);
      return distance && Math.sign(distance) * Math.min(60, Math.abs(distance) / 2 + 8);
    };
    state.timer ??= setInterval(() => {
      const g = geometry.current, dx = step(state.pageX - origin.x, g.mainLeft, g.mainW), dy = step(state.pageY - origin.y, g.mainTop, g.mainH);
      if (!dx && !dy) return;
      applyScroll(scroll.x + dx, scroll.y + dy, "pan");
      state.onHit?.(hitTest(state.pageX, state.pageY));
    }, 40);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: cleanup on unmount only
  useEffect(() => stopAutoScroll, []);

  // ---- Gestures

  const lastTap = useRef({ time: 0, r: -1, c: -1 });
  const isDouble = (hit: Hit) => {
    const now = Date.now();
    const last = lastTap.current;
    const double = now - last.time < 350 && last.r === hit.r && last.c === hit.c;
    lastTap.current = double ? { time: 0, r: -1, c: -1 } : { time: now, r: hit.r, c: hit.c };
    return double;
  };

  const point = (x: number, y: number, phase: "start" | "move" | "end" | "done", info?: Partial<PointerInfo>, hit = hitTest(x, y)) =>
    propsRef.current.onPointer(hit, phase, { mouse: false, shift: false, double: phase === "end" && isDouble(hit), ...info });

  const longPress = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearLongPress = () => {
    if (longPress.current) clearTimeout(longPress.current);
    longPress.current = null;
  };

  // Native: the grid owns every touch and works out what it is. A tap selects, a double tap edits,
  // a drag pans freely in any direction and flings, a long press then drag selects a range, and two
  // fingers zoom. Web: the mouse selects by dragging and the browser scrolls; touches are observed.
  const [pan] = useState(() => panResponder({
    allowWebStart: () => lastPointerType() === "mouse",
    onWebGrant(state) {
      // A press on the web scrolling area's scroll bars is not a cell press.
      const x = state.x0 - origin.x, y = state.y0 - origin.y, geo = geometry.current;
      if (x > geo.mainLeft + geo.mainW - 14 || y > geo.mainTop + geo.mainH - 14) return false;
      const hit = hitTest(state.x0, state.y0);
      propsRef.current.onPointer(hit, "start", { mouse: true, shift: isShiftDown(), double: isDouble(hit) });
      return true;
    },
    onWebMove: (state) => trackPointer(state.moveX, state.moveY, (hit) => point(0, 0, "move", { mouse: true }, hit)),
    onWebRelease: (state) => point(state.moveX || state.x0, state.moveY || state.y0, "done", { mouse: true }),
    onPressStart(state, claim) {
      longPress.current = setTimeout(() => {
        longPress.current = null;
        if (claim()) point(state.x0, state.y0, "start");
      }, LONG_PRESS_MS);
    },
    onCustomMove: (state) => trackPointer(state.moveX, state.moveY, (hit) => point(0, 0, "move", {}, hit)),
    onTap: (state) => point(state.x0, state.y0, "end"),
    onPanEnd(state) {
      // Where the fling will stop is known now; fetch every row up to there straight away.
      const { layout: current, sheet: info } = propsRef.current, g = geometry.current;
      const landing = Math.max(0, Math.min(g.maxY, scroll.y + flingDistance(-state.vy)));
      const top = current.rowY[info.frozenRows];
      const from = indexAt(current.rowY, top + Math.min(scroll.y, landing));
      const to = indexAt(current.rowY, top + Math.max(scroll.y, landing) + g.mainH);
      propsRef.current.onRowsNeeded(Math.max(0, from - BLOCK_ROWS), to + BLOCK_ROWS * 2);
    },
    onCancel() { clearLongPress(); stopAutoScroll(); },
    onDone(state, custom) {
      updateSpan(true);
      if (custom && state) point(state.moveX, state.moveY, "done");
    },
  }));

  const makeHandle = (which: "start" | "end") => {
    let first = true;
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onStartShouldSetPanResponderCapture: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        measure();
        fling.stop();
        first = true;
      },
      onPanResponderMove: (_event, state) => trackPointer(state.moveX, state.moveY, (hit) => { propsRef.current.onHandle(which, hit, first); first = false; }),
      onPanResponderRelease: (_event, state) => {
        stopAutoScroll();
        // The two handles cover a small cell. Pressed and not moved, they were a tap on what lies below, which on the web the grid sees itself.
        const tap = Math.hypot(state.dx, state.dy) <= TOUCH_SLOP;
        if (!tap || !isWeb) point(state.moveX || state.x0, state.moveY || state.y0, tap ? "end" : "done");
      },
      onPanResponderTerminate: () => stopAutoScroll(),
    });
  };
  const [handleResponders] = useState(() => ({ start: makeHandle("start"), end: makeHandle("end") }));

  const { want, slots } = useSlots(layout, sheet, props.cells, span, pan.panning() || fling.running(), motion);

  // ---- Rendering

  const ctx = useMemo<DrawContext>(
    () => ({ sheet, layout, styles: props.styles, cells: props.cells, pending: props.pending, data: props.data, merges, images: props.images }),
    [sheet, layout, props.styles, props.cells, props.pending, props.data, merges, props.images],
  );

  const activeMerge = mergeAt(merges, selection.active.r, selection.active.c);
  const activeArea: Range = activeMerge
    ? { r1: activeMerge[0], c1: activeMerge[1], r2: activeMerge[2], c2: activeMerge[3] }
    : { r1: selection.active.r, c1: selection.active.c, r2: selection.active.r, c2: selection.active.c };
  const editStyle = props.data.look(activeArea.r1, activeArea.c1).style;
  const regionShared = {
    ctx,
    selection,
    editing,
    activeArea,
    editStyle,
    handles: props.touchHandles ? handleResponders : null,
    versionOf: props.versionOf,
    revision: props.revision,
    marks: props.marks,
  };

  const everything: BlockSpan = { br0: 0, br1: Number.MAX_SAFE_INTEGER, bc0: 0, bc1: Number.MAX_SAFE_INTEGER };
  const headerColFrom = Math.max(fc, want.bc0 * BLOCK_COLS);
  const headerColTo = Math.min(sheet.cols, (want.bc1 + 1) * BLOCK_COLS);
  const headerRowFrom = Math.max(fr, want.br0 * BLOCK_ROWS);
  const headerRowTo = Math.min(sheet.rows, (want.br1 + 1) * BLOCK_ROWS);
  const { range } = selection;
  const columnHeaders = (from: number, to: number) => (
    <Headers columns layout={layout} from={from} to={to} size={colHeaderH}
      selFrom={range.c1} selTo={range.c2} full={range.r1 === 0 && range.r2 >= sheet.rows - 1} />
  );
  const rowHeaders = (from: number, to: number) => (
    <Headers layout={layout} from={from} to={to} size={rowHeaderW}
      selFrom={range.r1} selTo={range.r2} full={range.c1 === 0 && range.c2 >= sheet.cols - 1} />
  );

  const clip = (key: string, left: number, top: number, width: number, height: number, children: ReactNode) => (
    <View key={key} pointerEvents="box-none" style={{ position: "absolute", left, top, width, height, overflow: "hidden" }}>
      {children}
    </View>
  );

  const mainRegion = <Region {...regionShared} rows={[fr, sheet.rows]} cols={[fc, sheet.cols]} span={want} slots={slots} />;

  return (
    <View
      ref={rootRef}
      style={{ flex: 1, backgroundColor: "#FFFFFF", overflow: "hidden" }}
      onLayout={(event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setViewport((previous) => (previous && previous.width === width && previous.height === height ? previous : { width, height }));
        measure();
      }}
      {...pan.panHandlers}
      {...touchHandlers}
    >
      {viewport ? (
        <Animated.View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: viewport.width,
            height: viewport.height,
            transform: previewTransform,
          }}
        >
          {isWeb ? (
            <View ref={scrollerRef} style={{ position: "absolute", left: mainLeft, top: mainTop, width: mainW, height: mainH }}>
              <View style={{ width: contentW, height: contentH }}>{mainRegion}</View>
            </View>
          ) : (
            clip(
              "main",
              mainLeft,
              mainTop,
              mainW,
              mainH,
              <Animated.View pointerEvents="box-none" style={{ width: contentW, height: contentH, transform: [{ translateX: negativeX }, { translateY: negativeY }] }}>
                {mainRegion}
              </Animated.View>,
            )
          )}
          {fr > 0
            ? clip(
                "frozen-top",
                mainLeft,
                colHeaderH,
                mainW,
                frozenH,
                <Animated.View pointerEvents="box-none" style={{ width: contentW, height: frozenH, transform: [{ translateX: negativeX }] }}>
                  <Region {...regionShared} rows={[0, fr]} cols={[fc, sheet.cols]} span={{ ...everything, bc0: want.bc0, bc1: want.bc1 }} slots={null} />
                </Animated.View>,
              )
            : null}
          {fc > 0
            ? clip(
                "frozen-left",
                rowHeaderW,
                mainTop,
                frozenW,
                mainH,
                <Animated.View pointerEvents="box-none" style={{ width: frozenW, height: contentH, transform: [{ translateY: negativeY }] }}>
                  <Region {...regionShared} rows={[fr, sheet.rows]} cols={[0, fc]} span={{ ...everything, br0: want.br0, br1: want.br1 }} slots={null} />
                </Animated.View>,
              )
            : null}
          {fr > 0 && fc > 0 ? clip("frozen-corner", rowHeaderW, colHeaderH, frozenW, frozenH, <Region {...regionShared} rows={[0, fr]} cols={[0, fc]} span={everything} slots={null} />) : null}
          {clip("col-headers", mainLeft, 0, mainW, colHeaderH,
            <Animated.View pointerEvents="none" style={{ width: contentW, height: colHeaderH, transform: [{ translateX: negativeX }] }}>
              <View style={{ position: "absolute", left: layout.colX[headerColFrom] - frozenW, top: 0, height: colHeaderH }}>
                {columnHeaders(headerColFrom, headerColTo)}
              </View>
            </Animated.View>,
          )}
          {fc > 0 && clip("col-headers-frozen", rowHeaderW, 0, frozenW, colHeaderH, columnHeaders(0, fc))}
          {clip("row-headers", 0, mainTop, rowHeaderW, mainH,
            <Animated.View pointerEvents="none" style={{ width: rowHeaderW, height: contentH, transform: [{ translateY: negativeY }] }}>
              <View style={{ position: "absolute", left: 0, top: layout.rowY[headerRowFrom] - frozenH, width: rowHeaderW }}>
                {rowHeaders(headerRowFrom, headerRowTo)}
              </View>
            </Animated.View>,
          )}
          {fr > 0 && clip("row-headers-frozen", 0, colHeaderH, rowHeaderW, frozenH, rowHeaders(0, fr))}
          <View
            pointerEvents="none"
            style={{ position: "absolute", left: 0, top: 0, width: rowHeaderW, height: colHeaderH, backgroundColor: HEADER_BG, borderRightWidth: 1, borderBottomWidth: 1, borderColor: HEADER_BORDER }}
          />
          {fc > 0 ? <View pointerEvents="none" style={{ position: "absolute", left: mainLeft - 1, top: 0, width: 1, height: viewport.height, backgroundColor: "#9E9E9E" }} /> : null}
          {fr > 0 ? <View pointerEvents="none" style={{ position: "absolute", left: 0, top: mainTop - 1, width: viewport.width, height: 1, backgroundColor: "#9E9E9E" }} /> : null}
        </Animated.View>
      ) : null}
    </View>
  );
});
