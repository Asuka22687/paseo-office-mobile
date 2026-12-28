// What the 3D viewer remembers, and the camera it looks through.
// The scripts of this page share their names, so each may use what those before it have while it loads.
"use strict";

const STRIDE = 12;
const TAP_MOVE = 8; // px a pointer may wander and still be a tap
const TAP_TIME = 450; // ms a tap may last
const DOUBLE_TIME = 320;
const DOUBLE_MOVE = 28;
const TWIST_SLOP = Math.PI / 60; // ignore small angle changes during a pinch
const PICK = 31; // side, in device pixels, of the square drawn for picking
const HIGHLIGHT = [1.0, 0.56, 0.1];

const $ = id => document.getElementById(id);
const app = $("app");
const stage = $("stage");
const canvas = $("view");
const post = message => window.parent.postMessage(message, "*");

/** An uncaught error would make the app replace the viewer, so handlers report and carry on. */
const guard = fn => (...args) => {
  try { return fn(...args); } catch (error) { console.error(error); }
};
const on = (target, type, fn, options) => target.addEventListener(type, guard(fn), options);
const click = (id, fn) => on($(id), "click", fn);

// ---------------------------------------------------------------------------------------------
// State

let meta = null;
let data = null; // Uint8Array of data.bin
let firstDraw = null;
let parts = []; // those of meta.parts, by id, with what the page keeps about each
let tree = null;
let scene = null; // { center, radius, bbox }
let ready = false;
let selected = -1;
let isolated = false;
let edgesOn = true;
let inspect = null, inspectionOptions = null;
let hitX = 0, hitY = 0;
let background = { top: [0.93, 0.95, 0.97], bottom: [0.78, 0.82, 0.87] };

// Unit quaternion [x,y,z,w] maps the chosen front view into screen space.
const view = { q: [0, 0, 0, 1], scale: 1, target: [0, 0, 0], pivot: null, up: "z", fitted: true };
const size = { width: 1, height: 1, dpr: 1 };
let animation = null;

// ---------------------------------------------------------------------------------------------
// Vectors and the camera

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (value, low, high) => value < low ? low : value > high ? high : value;

function unit(q) {
  const n = Math.hypot(...q);
  return q.map(v => v / n);
}

function compose([x, y, z, w], b) {
  return unit([
    w*b[0] + x*b[3] + y*b[2] - z*b[1],
    w*b[1] - x*b[2] + y*b[3] + z*b[0],
    w*b[2] + x*b[1] - y*b[0] + z*b[3],
    w*b[3] - x*b[0] - y*b[1] - z*b[2],
  ]);
}

const preset = (yaw, pitch) => compose([Math.sin(pitch/2), 0, 0, Math.cos(pitch/2)], [0, -Math.sin(yaw/2), 0, Math.cos(yaw/2)]);

// q and -q give the same view. Interpolate on the short side when snapping to a preset.
function blendRotation(a, b, t) {
  const sign = dot(a, b) + a[3]*b[3] < 0 ? -1 : 1;
  return unit(a.map((v, i) => (1-t)*v + t*sign*b[i]));
}

/** World directions of right, up and toward the viewer for a rotation of the front view. */
function axes([x, y, z, w]) {
  // The front view looks along Y with Z up, or along Z with Y up.
  const row = view.up === "y" ? (r, u, d) => [r, u, d] : (r, u, d) => [r, -d, u];
  return {
    r: row(1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)),
    u: row(2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)),
    d: row(2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)),
  };
}

// Project an axis-aligned box without allocating eight world-space corners per part.
const boxMid = (b, axis) => ((b[0]+b[3])*axis[0] + (b[1]+b[4])*axis[1] + (b[2]+b[5])*axis[2]) / 2;
const boxExtent = (b, axis) => ((b[3]-b[0])*Math.abs(axis[0]) + (b[4]-b[1])*Math.abs(axis[1]) + (b[5]-b[2])*Math.abs(axis[2])) / 2;
/** Where a part is now, which an exploded view changes. */
const boxOf = part => part.display || part.bbox;
const visibleParts = () => parts.filter(part => part.visible);

/** How far the parts reach along a direction, as [low, high]. */
function reach(list, axis) {
  let low = Infinity, high = -Infinity;
  for (const part of list) {
    const center = boxMid(boxOf(part), axis), extent = boxExtent(boxOf(part), axis);
    low = Math.min(low, center - extent);
    high = Math.max(high, center + extent);
  }
  return [low, high];
}

/** The scale and target that show the given parts whole from the given direction. */
function fitFor(list, q) {
  if (!list.length) list = parts;
  const a = axes(q);
  const [x, y, z] = [a.r, a.u, a.d].map(axis => reach(list, axis));
  // Room the overlays take from the stage, so a fitted model is not under them.
  const dock = $("dock").classList.contains("hide") ? 0 : $("dock").getBoundingClientRect().height;
  const top = 34, side = 14, bottom = Math.min(dock + 6, size.height * 0.5);
  const scale = 0.94 * Math.min(
    Math.max(40, size.width - side * 2) / Math.max(x[1] - x[0], 1e-6),
    Math.max(40, size.height - top - bottom) / Math.max(y[1] - y[0], 1e-6));
  // The middle of the free area sits above the middle of the stage by this much.
  const lift = (bottom - top) / 2 / scale;
  const mid = [(x[0] + x[1]) / 2, (y[0] + y[1]) / 2 - lift, (z[0] + z[1]) / 2];
  const target = [0, 1, 2].map(j => a.r[j] * mid[0] + a.u[j] * mid[1] + a.d[j] * mid[2]);
  return { scale, target, pivot: target.map((v, i) => v + lift * a.u[i]) };
}

function scaleLimits() {
  const base = Math.min(size.width, size.height) / (2 * scene.radius);
  return [base * 0.05, base * 1500];
}

function moveTo({ q, scale, target }, animate) {
  if (animate) {
    animation = {
      start: performance.now(),
      from: { q: view.q, scale: view.scale, target: view.target.slice() },
      to: { q, scale, target },
    };
  } else {
    animation = null;
    Object.assign(view, { q, scale, target });
  }
  requestRender();
}

/** Shows the given parts (default: everything visible) whole, keeping or changing direction. */
function fit(animate, list, yaw, pitch) {
  if (!scene) return;
  const q = yaw === undefined ? view.q : preset(yaw, pitch);
  const found = fitFor(list || visibleParts(), q);
  view.fitted = !list;
  view.pivot = found.pivot;
  moveTo({ ...found, q }, animate);
}

const VIEWS = {
  iso: [Math.PI / 4, Math.atan(Math.SQRT1_2)],
  front: [0, 0], back: [Math.PI, 0], right: [Math.PI / 2, 0], left: [-Math.PI / 2, 0],
  top: [0, Math.PI / 2], bottom: [0, -Math.PI / 2],
};

/** The world point under a stage point, level with the target. */
function pointAt(x, y) {
  const a = axes(view.q);
  const dx = (x - size.width/2) / view.scale, dy = (size.height/2 - y) / view.scale;
  return view.target.map((v, i) => v + dx*a.r[i] + dy*a.u[i]);
}

/** The target that puts a world point at a stage point, even with an asymmetric toolbar. */
function targetAt(point, x, y) {
  const a = axes(view.q);
  const dx = (x - size.width/2) / view.scale, dy = (size.height/2 - y) / view.scale;
  return point.map((v, i) => v - dx*a.r[i] - dy*a.u[i]);
}

/** The user moved the picture: it no longer turns around the old point or follows the stage's size. */
function moved() {
  view.pivot = null;
  view.fitted = false;
  requestRender();
}

function zoomAt(x, y, factor) {
  const point = pointAt(x, y);
  view.scale = clamp(view.scale * factor, ...scaleLimits());
  view.target = targetAt(point, x, y);
  moved();
}

// Map the finger to a sphere with a smooth hyperbolic continuation at the rim.
function ball(x, y, orbit) {
  const u = (x - orbit.x) / orbit.radius, v = (orbit.y - y) / orbit.radius;
  const r2 = u*u + v*v;
  return unit([u, v, r2 <= 0.5 ? Math.sqrt(1 - r2) : 0.5 / Math.sqrt(r2)]);
}

/** Where a world point is on the stage. */
function project(point) {
  const a = axes(view.q);
  const v = point.map((x, i) => x - view.target[i]);
  return [size.width/2 + dot(a.r, v)*view.scale, size.height/2 - dot(a.u, v)*view.scale];
}

function beginOrbit(x, y) {
  if (!view.pivot) {
    anchorTarget();
    view.pivot = view.target.slice();
  }
  const at = project(view.pivot);
  const orbit = { x: at[0], y: at[1], radius: Math.max(140, 0.68 * Math.min(size.width, size.height)), q: view.q, pivot: view.pivot };
  orbit.start = ball(x, y, orbit);
  return orbit;
}

// Arcball uses the start of this drag, not the previous event. Backtracking undoes it exactly.
function orbitTo(orbit, x, y) {
  const a = orbit.start, b = ball(x, y, orbit);
  view.q = compose([a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0], dot(a, b)], orbit.q);
  view.target = targetAt(orbit.pivot, orbit.x, orbit.y);
  requestRender();
}
