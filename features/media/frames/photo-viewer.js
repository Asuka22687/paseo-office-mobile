// Shows one photo of a folder with its neighbours beside it. The app sends photos as they are asked for.
(() => {
  const post = value => window.parent.postMessage(value, "*");
  const $ = id => document.getElementById(id);
  const track = $("track");
  const slides = new Map(); // index → { figure, image }
  const pointers = new Map();
  let names = [], index = 0, zoom = 1, x = 0, y = 0, drag = 0, down = 0, start, tapped = 0, closes = false, bare = false;

  // Not `innerWidth`: on a phone that also counts the next photo waiting beside this one, twice the screen.
  const wide = () => track.clientWidth, high = () => track.clientHeight;
  const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));

  function place(animate) {
    for (const [at, { figure, image }] of slides) {
      figure.style.transition = animate ? "transform .22s ease-out" : "none";
      figure.style.transform = `translateX(calc(${(at - index) * 100}% + ${(at - index) * 16 + drag}px))`;
      // Pulled down it gets smaller, as something that is put back.
      if (image) image.style.transform = at === index ? `translate(${x}px,${y + down}px) scale(${zoom * (1 - down / high() * 0.6)})` : "";
      if (image) image.style.transition = animate ? "transform .18s ease-out" : "none";
    }
    document.body.style.setProperty("--shown", String(1 - Math.min(1, down / 160)));
  }

  function show(next, animate) {
    index = next;
    zoom = 1;
    x = y = drag = down = 0;
    fill(animate);
    post({ type: "at", index });
  }

  // Keep the photo on screen and one on either side. Older ones are released.
  function fill(animate) {
    for (const [at, { figure }] of slides) if (Math.abs(at - index) > 1) { figure.remove(); slides.delete(at); }
    for (const at of [index, index + 1, index - 1]) {
      if (at < 0 || at >= names.length || slides.has(at)) continue;
      const figure = document.createElement("figure");
      setTimeout(() => { if (!figure.firstChild) figure.textContent = tr("Loading"); }, 300);
      track.append(figure);
      slides.set(at, { figure });
      post({ type: "want", index: at });
    }
    $("caption").textContent = names.length > 1 ? `${index + 1} / ${names.length}` : "";
    $("previous").disabled = index === 0;
    $("next").disabled = index === names.length - 1;
    place(animate);
  }

  function step(by) {
    if (index + by >= 0 && index + by < names.length) show(index + by, true);
    else { drag = 0; place(true); }
  }

  /** Zooms while the point under the fingers stays where it is. */
  function zoomTo(value, px, py) {
    const next = Math.max(1, Math.min(8, value)), ratio = next / zoom;
    const cx = px - wide() / 2, cy = py - high() / 2;
    x = cx - (cx - x) * ratio;
    y = cy - (cy - y) * ratio;
    zoom = next;
    bound();
  }
  function bound() {
    x = clamp(x, wide() * (zoom - 1) / 2);
    y = clamp(y, high() * (zoom - 1) / 2);
  }

  function gesture() {
    const [a, b] = [...pointers.values()];
    return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(a.x - b.x, a.y - b.y) } : { ...a, span: 0 };
  }
  const restart = () => { start = pointers.size ? { ...gesture(), at: performance.now(), moved: start?.moved ?? false } : null; };

  track.addEventListener("pointerdown", event => {
    if (event.button) return;
    track.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 1) start = null;
    restart();
  });
  track.addEventListener("pointermove", event => {
    if (!pointers.has(event.pointerId) || !start) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const now = gesture(), dx = now.x - start.x, dy = now.y - start.y;
    if (!start.moved && !now.span && Math.hypot(dx, dy) < 8) return;
    start.moved = true;
    if (now.span) {
      // One finger may have begun to swipe before the other came.
      drag = down = 0;
      x += dx; y += dy;
      zoomTo(zoom * now.span / start.span, now.x, now.y);
      restart();
    } else if (zoom > 1) {
      x += dx; y += dy;
      bound();
      restart();
    } else if (closes && !drag && (down || dy > Math.abs(dx) * 1.5)) {
      down = Math.max(0, dy);
    } else {
      drag = (index === 0 && dx > 0) || (index === names.length - 1 && dx < 0) ? dx / 3 : dx;
    }
    place(false);
  });
  function release(event) {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size) return restart();
    if (down) {
      if (event.type === "pointerup" && down > 110) return post({ type: "close" });
      down = 0;
      place(true);
    } else if (drag) {
      const quick = performance.now() - start.at < 300;
      if (event.type === "pointerup" && Math.abs(drag) > (quick ? 30 : wide() * 0.3)) step(drag < 0 ? 1 : -1);
      else { drag = 0; place(true); }
    } else if (start && !start.moved && event.type === "pointerup") {
      const now = performance.now();
      if (now - tapped < 300) {
        zoomTo(zoom > 1 ? 1 : 2.5, event.clientX, event.clientY);
        place(true);
        tapped = 0;
      } else {
        tapped = now;
        // One tap leaves the photo alone on the screen. Whether it is the first of two is known only after it.
        setTimeout(() => { if (tapped === now && closes) { document.body.classList.toggle("bare", bare = !bare); post({ type: "bare", on: bare }); } }, 300);
      }
    }
    start = null;
  }
  track.addEventListener("pointerup", release);
  track.addEventListener("pointercancel", release);
  addEventListener("wheel", event => { zoomTo(zoom * Math.exp(-event.deltaY / 400), event.clientX, event.clientY); place(false); });
  addEventListener("keydown", event => { if (event.key === "ArrowLeft") step(-1); if (event.key === "ArrowRight") step(1); });
  addEventListener("resize", () => { bound(); place(false); });
  $("previous").onclick = () => step(-1);
  $("next").onclick = () => step(1);

  addEventListener("message", ({ data: msg }) => {
    if (msg?.theme) wearTheme(msg.theme);
    if (msg?.type === "init") {
      // Photos came or went around the one on screen. That one stays as it is, with its zoom.
      closes = !!msg.closes;
      const current = !msg.anew && names[index] === msg.names[msg.index] && slides.get(index);
      names = msg.names;
      slides.clear();
      track.replaceChildren();
      if (!current?.image) return show(msg.index, false);
      track.append(current.figure);
      slides.set(index = msg.index, current);
      fill(false);
    } else if (msg?.type === "photo") {
      const slide = slides.get(msg.index);
      if (!slide || msg.name !== names[msg.index]) return;
      if (!msg.data) return void (slide.figure.textContent = tr("Can't display this photo."));
      slide.image = new Image();
      slide.image.alt = msg.name;
      slide.image.src = "data:image/jpeg;base64," + msg.data;
      slide.figure.replaceChildren(slide.image);
      place(false);
    }
  });
  post({ type: "ready" });
})();
