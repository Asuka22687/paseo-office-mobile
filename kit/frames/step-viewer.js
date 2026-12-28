// The page talks to the app through messages only; see kit/viewer/frame.tsx for the protocol
// and features/cad/workers/step-convert.cjs for the layout of the data.
"use strict";

// ---------------------------------------------------------------------------------------------
// Gestures

const pointers = new Map(); // pointer id -> { x, y }
let drag = null; // the one-pointer gesture: { id, startX, startY, x, y, time, mode, moved }
let pinch = null; // initial finger pair, camera and world point under their midpoint
let lastTap = null;

function stagePoint(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function twoPointers() {
  const [p, q] = pointers.values();
  const dx = q.x - p.x, dy = q.y - p.y;
  return { x: (p.x + q.x)/2, y: (p.y + q.y)/2, distance: Math.hypot(dx, dy), angle: Math.atan2(-dy, dx) };
}

function beginPinch() {
  const pair = twoPointers();
  return { ...pair, point: pointAt(pair.x, pair.y), q: view.q, scale: view.scale };
}

// Apply pan, zoom and roll together about the moving midpoint, independent of event frequency.
function updatePinch(now) {
  // A crossing finger pair has no reliable angle. Rebase once separated.
  if (now.distance < 12 || pinch.distance < 12) { pinch = beginPinch(); return; }
  const diff = now.angle - pinch.angle;
  const angle = Math.atan2(Math.sin(diff), Math.cos(diff));
  const magnitude = Math.abs(angle), quarter = Math.PI / 2;
  const roll = magnitude >= quarter ? magnitude : Math.max(0, magnitude - TWIST_SLOP) * quarter / (quarter - TWIST_SLOP);
  const half = Math.sign(angle) * roll / 2;
  view.q = compose([0, 0, Math.sin(half), Math.cos(half)], pinch.q);
  view.scale = clamp(pinch.scale * now.distance / pinch.distance, ...scaleLimits());
  view.target = targetAt(pinch.point, now.x, now.y);
  moved();
}

on(canvas, "pointerdown", event => {
  if (!ready) return;
  const { x, y } = stagePoint(event);
  pointers.set(event.pointerId, { x, y });
  try { canvas.setPointerCapture(event.pointerId); } catch { /* a pointer that is already gone */ }
  if (animation) view.pivot = null;
  animation = null;
  closeMenu();
  if (document.activeElement) document.activeElement.blur();
  if (pointers.size === 1) {
    const mouse = event.pointerType === "mouse";
    const panning = mouse && (event.button === 1 || event.button === 2 || event.shiftKey);
    drag = { id: event.pointerId, startX: x, startY: y, x, y, time: performance.now(), mode: panning ? "pan" : "orbit", moved: false, touch: !mouse, button: event.button };
    pinch = null;
  } else if (pointers.size === 2) {
    drag = null;
    lastTap = null;
    pinch = beginPinch();
  }
  event.preventDefault();
});

on(canvas, "pointermove", event => {
  if (!pointers.has(event.pointerId)) return;
  const point = stagePoint(event);
  pointers.set(event.pointerId, point);
  if (pointers.size === 1 && drag) {
    const dx = point.x - drag.startX, dy = point.y - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < TAP_MOVE) return;
      drag.moved = true;
      lastTap = null;
    }
    if (drag.mode === "pan") {
      view.target = targetAt(pointAt(drag.x, drag.y), point.x, point.y);
      moved();
      drag.x = point.x; drag.y = point.y;
    } else {
      drag.orbit ??= beginOrbit(drag.startX, drag.startY);
      // Ease out of the tap tolerance without a jump or a permanent finger offset.
      const gain = clamp((Math.hypot(dx, dy) - TAP_MOVE) / (3*TAP_MOVE), 0, 1);
      orbitTo(drag.orbit, drag.startX + dx*gain, drag.startY + dy*gain);
    }
  } else if (pointers.size === 2 && pinch) updatePinch(twoPointers());
});

function release(event) {
  if (!pointers.delete(event.pointerId)) return;
  if (drag && drag.id === event.pointerId) {
    const { x, y } = stagePoint(event);
    const quick = performance.now() - drag.time < TAP_TIME;
    if (event.type === "pointerup" && !drag.moved && quick && drag.button === 0) tap(x, y, drag.touch);
    drag = null;
  }
  pinch = pointers.size === 2 ? beginPinch() : null;
  if (pointers.size === 1) {
    // Require a fresh drag after a pinch so lifting the second finger cannot rotate or tap.
    const [[id, rest]] = pointers;
    drag = { id, startX: rest.x, startY: rest.y, mode: "orbit", moved: false };
  }
}
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) on(canvas, type, release);
// Without these an iPhone would zoom or scroll the page under a gesture.
for (const type of ["contextmenu", "touchstart", "touchmove"]) on(canvas, type, event => event.preventDefault(), { passive: false });
on(document, "gesturestart", event => event.preventDefault());

on(canvas, "wheel", event => {
  if (!ready) return;
  event.preventDefault();
  animation = null;
  const point = stagePoint(event);
  const delta = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? size.height : 1);
  // A pinch on a trackpad arrives as a wheel with the control key, in much smaller steps.
  zoomAt(point.x, point.y, Math.exp(-clamp(delta, -400, 400) * (event.ctrlKey ? 0.01 : 0.0016)));
}, { passive: false });

const inspectionControls = () => createStepInspection({
  $, parts, scene, size, closeMenu, requestRender, project,
  lightweight: inspectionOptions.lightweight,
  edges: () => edgesOn,
  selection: () => parts[selected],
  clearSelection: () => select(-1),
  changed() { view.pivot = null; useSection(); },
  refit: () => fit(false),
  bom: inspectionOptions.bom ? name => post({ type: "bom", text: name }) : null,
  hit: (part, x, y, cut) => stepHit(data, meta, part, pointAt(x, y), axes(view.q).d, cut),
  align(hit) {
    const a = axes(view.q), n = hit.normal;
    // Minimal rotation to the viewer-facing normal keeps the current roll.
    const turn = unit([dot(a.u, n), -dot(a.r, n), 0, 1 + dot(a.d, n)]);
    view.fitted = false;
    view.pivot = hit.point;
    moveTo({ q: compose(turn, view.q), scale: view.scale, target: hit.point }, true);
  },
});

function tap(x, y, touch) {
  const id = pickAt(x, y, touch ? 7 : 1.5);
  if (inspect && inspect.tap(id, hitX, hitY)) { lastTap = null; return; }
  const time = performance.now();
  const again = lastTap && time - lastTap.time < DOUBLE_TIME && Math.abs(x - lastTap.x) + Math.abs(y - lastTap.y) < DOUBLE_MOVE;
  lastTap = again ? null : { time, x, y };
  if (!again || id >= 0) select(id, true);
  // A double tap fits the view: to the part under it, or to everything from empty space.
  if (again) fit(true, id >= 0 ? [parts[id]] : null);
}

// ---------------------------------------------------------------------------------------------
// Selection, visibility and the card

function number(value) {
  const rounded = Math.abs(value) >= 1000 ? Math.round(value) : Math.round(value * 10) / 10;
  return String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Width (left to right), depth (front to back) and height of a box, for the chosen up axis. */
function dimensions(b) {
  const [x, y, z] = [b[3] - b[0], b[4] - b[1], b[5] - b[2]].map(number);
  return view.up === "y" ? [x, z, y] : [x, y, z];
}

function updateSize() {
  const [width, depth, height] = dimensions(scene.bbox);
  $("size").textContent = tr("W {0} × D {1} × H {2} mm{3}", width, depth, height, (meta.skipped ? tr(" · {0} skipped", meta.skipped) : ""));
}

const css = color => `rgb(${color.join(",")})`;

function updateCard() {
  const part = parts[selected];
  $("card").classList.toggle("hide", !part);
  if (!part) return;
  $("cardName").textContent = part.name;
  $("cardSwatch").style.background = css(part.color);
  const path = [];
  for (let { node } = part; node; node = node.parent) if (node.name && node.name !== part.name) path.unshift(node.name);
  // The size comes first: what does not fit is cut off.
  $("cardSub").textContent = tr("Overall about {0} mm{1}", dimensions(part.bbox).join(" × "), (path.length ? tr(" · Parent {0}", path.join(" › ")) : ""));
  $("actHide").textContent = part.visible ? tr("Hide") : tr("Show##2");
}

/** After parts were shown or hidden. */
function updateVisible() {
  refreshRows();
  const count = parts.length - visibleParts().length;
  $("hidden").classList.toggle("hide", count === 0);
  $("hiddenText").textContent = tr("{0} hidden", count);
  $("showAll").disabled = count === 0;
  if (count === 0) isolated = false;
  updateCard();
  requestRender();
}

function select(id, reveal) {
  if (id !== selected) {
    const before = parts[selected];
    selected = id;
    if (inspect) inspect.sync();
    if (before) paintRow(before);
    if (id >= 0) paintRow(parts[id]);
    updateCard();
    requestRender();
  }
  if (id >= 0 && reveal) revealRow(id);
}

function setVisible(list, visible) {
  for (const part of list) part.visible = visible;
  view.pivot = null;
  updateVisible();
}

function showAll() {
  const wasIsolated = isolated;
  setVisible(parts, true);
  // Isolating zoomed in on one part; coming back shows the whole model again.
  if (wasIsolated) fit(true);
}

click("cardClose", () => select(-1));
click("actHide", () => {
  const part = parts[selected];
  if (!part) return;
  setVisible([part], !part.visible);
  if (!part.visible) select(-1);
});
click("actIsolate", () => {
  if (!parts[selected]) return;
  parts.forEach(part => { part.visible = part.id === selected; });
  isolated = true;
  updateVisible();
  fit(true);
});
click("actCopy", () => { if (parts[selected]) post({ type: "copy", text: parts[selected].name }); });
click("hiddenShow", showAll);
click("showAll", showAll);

// ---------------------------------------------------------------------------------------------
// Toolbar and the view menu

function setMenu(open) {
  $("menu").classList.toggle("hide", !open);
  $("dock").classList.toggle("menu-open", open);
  $("toolView").classList.toggle("on", open);
  for (const button of $("menu").querySelectorAll("[data-up]")) button.classList.toggle("on", button.dataset.up === view.up);
}
const closeMenu = () => setMenu(false);

click("toolFit", () => { closeMenu(); fit(true); });
click("toolView", () => {
  if (inspect) inspect.close();
  setMenu($("menu").classList.contains("hide"));
});
click("menu", event => {
  const { view: name, up } = event.target.closest("button")?.dataset ?? {};
  if (name) {
    closeMenu();
    fit(true, null, ...VIEWS[name]);
  } else if (up && up !== view.up) {
    // Reinterpret the current orientation in the new front-view basis.
    view.up = up;
    setMenu(true);
    updateSize();
    updateCard();
    fit(false);
  }
});
click("toolEdges", () => {
  edgesOn = !edgesOn;
  $("toolEdges").classList.toggle("on", edgesOn);
  requestRender();
});
click("toolList", () => setListOpen($("panel").classList.contains("hide")));
click("listClose", () => setListOpen(false));
on(window, "keydown", event => {
  if (event.key !== "Escape") return;
  if (!$("menu").classList.contains("hide")) closeMenu();
  else if (selected >= 0) select(-1);
  else setListOpen(false);
});

// ---------------------------------------------------------------------------------------------
// Theme

function rgb(hex, fallback) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!match) return fallback;
  const value = parseInt(match[1], 16);
  return [value >> 16, (value >> 8) & 255, value & 255].map(channel => channel / 255);
}

function applyTheme(theme) {
  if (!theme) return;
  const { dark } = theme;
  wearTheme(theme);
  document.documentElement.style.setProperty("--shadow", `0 4px 18px rgba(0,0,0,${dark ? 0.5 : 0.16})`);
  const base = rgb(theme.background, dark ? [0.09, 0.1, 0.1] : [1, 1, 1]);
  // A soft gradient behind the model, tinted by the app's background.
  background = dark
    ? { top: mix3(base, [0.27, 0.3, 0.34], 0.75), bottom: mix3(base, [0.05, 0.06, 0.07], 0.6) }
    : { top: mix3(base, [0.93, 0.95, 0.97], 0.9), bottom: mix3(base, [0.74, 0.79, 0.85], 0.9) };
  requestRender();
}

// ---------------------------------------------------------------------------------------------
// Loading

function onInit(message) {
  ready = false;
  inspect = null;
  if (standardPrograms) useSection();
  data = null; parts = []; tree = null; scene = null;
  selected = -1; filter = "";
  pointers.clear();
  drag = pinch = lastTap = null;
  view.pivot = null;
  firstDraw = null;
  animation = null;
  if (gl && buffers) {
    gl.deleteBuffer(buffers.vertices);
    gl.deleteBuffer(buffers.indices);
    buffers.vertices = buffers.indices = null;
  }
  $("dock").classList.add("hide");
  $("triad").classList.add("hide");
  $("size").textContent = "";
  $("search").value = "";
  setListOpen(false);
  closeMenu();
  updateVisible();
  if (!gl) throw Error(tr("3D view (WebGL) isn't available on this device."));
  app.classList.toggle("compact", !!message.compact);
  app.classList.toggle("lightweight", !!message.lightweight);
  inspectionOptions = message;
  meta = message.meta;
  if (meta?.format !== "paseo-step-mesh" || meta.version !== 1) throw Error(tr("This viewer can't read the converted data."));
}

/** Turns the description into parts that can be drawn. */
function buildScene(bytes, displayed) {
  data = bytes;
  const { vertex, index, bbox } = meta;
  if (vertex.offset + vertex.count * STRIDE > data.length || index.offset + index.count * 2 > data.length) throw Error(tr("Converted data is corrupted."));
  parts = meta.parts.map(part => ({
    ...part, visible: true, node: null, row: null,
    step: [0, 1, 2].map(k => (part.bbox[k + 3] - part.bbox[k]) / 65535),
    darkness: 0.2126 * part.color[0] + 0.7152 * part.color[1] + 0.0722 * part.color[2] < 70 ? 1 : 0,
  }));
  tree = linkTree(meta.tree, null);
  const span = [0, 1, 2].map(k => bbox[k + 3] - bbox[k]);
  const radius = Math.max(Math.hypot(...span) / 2, 1e-6);
  scene = { bbox, center: span.map((length, k) => bbox[k] + length / 2), radius, baseRadius: radius };
  inspect = inspectionControls();
  ready = true;
  firstDraw = displayed;
  $("dock").classList.remove("hide");
  $("triad").classList.remove("hide");
  $("listCount").textContent = tr("{0} {0|item|items}", parts.length);
  $("search").classList.toggle("hide", parts.length < 8);
  updateSize();
  updateVisible();
  uploadModel();
  size.width = 0; // measure again now that the toolbar is there
  measure();
  view.q = preset(...VIEWS.iso);
  fit(false);
}

// ---------------------------------------------------------------------------------------------
// Start

gl = canvas.getContext("webgl", { alpha: false, antialias: true, depth: true });
if (gl) {
  try {
    setupGl();
  } catch (error) {
    console.error(error);
    gl = null;
  }
}
on(canvas, "webglcontextlost", event => {
  // Saying so lets the browser give the context back later.
  event.preventDefault();
  lost = true;
});
on(canvas, "webglcontextrestored", () => {
  lost = false;
  setupGl();
  requestRender();
});
new ResizeObserver(requestRender).observe(stage);
on(window, "resize", requestRender);
requestRender();
connectViewer({ init: onInit, theme: applyTheme, show: buildScene,
  layers: [[$("panel"), () => setListOpen(false)], [$("menu"), closeMenu], [$("inspect"), () => inspect.close()], [$("card"), () => select(-1)]] });
