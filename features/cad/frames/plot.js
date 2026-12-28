// Draws the lines, arcs, points and fills of a drawing with the graphics chip: all of them again for each frame, so that a line is as wide while it is
// zoomed as when it rests, and what comes into view is there at once. Words are drawing.js's own.
const createPlot = canvas => {
  const LINE = 1.25, DOT = 3, STEPS = 16, POINT = 4, PLAIN = 4;
  // One shape for each line or arc. An arc is a band of a few steps around the true curve, which each dot measures for itself: it is round at any zoom.
  const VERTEX = `#version 300 es
    precision highp float;
    layout(location=0) in vec4 aShape; layout(location=1) in float aMore; layout(location=2) in vec4 aInk;
    uniform vec4 uEye; uniform vec4 uView; uniform bool uArc;
    out vec3 vAt; flat out vec2 vSize; flat out vec3 vInk; flat out int vType;
    vec2 seen(vec2 p) { return ((p - uEye.xy) - uEye.zw) * uView.x; }
    void main() {
      vInk = aInk.rgb; vType = int(aInk.a * 255.0 + 0.5);
      float side = float(gl_VertexID & 1) * 2.0 - 1.0, pad = (vType == ${POINT} ? ${DOT / 2} : ${LINE / 2}) * uView.w + 1.0;
      vec2 p;
      if (uArc) {
        float r = aShape.z * uView.x, sweep = aMore - aShape.w, turn = sweep * float(gl_VertexID >> 1) / ${STEPS}.0, a = aShape.w + turn;
        vAt = vec3(vec2(cos(a), sin(a)) * (side < 0.0 ? max(0.0, r - pad) : (r + pad) / cos(sweep / ${STEPS * 2}.0)), turn * r);
        vSize = vec2(r, 0.0); p = seen(aShape.xy) + vAt.xy;
      } else {
        vec2 a = seen(aShape.xy), way = seen(aShape.zw) - a; float size = length(way), at = gl_VertexID > 1 ? size + pad : -pad;
        way = size > 0.01 ? way / size : vec2(1.0, 0.0);
        vAt = vec3(at, side * pad, at + aMore * uView.x); vSize = vec2(-1.0, size); p = a + way * at + vec2(-way.y, way.x) * side * pad;
      }
      gl_Position = vec4(p / uView.yz, 0.0, 1.0);
    }`;
  const FRAGMENT = `#version 300 es
    precision highp float;
    in vec3 vAt; flat in vec2 vSize; flat in vec3 vInk; flat in int vType; uniform vec4 uView; out vec4 ink;
    float on(float x, float from, float to) { return clamp(min(x - from, to - x) * uView.w + 0.5, 0.0, 1.0); }
    void main() {
      float wide = (vType == ${POINT} ? ${DOT / 2} : ${LINE / 2}) * uView.w + 0.5, x = vAt.z / uView.w, cover = clamp(wide - abs(vSize.x < 0.0 ? vAt.y : length(vAt.xy) - vSize.x), 0.0, 1.0);
      if (vSize.x < 0.0) cover *= clamp(min(vAt.x, vSize.y - vAt.x) + wide, 0.0, 1.0);
      if (vType == 1) cover *= on(mod(x, 11.0), 0.0, 7.0);
      if (vType == 2) { x = mod(x, 22.0); cover *= max(on(x, 0.0, 12.0), on(x, 16.0, 18.0)); }
      if (vType == 3) cover *= on(mod(x, 5.0), 0.0, 1.0);
      ink = vec4(vInk * cover, cover);
    }`;
  const FILL_VERTEX = `#version 300 es
    precision highp float;
    layout(location=0) in vec2 aAt; layout(location=1) in vec4 aInk; uniform vec4 uEye; uniform vec4 uView; out vec4 vInk;
    void main() { vInk = vec4(aInk.rgb * aInk.a, aInk.a); gl_Position = vec4(((aAt - uEye.xy) - uEye.zw) * uView.x / uView.yz, 0.0, 1.0); }`;
  const FILL_FRAGMENT = "#version 300 es\nprecision mediump float; in vec4 vInk; out vec4 ink; void main() { ink = vInk; }";

  const gl = canvas.getContext("webgl2", { antialias: true, stencil: true, depth: false });
  let lines, fills, scene = null, parts = null;
  function program(...sources) {
    const made = gl.createProgram();
    sources.forEach((source, i) => {
      const shader = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
      gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(made, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw Error(gl.getShaderInfoLog(shader));
    });
    gl.linkProgram(made);
    return Object.fromEntries([["made", made], ...["uEye", "uView", "uArc"].map(name => [name, gl.getUniformLocation(made, name)])]);
  }
  function setup() { lines = program(VERTEX, FRAGMENT); fills = program(FILL_VERTEX, FILL_FRAGMENT); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); parts = null; }
  /** What the chip keeps: `fields` are how many numbers each part of a shape has, 0 for a colour. */
  function keep(data, fields, stride, each) {
    const array = gl.createVertexArray(), buffer = gl.createBuffer();
    gl.bindVertexArray(array); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    let at = 0;
    fields.forEach((n, i) => {
      gl.enableVertexAttribArray(i); gl.vertexAttribDivisor(i, each);
      gl.vertexAttribPointer(i, n || 4, n ? gl.FLOAT : gl.UNSIGNED_BYTE, !n, stride, at); at += (n || 1) * 4;
    });
    return { array, buffers: [buffer] };
  }

  /** The shapes of `d` that `visible` leaves, in the colours that `tone` gives, around the middle of the drawing: the chip has short numbers. */
  function build({ d, visible, tone, ox, oy }) {
    const paint = (rgb, last) => { const [r, g, b] = tone(rgb); return (r | g << 8 | b << 16 | last << 24) >>> 0; }, SIZE = 6;
    // The chip's numbers are too short for the far middle of an arc that is all but straight, and it would not be there: it goes as lines, as many as keep it round.
    const sweeps = Float64Array.from(d.arcLt, (_, i) => { const sweep = d.arcGeom[i * 5 + 4] - d.arcGeom[i * 5 + 3]; return Math.min(2 * Math.PI, sweep < 0 ? sweep % (2 * Math.PI) + 2 * Math.PI : sweep); });
    const cuts = sweep => sweep < 0.04 ? Math.ceil(320 * Math.sqrt(sweep)) : 0;
    let count = d.lineLt.length + d.pointColor.length;
    for (let i = 0; i < d.pathLt.length; i++) count += d.pathStart[i + 1] - d.pathStart[i];
    for (const sweep of sweeps) count += cuts(sweep);
    const shapes = new Float32Array(count * SIZE), inks = new Uint32Array(shapes.buffer), arcs = new Float32Array(d.arcLt.length * SIZE), arcInks = new Uint32Array(arcs.buffer);
    let n = 0, m = 0;
    const line = (ax, ay, bx, by, before, ink) => { shapes[n] = ax - ox; shapes[n + 1] = ay - oy; shapes[n + 2] = bx - ox; shapes[n + 3] = by - oy; shapes[n + 4] = before; inks[n + 5] = ink; n += SIZE; };
    for (let i = 0; i < d.lineLt.length; i++) if (visible("line", i)) { const k = i * 4, a = d.lineGeom; line(a[k], a[k + 1], a[k + 2], a[k + 3], 0, paint(d.lineColor[i], d.lineLt[i])); }
    for (let i = 0; i < d.pathLt.length; i++) {
      if (!visible("path", i)) continue;
      const from = d.pathStart[i], to = d.pathStart[i + 1], p = d.pathPts, ink = paint(d.pathColor[i], d.pathLt[i]);
      let before = 0;
      for (let j = from; j < to - (d.pathFlags[i] ? 0 : 1); j++) {
        const a = j * 2, b = (j + 1 < to ? j + 1 : from) * 2;
        line(p[a], p[a + 1], p[b], p[b + 1], before, ink); before += Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1]);
      }
    }
    for (let i = 0; i < d.pointColor.length; i++) if (visible("point", i)) { const x = d.pointGeom[2 * i], y = d.pointGeom[2 * i + 1]; line(x, y, x, y, 0, paint(d.pointColor[i], POINT)); }
    for (let i = 0; i < d.arcLt.length; i++) {
      if (!visible("arc", i)) continue;
      const k = i * 5, a = d.arcGeom, x = a[k], y = a[k + 1], r = a[k + 2], from = a[k + 3], sweep = sweeps[i], steps = cuts(sweep), ink = paint(d.arcColor[i], d.arcLt[i]), at = j => from + sweep * j / steps;
      for (let j = 0; j < steps; j++) line(x + r * Math.cos(at(j)), y + r * Math.sin(at(j)), x + r * Math.cos(at(j + 1)), y + r * Math.sin(at(j + 1)), r * sweep * j / steps, ink);
      if (!steps) { arcs.set([x - ox, y - oy, r, from, from + sweep], m); arcInks[m + 5] = ink; m += SIZE; }
    }

    // A fill is all triangles from the first corner of each of its rings. Where an odd number of them lies over each other it is inside. Those that
    // do not touch are drawn together. One of plain corners, as an arrow head or a straight piece of a wide line, is its triangles: such ones go together
    // wherever they are, and by the thousand.
    const bent = (a, b, c) => { const p = d.fillPts; return (p[2 * b] - p[2 * a]) * (p[2 * c + 1] - p[2 * a + 1]) - (p[2 * b + 1] - p[2 * a + 1]) * (p[2 * c] - p[2 * a]); };
    const isPlain = i => {
      if (d.fillStart[i + 1] - d.fillStart[i] > 1 && !(d.fillFlags[i] & 2)) return false;
      for (let ring = d.fillStart[i]; ring < d.fillStart[i + 1]; ring++) {
        const from = d.fillRingStart[ring], n = d.fillRingStart[ring + 1] - from;
        if (n > 4 || (n === 4 && bent(from, from + 1, from + 2) * bent(from, from + 2, from + 3) < 0)) return false;
      }
      return true;
    };
    const corners = new Float32Array(d.fillPts.length / 2 * 3), tints = new Uint32Array(corners.buffer), order = new Uint32Array(d.fillPts.length / 2 * 3), runs = [];
    let k = 0, run = null;
    for (let i = 0; i < d.fillFlags.length; i++) {
      if (!visible("fill", i)) continue;
      const flags = d.fillFlags[i], way = isPlain(i) ? PLAIN : flags & 2, ink = paint(d.fillColor[i], flags & 1 ? 48 : 255), box = way !== PLAIN && Distance.boxOf(d, "fill", i), apart = ([l, b, r, t]) => l > box[2] || r < box[0] || b > box[3] || t < box[1];
      if (!run || run.way !== way || run.boxes.length > 255 || !run.boxes.every(apart)) runs.push(run = { from: k, to: k, way, boxes: [] });
      if (box) run.boxes.push(box);
      for (let ring = d.fillStart[i]; ring < d.fillStart[i + 1]; ring++) {
        const from = d.fillRingStart[ring], to = d.fillRingStart[ring + 1];
        for (let j = from; j < to; j++) { corners[j * 3] = d.fillPts[2 * j] - ox; corners[j * 3 + 1] = d.fillPts[2 * j + 1] - oy; tints[j * 3 + 2] = ink; }
        for (let j = from + 1; j < to - 1; j++) { order[k++] = from; order[k++] = j; order[k++] = j + 1; }
      }
      run.to = k;
    }
    const filled = keep(corners, [2, 0], 12, 0), index = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, order.subarray(0, k), gl.STATIC_DRAW); filled.buffers.push(index);
    return { lines: { ...keep(shapes.subarray(0, n), [4, 1, 0], 24, 1), n: n / SIZE }, arcs: { ...keep(arcs.subarray(0, m), [4, 1, 0], 24, 1), n: m / SIZE }, filled, runs };
  }
  function drop() {
    if (parts) for (const { array, buffers } of [parts.lines, parts.arcs, parts.filled]) { gl.deleteVertexArray(array); buffers.forEach(buffer => gl.deleteBuffer(buffer)); }
    parts = null;
  }

  if (gl) {
    setup();
    canvas.addEventListener("webglcontextlost", event => event.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => { setup(); scene?.again(); });
  }
  return {
    works: !!gl,
    /** Other shapes or colours. `again` asks for a frame, also when a phone that slept has forgotten all of it. */
    show(next) { drop(); scene = next; next.again(); },
    /** `scale` dots of the page for each unit of the drawing, and (`cx`, `cy`) in the middle. */
    draw({ cx, cy, scale, w, h, dpr }) {
      if (!scene || gl.isContextLost()) return;
      parts ??= build(scene);
      const x = cx - scene.ox, y = cy - scene.oy, eye = [Math.fround(x), Math.fround(y)], view = [scale * dpr, w * dpr / 2, h * dpr / 2, dpr];
      const use = ({ made, uEye, uView }) => { gl.useProgram(made); gl.uniform4f(uEye, ...eye, x - eye[0], y - eye[1]); gl.uniform4f(uView, ...view); };
      gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      use(fills); gl.bindVertexArray(parts.filled.array);
      const near = ([l, b, r, t]) => l <= cx + w / 2 / scale && r >= cx - w / 2 / scale && b <= cy + h / 2 / scale && t >= cy - h / 2 / scale;
      for (const { from, to, way, boxes } of parts.runs) {
        if (way === PLAIN) { gl.drawElements(gl.TRIANGLES, to - from, gl.UNSIGNED_INT, from * 4); continue; }
        if (!boxes.some(near)) continue;
        gl.enable(gl.STENCIL_TEST); gl.colorMask(false, false, false, false); gl.stencilFunc(gl.ALWAYS, 0, 255);
        gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, way ? gl.INCR_WRAP : gl.INVERT); gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, way ? gl.DECR_WRAP : gl.INVERT);
        gl.drawElements(gl.TRIANGLES, to - from, gl.UNSIGNED_INT, from * 4);
        gl.colorMask(true, true, true, true); gl.stencilFunc(gl.NOTEQUAL, 0, 255); gl.stencilOp(gl.KEEP, gl.KEEP, gl.ZERO);
        gl.drawElements(gl.TRIANGLES, to - from, gl.UNSIGNED_INT, from * 4); gl.disable(gl.STENCIL_TEST);
      }
      use(lines);
      for (const [part, corners] of [[parts.lines, 4], [parts.arcs, STEPS * 2 + 2]]) {
        gl.uniform1i(lines.uArc, part === parts.arcs ? 1 : 0); gl.bindVertexArray(part.array);
        if (part.n) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, corners, part.n);
      }
    },
  };
};
