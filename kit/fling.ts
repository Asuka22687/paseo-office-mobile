import { Animated, Platform } from "react-native";

/**
 * Momentum after a flick. On phones the deceleration runs on the native UI thread, so the content
 * keeps gliding smoothly even while JavaScript is busy drawing the cells that come into view.
 */
interface Fling {
  /** Velocities in pixels per millisecond, in scroll direction. */
  start(vx: number, vy: number): void;
  /** Stops a running fling; true when one was running. */
  stop(): boolean;
  running(): boolean;
}

/** Speed kept per millisecond, close to each platform's own scroll views. */
const DECELERATION = Platform.OS === "ios" ? 0.998 : 0.9975;
const MAX_VELOCITY = 10;

function clampVelocity(velocity: number): number {
  return Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, velocity));
}

/** How far a fling at this velocity travels before it stops: velocity / (1 - deceleration). */
export function flingDistance(velocity: number): number {
  return clampVelocity(velocity) / (1 - DECELERATION);
}

export function createFling(
  x: Animated.Value,
  y: Animated.Value,
  position: () => { x: number; y: number; maxX: number; maxY: number },
  onEnd: () => void,
): Fling {
  let generation = 0;
  let active = 0;
  const useNativeDriver = Platform.OS !== "web";
  const stop = () => {
    if (active === 0) return false;
    active = 0;
    generation++;
    x.stopAnimation();
    y.stopAnimation();
    return true;
  };
  const start = (vx: number, vy: number) => {
    stop();
    const now = position();
    const axes: [Animated.Value, number][] = [];
    if (Math.abs(vx) > 0.05 && (vx < 0 ? now.x > 0 : now.x < now.maxX)) axes.push([x, clampVelocity(vx)]);
    if (Math.abs(vy) > 0.05 && (vy < 0 ? now.y > 0 : now.y < now.maxY)) axes.push([y, clampVelocity(vy)]);
    if (axes.length === 0) {
      onEnd();
      return;
    }
    const current = ++generation;
    active = axes.length;
    for (const [value, velocity] of axes) {
      Animated.decay(value, { velocity, deceleration: DECELERATION, useNativeDriver }).start(() => {
        if (current !== generation) return;
        active--;
        if (active === 0) onEnd();
      });
    }
  };
  return { start, stop, running: () => active > 0 };
}
