// The picture of the PC, its pointer, and what fingers and a mouse do there.

// ---- Picture and pointer ----
const view = { zoom: 1, x: 0, y: 0, width: 1, height: 1, fit: 1, follow: false }, pointer = { x: .5, y: .5, moved: 0, visible: true };
const shapes = new Map();
let current;
const scale = () => view.fit * view.zoom;
/** What is looked at, also while it is only the last picture. */
const size = () => display ?? frozen?.display;
function layout() {
  // A keyboard covers part of the picture and does not make it smaller.
  if (stage.clientWidth !== view.width || !/type|keys/.test(panel)) view.tall = stage.clientHeight;
  view.width = stage.clientWidth;
  view.height = stage.clientHeight;
  if (!size()) return;
  view.fit = Math.min(view.width / size().width, Math.max(view.tall, view.height) / size().height);
  place();
}
function place() {
  const width = size().width * scale(), height = size().height * scale();
  // With the trackpad the pointer stays in the middle and the picture moves under it.
  if (view.follow) { view.x = view.width / 2 - pointer.x * width; view.y = view.height / 2 - pointer.y * height; }
  view.x = width <= view.width ? (view.width - width) / 2 : clamp(view.x, view.width - width, 0);
  view.y = height <= view.height ? (view.height - height) / 2 : clamp(view.y, view.height - height, 0);
  const transform = `translate(${view.x}px,${view.y}px) scale(${scale()})`;
  // The phone was turned while it waits for the PC.
  if (!display) return void (still.style.transform = transform);
  canvas.hidden = !link?.player || link.player.simple;
  if (transform !== view.transform) {
    view.transform = transform;
    video.style.transform = canvas.style.transform = transform;
  }
  draw();
}
function zoomTo(zoom, x, y) {
  const next = clamp(zoom, 1, Math.max(4, 2 / view.fit)), factor = next / view.zoom;
  view.x = x - (x - view.x) * factor;
  view.y = y - (y - view.y) * factor;
  view.zoom = next;
  layout();
}
const onScreen = () => [view.x + pointer.x * display.width * scale(), view.y + pointer.y * display.height * scale()];
function draw() {
  if (!display || !link?.live) return;
  // Windows can suppress the pointer while typing. A locally moved I-beam remains a guide.
  const localBeam = pointer.onScreen && !direct && current && !current.image && pointer.moved > 0;
  cursor.hidden = !current || (!pointer.visible && !localBeam) || (direct && view.touched);
  const [x, y] = onScreen(), size = current ? clamp(scale(), 24 / current.extent, 96 / current.extent) : 1;
  if (!$("#ring").hidden) $("#ring").style.transform = `translate(${x}px,${y}px)`;
  if (!cursor.hidden) cursor.style.transform = `translate(${x - current.hx * size}px,${y - current.hy * size}px) scale(${size})`;
}
// The PC names the pointer's form. Text gets an I-beam, everything else an arrow.
{
  const paint = Object.assign(document.createElement("canvas"), { width: 24, height: 32 }).getContext("2d"), arrow = new Path2D("M2 2V23L7.5 18L11.5 27L15.5 25L11.5 16.5H19Z");
  paint.fillStyle = "white"; paint.fill(arrow);
  paint.strokeStyle = "black"; paint.lineWidth = 1.6; paint.stroke(arrow);
  shapes.set("arrow", { image: paint.getImageData(0, 0, 24, 32), w: 24, h: 32, hx: 2, hy: 2, extent: 28 });
  shapes.set("text", { w: 32, h: 48, hx: 16, hy: 24, extent: 48 });
}
function useShape(id) {
  const next = shapes.get(id);
  if (!next || next === current) return;
  current = next;
  cursor.width = next.w;
  cursor.height = next.h;
  const ctx = cursor.getContext("2d");
  if (next.image) return ctx.putImageData(next.image, 0, 0);
  // White edge and black centre remain legible on both light and dark editors.
  const path = new Path2D("M7 5H25M16 5V43M7 43H25");
  ctx.lineCap = "round";
  ctx.strokeStyle = "white"; ctx.lineWidth = 9; ctx.stroke(path);
  ctx.strokeStyle = "black"; ctx.lineWidth = 4; ctx.stroke(path);
}
let moving, pressed;
function movePointer(x, y) {
  pointer.x = clamp(x, 0, .9999);
  pointer.y = clamp(y, 0, .9999);
  pointer.moved = performance.now();
  view.follow && (display.width * scale() > view.width || display.height * scale() > view.height) ? place() : draw();
  moving ??= requestAnimationFrame(() => sendMove());
}
function sendMove(force = false) {
  if (moving === undefined && !force) return;
  cancelAnimationFrame(moving);
  moving = undefined;
  touch()?.move(pointer.x, pointer.y);
}
function press(button) {
  if (pressed !== undefined || !reachable()) return;
  if (watchOnly) return watching();
  // What is seen may still be the monitor before, and the click would land on something else.
  if (performance.now() < link.switching) return;
  typer.finish();
  // The PC may still be over the previous target.
  sendMove(true);
  touch()?.button(button, true);
  pressed = button;
  acted = performance.now();
  checkInput();
}
function letGo() {
  $("#ring").hidden = true;
  if (pressed === undefined) return;
  sendMove();
  touch()?.button(pressed, false);
  pressed = undefined;
  spent();
}
const click = button => { press(button); letGo(); };
const at = (x, y) => [(x - view.x) / (display.width * scale()), (y - view.y) / (display.height * scale())];
/** So far from the picture that it is not meant. Nearer, a thick finger wants what is at its edge: the X of a window, the taskbar. */
const beside = (x, y) => x < view.x - BESIDE || y < view.y - BESIDE || x > view.x + display.width * scale() + BESIDE || y > view.y + display.height * scale() + BESIDE;
let rest = [0, 0];
function scroll(dx, dy) {
  rest = [rest[0] + dx, rest[1] + dy];
  if (Math.abs(rest[0]) + Math.abs(rest[1]) < 2) return;
  sendMove();
  touch()?.wheel(...rest);
  rest = [0, 0];
}

// ---- Fingers ----
const SLOP = 8, EDGE = 12, BESIDE = 24, HOLD_MS = 500, BUTTON_MS = 350, SWIPE = 40, BUTTONS = [0, 2, 1];
let direct = false, hand, fling, gliding = 0, lastTap;
const spots = event => { const area = stage.getBoundingClientRect(); return [...event.touches].map(touch => [touch.clientX - area.left, touch.clientY - area.top]); };
const middle = points => [points.reduce((sum, [x]) => sum + x, 0) / points.length, points.reduce((sum, [, y]) => sum + y, 0) / points.length];
const apart = ([a, b]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** Scrolling by finger. On the touch screen of the touch mode the page stays under it. */
const wheel = (dx, dy) => scroll(-dx, -dy);
const roll = (dx, dy) => scroll(-dx / Math.min(1, scale()), -dy / Math.min(1, scale()));
/** How many times as far as the finger the pointer goes, by the finger's speed. */
function faster(hand, dx, dy, stamp) {
  hand.pace = pace(hand.pace, Math.hypot(dx, dy), stamp - hand.paced);
  hand.paced = stamp;
  return quicker(hand.pace);
}
const slide = (dx, dy) => movePointer(pointer.x + dx / (display.width * scale()), pointer.y + dy / (display.height * scale()));

function stopFling() { cancelAnimationFrame(fling); gliding = 0; }
function flick(move, [vx, vy]) {
  const speed = Math.hypot(vx, vy), fit = Math.min(1, GLIDE.most / speed);
  if (speed < GLIDE.least) return;
  let last;
  vx *= fit;
  vy *= fit;
  const step = now => {
    const left = Math.exp(-GLIDE.friction * (last === undefined ? 1 / 60 : (now - last) / 1000)), way = (1 - left) / GLIDE.friction;
    last = now;
    gliding = 0;
    if (!link?.live) return;
    move(vx * way, vy * way);
    vx *= left;
    vy *= left;
    if (Math.hypot(vx, vy) < GLIDE.stop) return;
    gliding = Math.hypot(vx, vy);
    fling = requestAnimationFrame(step);
  };
  gliding = speed * fit;
  fling = requestAnimationFrame(step);
}
/** How fast the fingers are, smoothed, as single events jump. */
function track(hand, dx, dy, stamp) {
  const passed = Math.max(1, stamp - hand.stamp), part = passed > 80 ? 1 : Math.min(1, passed / 1000 / GLIDE.smooth), now = [dx / passed * 1000, dy / passed * 1000];
  hand.speed = hand.speed.map((was, i) => was * (1 - part) + now[i] * part);
  hand.latest = Math.hypot(...now);
  hand.stamp = stamp;
}
let beyond;
/** Dragging in the touch mode near to the edge. */
function reach() {
  if (beyond) return;
  const speed = (spot, size) => { const near = Math.min(spot, size - spot); return near >= BORDER.width ? 0 : (BORDER.slow + (BORDER.fast - BORDER.slow) * clamp(1 - near / BORDER.width, 0, 1)) * (spot < size / 2 ? 1 : -1); };
  let last;
  const step = now => {
    beyond = undefined;
    if (!direct || !hand || pressed === undefined || !link?.live) return;
    const [x, y] = hand.last, vx = speed(x, view.width), vy = speed(y, view.height), passed = Math.min(.05, last === undefined ? 1 / 60 : (now - last) / 1000), from = [view.x, view.y];
    last = now;
    if (!vx && !vy) return;
    view.x += vx * passed;
    view.y += vy * passed;
    place();
    // At the end of the picture there is nothing more to bring. The next move of the finger looks again.
    if (Math.hypot(view.x - from[0], view.y - from[1]) < .01) return;
    movePointer(...at(x, y));
    beyond = requestAnimationFrame(step);
  };
  beyond = requestAnimationFrame(step);
}
/** Which of the two a pair of fingers does, as soon as that can be told. */
function pair(points, center) {
  const spread = Math.abs(apart(points) - hand.gap), travel = Math.hypot(center[0] - hand.start[0], center[1] - hand.start[1]);
  if (Math.max(spread, travel) < PAIR.start) return false;
  hand.mode = direct || (spread >= PAIR.spread && spread >= travel * PAIR.share) ? "zoom" : "scroll";
  // Zooming begins from here, not with a jump.
  hand.gap = apart(points);
  return true;
}
function cancelPointer() {
  clearTimeout(hand?.hold);
  hand = lastTap = undefined;
  stopFling();
  letGo();
  cancelAnimationFrame(moving);
  moving = undefined;
  rest = [0, 0];
}

stage.addEventListener("touchstart", event => {
  if (event.target.closest("#arrow")) return;
  event.preventDefault();
  if (!reachable()) return;
  const points = spots(event), center = middle(points);
  if (points.length === 1) {
    const [x, y] = points[0], now = event.timeStamp;
    const twice = !direct && lastTap && now - lastTap.at < 300 && Math.hypot(x - lastTap.x, y - lastTap.y) < 20, caught = gliding >= GLIDE.caught;
    cancelPointer();
    hand = { at: now, twice, caught, beside: direct && beside(x, y), fingers: 1, edge: x < EDGE || y < EDGE || x > view.width - EDGE || y > view.height - EDGE };
  } else if (!hand || pressed !== undefined || hand.held) return cancelPointer();
  clearTimeout(hand.hold);
  view.touched = true;
  view.follow = !direct;
  Object.assign(hand, { fingers: Math.max(hand.fingers, points.length), from: points, start: center, last: center, gap: points.length > 1 ? apart(points) : 0, mode: undefined, speed: [0, 0], latest: 0, stamp: event.timeStamp, pace: 0, paced: event.timeStamp });
  if (direct && points.length === 1) movePointer(...at(...points[0]));
  const button = BUTTONS[points.length - 1];
  // Two fingers often rest before they scroll. Holding them is nothing.
  if (!hand.moved && !hand.beside && button !== undefined && points.length !== 2 && (!direct || points.length === 1)) hand.hold = setTimeout(() => {
    hand.held = true;
    // A touch held in one place is a right click when it ends, as on a touch screen.
    if (!direct) press(button);
    $("#ring").hidden = false;
    draw();
    navigator.vibrate?.(BUZZ);
  }, HOLD_MS);
}, { passive: false });

stage.addEventListener("touchmove", event => {
  event.preventDefault();
  if (!hand || !link?.live) return;
  const points = spots(event), center = middle(points);
  // After one of several fingers has left, the rest does nothing.
  if (points.length !== hand.from.length || points.length < hand.fingers) return;
  if (points.length === 2) {
    if (!hand.mode && !pair(points, center)) return;
    hand.moved = true;
  } else if (!hand.moved) {
    if (!points.some(([x, y], i) => Math.hypot(x - hand.from[i][0], y - hand.from[i][1]) > SLOP)) return;
    hand.moved = true;
    clearTimeout(hand.hold);
    if ((hand.held && direct) || (hand.twice && points.length === 1)) press(0);
  }
  const dx = center[0] - hand.last[0], dy = center[1] - hand.last[1];
  track(hand, dx, dy, event.timeStamp);
  hand.last = center;
  if (points.length === 1) {
    if (hand.edge) return;
    if (!direct) { const more = faster(hand, dx, dy, event.timeStamp); slide(dx * more, dy * more); }
    else if (pressed !== undefined) { movePointer(...at(...points[0])); reach(); }
    else roll(dx, dy);
  } else if (points.length === 2) {
    if (hand.mode === "scroll") wheel(dx, dy);
    else {
      const gap = apart(points);
      view.x += dx;
      view.y += dy;
      zoomTo(view.zoom * gap / hand.gap, ...center);
      hand.gap = gap;
    }
  }
}, { passive: false });

function lifted(event) {
  if (event.target.closest("#arrow")) return;
  event.preventDefault();
  if (!hand) return;
  if (event.type === "touchcancel" || pressed !== undefined) return cancelPointer();
  clearTimeout(hand.hold);
  if (event.touches.length) return;
  // By the events themselves: a page busy with pictures hears of them late, and its timers come first or last.
  const done = hand, quick = event.timeStamp - done.at < HOLD_MS;
  letGo();
  hand = undefined;
  if (!link?.live) return;
  if (!done.moved) {
    if (done.held && !(direct && quick)) return direct && click(2);
    // It only stopped what was still gliding.
    if (done.caught || done.beside) return;
    if (quick && done.fingers <= 3) click(BUTTONS[done.fingers - 1]);
    if (quick && done.fingers === 1) lastTap = { at: event.timeStamp, x: done.start[0], y: done.start[1] };
    return;
  }
  if (done.fingers === 3) {
    const up = done.start[1] - done.last[1];
    if (up > SWIPE) act.type();
    else if (up < -SWIPE) show(panel === "none" ? "bar" : "none");
    return;
  }
  if (event.timeStamp - done.stamp > GLIDE.idleMs || done.latest < GLIDE.least || done.edge || done.from.length !== done.fingers) return;
  // The pointer stays where the finger left it: gliding on, it misses what it was brought to.
  if (done.fingers === 1) { if (direct) flick(roll, done.speed); }
  else if (done.mode === "scroll") flick(wheel, done.speed);
}
stage.addEventListener("touchend", lifted, { passive: false });
stage.addEventListener("touchcancel", lifted, { passive: false });

// ---- A real mouse, on a computer ----
const inStage = event => { const area = stage.getBoundingClientRect(); return [event.clientX - area.left, event.clientY - area.top]; };
stage.addEventListener("pointermove", event => {
  if (event.pointerType !== "mouse" || hand || !reachable()) return;
  view.follow = view.touched = false;
  movePointer(...at(...inStage(event)));
});
stage.addEventListener("pointerdown", event => {
  if (event.pointerType !== "mouse" || !reachable() || event.target.closest("#arrow")) return;
  event.preventDefault();
  cancelPointer();
  stage.setPointerCapture(event.pointerId);
  stage.focus({ preventScroll: true });
  if (beside(...inStage(event))) return;
  movePointer(...at(...inStage(event)));
  press(event.button);
});
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
  stage.addEventListener(type, event => { if (event.pointerType === "mouse" && !hand) letGo(); });
}
stage.addEventListener("wheel", event => {
  event.preventDefault();
  if (!reachable()) return;
  if (event.ctrlKey) zoomTo(view.zoom * Math.exp(-event.deltaY / 300), ...inStage(event));
  else scroll(event.deltaX, event.deltaY);
}, { passive: false });
stage.addEventListener("contextmenu", event => event.preventDefault());
