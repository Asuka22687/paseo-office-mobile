import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Animated, type GestureResponderEvent, PanResponder, type PanResponderGestureState, type View } from "react-native";
import { createFling } from "./fling";
import { isDesk, isWeb } from "./os";
import { type DomScroller, enableDomScroll, onZoomWheel, type Wheel, wheelZoom } from "./web";

interface Options {
  viewport: { width: number; height: number } | null;
  maxX: number;
  maxY: number;
  zoom: number;
  zoomRange: readonly [number, number];
  onScroll(urgent?: boolean): void;
  onZoom(value: number, x: number, y: number): void;
  onWebTap(x: number, y: number, duration: number): void;
}

export const TOUCH_SLOP = 8;
/** How far one line of a mouse wheel goes. */
const WHEEL_LINE = 40;
type Touches = ArrayLike<{ pageX: number; pageY: number }>;

export interface PanHooks {
  allowWebStart?(): boolean;
  onWebGrant?(state: PanResponderGestureState): boolean;
  onWebMove?(state: PanResponderGestureState): void;
  onWebRelease?(state: PanResponderGestureState): void;
  onPressStart?(state: PanResponderGestureState, claim: () => boolean): void;
  onCustomMove?(state: PanResponderGestureState): void;
  onTap?(state: PanResponderGestureState): void;
  onPanEnd?(state: PanResponderGestureState): void;
  onCancel?(): void;
  onDone?(state: PanResponderGestureState | null, custom: boolean): void;
}
const distance = (t: Touches) => Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY);
const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));

// Handlers and animation nodes live for the entire mount. Read the latest layout via options.
function createMotion(options: RefObject<Options>, root: RefObject<View | null>) {
  const scroll = { x: 0, y: 0 };
  const motion = { dx: 0, dy: 0 };
  const origin = { x: 0, y: 0 };
  const x = new Animated.Value(0);
  const y = new Animated.Value(0);
  let scroller: DomScroller | null = null;
  const fling = createFling(x, y,
    () => ({ ...scroll, maxX: options.current.maxX, maxY: options.current.maxY }),
    () => options.current.onScroll(true),
  );
  function measure() {
    root.current?.measureInWindow((left, top) => {
      origin.x = left;
      origin.y = top;
    });
  }
  function applyScroll(left: number, top: number, source: "layout" | "pan" | "dom" = "layout") {
    const nx = clamp(left, options.current.maxX);
    const ny = clamp(top, options.current.maxY);
    if (nx !== scroll.x || ny !== scroll.y) {
      motion.dx = Math.sign(nx - scroll.x);
      motion.dy = Math.sign(ny - scroll.y);
      // Set both coordinates before notifying the native listeners.
      scroll.x = nx;
      scroll.y = ny;
      if (motion.dx) x.setValue(nx);
      if (motion.dy) y.setValue(ny);
    } else if (source !== "layout") return;
    if (source !== "dom") scroller?.scrollTo(nx, ny);
    options.current.onScroll(source === "layout");
  }

  function listenNative() {
    function follow(axis: "x" | "y", value: number) {
      const next = clamp(value, axis === "x" ? options.current.maxX : options.current.maxY);
      if (next !== value && fling.running()) {
        const animated = axis === "x" ? x : y;
        animated.stopAnimation();
        animated.setValue(next);
      }
      if (next === scroll[axis]) return;
      motion[axis === "x" ? "dx" : "dy"] = Math.sign(next - scroll[axis]);
      scroll[axis] = next;
      options.current.onScroll();
    }
    const idX = x.addListener(({ value }) => follow("x", value));
    const idY = y.addListener(({ value }) => follow("y", value));
    return () => {
      x.removeListener(idX);
      y.removeListener(idY);
      fling.stop();
      clearTimeout(wheelTimer);
    };
  }

  // Move the origin to the fingers, scale existing content, then commit just one layout.
  const px = new Animated.Value(0);
  const py = new Animated.Value(0);
  const scale = new Animated.Value(1);
  const previewTransform = [
    { translateX: px }, { translateY: py }, { scale },
    { translateX: Animated.multiply(px, -1) }, { translateY: Animated.multiply(py, -1) },
  ];
  let preview: { fx: number; fy: number; ratio: number; distance: number } | null = null;
  let wheelTimer: ReturnType<typeof setTimeout> | undefined;

  function resetPreview(animate = false) {
    if (animate) Animated.timing(scale, { toValue: 1, duration: 120, useNativeDriver: false }).start();
    else {
      scale.setValue(1);
      px.setValue(0);
      py.setValue(0);
    }
  }
  function begin(pageX: number, pageY: number, distance: number) {
    const box = options.current.viewport;
    if (!box) return;
    const fx = pageX - origin.x;
    const fy = pageY - origin.y;
    preview = { fx, fy, ratio: 1, distance };
    px.setValue(fx - box.width / 2);
    py.setValue(fy - box.height / 2);
    scale.setValue(1);
  }
  function resize(ratio: number) {
    if (!preview) return;
    const { zoom, zoomRange: [min, max] } = options.current;
    preview.ratio = Math.max(min / zoom, Math.min(max / zoom, ratio));
    scale.setValue(preview.ratio);
  }
  function commitPreview() {
    if (!preview) return;
    const { fx, fy, ratio } = preview;
    preview = null;
    const { zoom, onZoom } = options.current;
    const next = Math.round(zoom * ratio * 20) / 20;
    if (Math.abs(next - zoom) < 0.01) resetPreview(true);
    else onZoom(next, fx, fy);
  }
  /** Grows to `zoom` in one go, around a point that need not be on the screen. */
  function zoomTo(next: number, fx: number, fy: number) {
    fling.stop();
    begin(fx + origin.x, fy + origin.y, 0);
    const own = preview;
    Animated.timing(scale, { toValue: next / options.current.zoom, duration: 180, useNativeDriver: false }).start(() => {
      // Two fingers may have taken over.
      if (!own || preview !== own) return;
      preview = null;
      options.current.onZoom(next, fx, fy);
    });
  }
  function beginPinch(t: Touches) {
    clearTimeout(wheelTimer);
    fling.stop();
    begin((t[0].pageX + t[1].pageX) / 2, (t[0].pageY + t[1].pageY) / 2, Math.max(1, distance(t)));
  }
  /** `anew` when a finger came or went: the others may stand elsewhere, and go on from the size that was reached. */
  function movePinch(t: Touches, anew = false) {
    const span = distance(t);
    if (!preview?.distance || !span) return;
    if (anew) preview.distance = span / preview.ratio;
    resize(span / preview.distance);
  }

  function zoomWheel(factor: number, pageX: number, pageY: number) {
    if (!preview) {
      measure();
      begin(pageX, pageY, 0);
    }
    if (!preview || preview.distance) return;
    resize(preview.ratio * factor);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(commitPreview, 180);
  }
  function listenWeb(node: View | null) {
    scroller = enableDomScroll(node, (x, y) => applyScroll(x, y, "dom"));
    scroller?.scrollTo(scroll.x, scroll.y);
    const stopWheel = onZoomWheel(root.current, zoomWheel);
    return () => {
      clearTimeout(wheelTimer);
      stopWheel();
      scroller?.cleanup();
      scroller = null;
      preview = null;
    };
  }

  let tap: { x: number; y: number; time: number } | null = null;
  function endTouch() {
    if (preview?.distance) commitPreview();
    tap = null;
  }
  // A browser's touch event has no place of its own, only its touches have.
  const touchHandlers = isWeb ? {
    onTouchStart({ nativeEvent: e }: GestureResponderEvent) {
      measure();
      if (e.touches.length >= 2) {
        tap = null;
        beginPinch(e.touches);
      } else tap = { x: e.touches[0].pageX, y: e.touches[0].pageY, time: Date.now() };
    },
    onTouchMove({ nativeEvent: e }: GestureResponderEvent) {
      if (e.touches.length >= 2) {
        tap = null;
        if (preview?.distance) movePinch(e.touches);
        else beginPinch(e.touches);
      } else if (tap && Math.hypot(e.touches[0].pageX - tap.x, e.touches[0].pageY - tap.y) > 10) tap = null;
    },
    onTouchEnd({ nativeEvent: e }: GestureResponderEvent) {
      if (e.touches.length >= 2) return;
      if (tap && !e.touches.length) options.current.onWebTap(tap.x, tap.y, Date.now() - tap.time);
      endTouch();
    },
    onTouchCancel: endTouch,
  } : isDesk ? {
    // Without a browser nothing scrolls by itself.
    onWheel(event: { nativeEvent: Wheel; preventDefault(): void }) {
      const { deltaX, deltaY, deltaMode, ctrlKey, pageX, pageY } = event.nativeEvent, step = deltaMode ? WHEEL_LINE : 1;
      event.preventDefault();
      if (ctrlKey) return zoomWheel(wheelZoom(deltaY * step), pageX, pageY);
      fling.stop();
      applyScroll(scroll.x + deltaX * step, scroll.y + deltaY * step, "pan");
    },
  } : {};
  /** Native pan/pinch/fling/tap responder shared by full-surface viewers, with optional hooks for mouse & range selection. */
  function panResponder(hooks: PanHooks) {
    // The app without a browser has a mouse as well, which picks where there is something to pick, and moves the page elsewhere.
    const mouse = isWeb || isDesk && !!hooks.allowWebStart;
    let mode: "idle" | "web" | "pending" | "pan" | "custom" | "pinch" = "idle", sx = 0, sy = 0, caught = false;
    const claim = () => mode === "pending" && (mode = "custom", true);
    const regrip = ({ nativeEvent: { touches } }: GestureResponderEvent) => { if (mode === "pinch" && touches.length >= 2) movePinch(touches, true); };
    return Object.assign(PanResponder.create({
      onStartShouldSetPanResponder: () => !mouse || !!hooks.allowWebStart?.(),
      onMoveShouldSetPanResponder: () => !mouse,
      onPanResponderTerminationRequest: () => false,
      onPanResponderStart: regrip,
      onPanResponderEnd: regrip,
      onPanResponderGrant: (event, state) => {
        measure();
        hooks.onCancel?.();
        if (mouse) { mode = hooks.onWebGrant?.(state) ? "web" : "idle"; return; }
        caught = fling.stop();
        if (event.nativeEvent.touches.length >= 2) { mode = "pinch"; beginPinch(event.nativeEvent.touches); return; }
        mode = "pending";
        hooks.onPressStart?.(state, claim);
      },
      onPanResponderMove: (event, state) => {
        if (mode === "web") return void hooks.onWebMove?.(state);
        if (mouse) return;
        const touches = event.nativeEvent.touches;
        if (touches.length >= 2) {
          if (mode !== "pinch") { hooks.onCancel?.(); mode = "pinch"; beginPinch(touches); }
          else movePinch(touches);
          return;
        }
        if (mode === "pinch") return;
        if (mode === "pending" && Math.hypot(state.dx, state.dy) > TOUCH_SLOP) {
          hooks.onCancel?.();
          mode = "pan";
          sx = scroll.x + state.dx;
          sy = scroll.y + state.dy;
        }
        if (mode === "pan") applyScroll(sx - state.dx, sy - state.dy, "pan");
        else if (mode === "custom") hooks.onCustomMove?.(state);
      },
      onPanResponderRelease: (_event, state) => {
        hooks.onCancel?.();
        const was = mode;
        mode = "idle";
        if (was === "web") hooks.onWebRelease?.(state);
        else if (was === "pinch") commitPreview();
        else if (was === "pan") { hooks.onPanEnd?.(state); fling.start(-state.vx, -state.vy); }
        else if (was === "pending") { if (!caught) hooks.onTap?.(state); }
        else hooks.onDone?.(state, was === "custom");
      },
      onPanResponderTerminate: () => {
        hooks.onCancel?.();
        if (mode === "pinch") commitPreview();
        mode = "idle";
        hooks.onDone?.(null, false);
      },
    }), { panning: () => mode === "pan" });
  }

  return { x, y, scroll, motion, origin, fling, applyScroll, measure, listenNative, listenWeb,
    beginPinch, movePinch, commitPreview, zoomTo, resetPreview, previewTransform, touchHandlers, panResponder };
}

function useTranslation(value: Animated.Value, max: number) {
  return useMemo(() => value.interpolate({
    inputRange: [0, Math.max(1, max)], outputRange: [0, -max], extrapolate: "clamp",
  }), [value, max]);
}

export function useViewportMotion(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const rootRef = useRef<View>(null);
  const scrollerRef = useRef<View>(null);
  const [state] = useState(() => createMotion(latest, rootRef));
  const ready = !!options.viewport;
  useEffect(() => {
    if (!ready) return undefined;
    return isWeb ? state.listenWeb(scrollerRef.current) : state.listenNative();
  }, [state, ready]);
  const negativeX = useTranslation(state.x, options.maxX);
  const negativeY = useTranslation(state.y, options.maxY);
  return { controls: state, rootRef, scrollerRef, negativeX, negativeY };
}
