// Draws the model with WebGL, and tells which part is at a point.
"use strict";

// ---------------------------------------------------------------------------------------------
// WebGL

let gl = null;
let lost = false;
let programs = null, standardPrograms, sectionPrograms;
let buffers = null;
let pickTarget = null;
const pickPixels = new Uint8Array(PICK * PICK * 4);
const matrix = new Float32Array(16);

// The unused last matrix row carries signed cut distance in part-local units.
// Compile this variant on demand. Ordinary rendering keeps early depth rejection.
function modelPrograms(section) {
  const header = section ? "varying mediump float vCut;\n" : "";
  const position = "gl_Position = uMatrix * vec4(aPosition, 1.0);" + (section ? "vCut = gl_Position.w; gl_Position.w = 1.0;" : "");
  const clip = section ? "if (vCut < 0.0) discard;" : "";
  const model = (vertex, fragment, ...uniforms) =>
    compile(header + vertex.replace("@position", position), header + fragment.replace("@clip", clip), ["uMatrix", ...uniforms]);
  return {
    lit: model(VERTEX_SHADER, FRAGMENT_SHADER, "uTurn", "uTint", "uAlpha"),
    flat: model(FLAT_VERTEX_SHADER, FLAT_FRAGMENT_SHADER, "uColor"),
    depth: model(FLAT_VERTEX_SHADER, DEPTH_FRAGMENT_SHADER),
  };
}

function useSection() {
  programs = inspect && inspect.cut ? sectionPrograms ??= modelPrograms(true) : standardPrograms;
}

const VERTEX_SHADER = `
  attribute vec3 aPosition; attribute vec3 aNormal; attribute vec3 aColor;
  uniform mat4 uMatrix; uniform mat3 uTurn;
  varying vec3 vNormal; varying vec3 vColor;
  void main() { vNormal = uTurn * aNormal; vColor = aColor; @position }`;
// Lit from above the viewer's left shoulder, with a little sky and ground tint and a soft
// highlight. A face seen from behind is lit like its front, so flipped faces are not black.
const FRAGMENT_SHADER = `
  precision mediump float;
  varying vec3 vNormal; varying vec3 vColor; uniform vec4 uTint; uniform float uAlpha;
  const vec3 LIGHT = vec3(0.365, 0.548, 0.753);
  const vec3 HALF = vec3(0.195, 0.293, 0.936);
  void main() { @clip
    vec3 n = normalize(vNormal); if (n.z < 0.0) n = -n;
    float diffuse = max(dot(n, LIGHT), 0.0);
    float light = 0.30 + 0.16 * (n.y * 0.5 + 0.5) + 0.42 * diffuse + 0.14 * n.z;
    vec3 base = mix(vColor * 0.9 + 0.06, uTint.rgb, uTint.a);
    float shine = pow(max(dot(n, HALF), 0.0), 40.0) * 0.16;
    gl_FragColor = vec4(base * light + shine, uAlpha);
  }`;
const FLAT_VERTEX_SHADER = "attribute vec3 aPosition; uniform mat4 uMatrix; void main() { @position }";
const FLAT_FRAGMENT_SHADER = "precision mediump float; uniform vec4 uColor; void main() { @clip gl_FragColor = uColor; }";
// Depth as a color, for finding the point the camera turns around.
const DEPTH_FRAGMENT_SHADER =
  "#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n" +
  "void main() { @clip vec3 e = fract(gl_FragCoord.z * vec3(1.0, 255.0, 65025.0)); e.xy -= e.yz / 255.0; gl_FragColor = vec4(e, 1.0); }";
const BACK_VERTEX_SHADER = "attribute vec3 aPosition; varying float vUp; void main() { vUp = aPosition.y * 0.5 + 0.5; gl_Position = vec4(aPosition.xy, 0.0, 1.0); }";
const BACK_FRAGMENT_SHADER = "precision mediump float; varying float vUp; uniform vec3 uTop; uniform vec3 uBottom; void main() { gl_FragColor = vec4(mix(uBottom, uTop, vUp), 1.0); }";

function compile(vertex, fragment, uniforms) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  ["aPosition", "aNormal", "aColor"].forEach((name, i) => gl.bindAttribLocation(program, i, name));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw Error(gl.getProgramInfoLog(program));
  return Object.fromEntries([["program", program], ...uniforms.map(name => [name, gl.getUniformLocation(program, name)])]);
}

/** A buffer with the given contents, left bound. */
function upload(target, contents) {
  const buffer = gl.createBuffer();
  gl.bindBuffer(target, buffer);
  gl.bufferData(target, contents, gl.STATIC_DRAW);
  return buffer;
}

/** Everything the context owns; called again after the context was lost and came back. */
function setupGl() {
  standardPrograms = modelPrograms(false);
  standardPrograms.back = compile(BACK_VERTEX_SHADER, BACK_FRAGMENT_SHADER, ["uTop", "uBottom"]);
  sectionPrograms = null;
  useSection();
  buffers = { quad: upload(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0])) };

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, PICK, PICK, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const depth = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, PICK, PICK);
  pickTarget = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, pickTarget);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  gl.enableVertexAttribArray(0);
  gl.depthFunc(gl.LEQUAL);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  uploadModel();
}

function uploadModel() {
  if (lost || !ready) return;
  const { vertex, index } = meta;
  buffers.vertices = upload(gl.ARRAY_BUFFER, data.subarray(vertex.offset, vertex.offset + vertex.count * STRIDE));
  buffers.indices = upload(gl.ELEMENT_ARRAY_BUFFER, data.subarray(index.offset, index.offset + index.count * 2));
}

/**
 * The camera as three rows that turn a world point into clip coordinates. `zoomed` narrows the
 * picture to the square of device pixels around a point, for picking.
 */
function cameraRows(zoomed) {
  const a = axes(view.q), t = view.target;
  // Depth covers the whole model wherever the camera looks.
  const middle = dot(scene.center, a.d) - dot(t, a.d);
  const half = scene.radius * 1.02 + 1e-6;
  const row = (axis, k, shift = 0) => [axis[0] * k, axis[1] * k, axis[2] * k, shift - dot(t, axis) * k];
  const rows = [row(a.r, (2 * view.scale) / size.width), row(a.u, (2 * view.scale) / size.height), row(a.d, -1 / half, middle / half)];
  if (zoomed) [canvas.width, canvas.height].forEach((pixels, i) => {
    const k = pixels / PICK, center = (2 * (zoomed[i] + 0.5)) / pixels - 1;
    rows[i] = rows[i].map(v => v * k);
    rows[i][3] -= center * k;
  });
  return { rows, axes: a, middle, half };
}

/** Clip coordinates straight from a part's stored grid positions; false when none of it shows. */
function setPartMatrix(location, rows, part) {
  const m = matrix, min = boxOf(part), { step } = part, { cut } = inspect;
  m[3] = m[7] = m[11] = 0; m[15] = 1;
  if (cut) {
    const k = cut.axis, near = (min[k]-cut.value)*cut.sign, far = (min[k+3]-cut.value)*cut.sign;
    if (Math.max(near, far) < 0) return false;
    if (Math.min(near, far) < 0) {
      const span = min[k+3]-min[k];
      m[3+4*k] = cut.sign/65535;
      m[15] = near/span;
    }
  }
  for (let row = 0; row < 3; row++) {
    const r = rows[row];
    m[row] = r[0] * step[0];
    m[4 + row] = r[1] * step[1];
    m[8 + row] = r[2] * step[2];
    m[12 + row] = r[0] * min[0] + r[1] * min[1] + r[2] * min[2] + r[3];
  }
  // Project the entire quantized box. Keep a margin for float rounding at high zoom.
  for (let i = 0; i < 2; i++) {
    const x = m[i], y = m[4+i], z = m[8+i];
    const radius = 32767.5 * (Math.abs(x) + Math.abs(y) + Math.abs(z));
    const center = m[12+i] + 32767.5 * (x+y+z);
    if (Math.abs(center) > 1.01 + radius * 1.00001) return false;
  }
  gl.uniformMatrix4fv(location, false, m);
  return true;
}

function drawRanges(part, lit, lines) {
  for (const range of part.ranges) {
    const offset = lines ? 4 : 2, base = range[0] * STRIDE;
    if (!range[offset + 1]) continue;
    gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, false, STRIDE, base);
    if (lit) {
      gl.vertexAttribPointer(1, 3, gl.BYTE, true, STRIDE, base + 6);
      gl.vertexAttribPointer(2, 3, gl.UNSIGNED_BYTE, true, STRIDE, base + 9);
    }
    gl.drawElements(lines ? gl.LINES : gl.TRIANGLES, range[offset + 1], gl.UNSIGNED_SHORT, range[offset] * 2);
  }
}

/** Reads positions, and for lit faces normals and colors too, from the given vertices. */
function bindVertices(vertices, lit) {
  gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
  for (const attribute of [1, 2]) gl[lit ? "enableVertexAttribArray" : "disableVertexAttribArray"](attribute);
}

function faces(part, rows) {
  const { uMatrix, uTint } = programs.lit;
  if (!setPartMatrix(uMatrix, rows, part)) return;
  if (part.id === selected) gl.uniform4f(uTint, ...HIGHLIGHT, 0.62);
  else if (inspect.paint) gl.uniform4f(uTint, ...(part.paint ||= stepColor(part.id)), 1);
  drawRanges(part, true, false);
  if (part.id === selected && !inspect.paint) gl.uniform4f(uTint, 0, 0, 0, 0);
}

function draw() {
  if (!gl || lost) return;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.disable(gl.BLEND);
  gl.disable(gl.DEPTH_TEST);
  gl.depthMask(true);
  gl.clearDepth(1);
  gl.clear(gl.DEPTH_BUFFER_BIT);

  const { back } = standardPrograms;
  gl.useProgram(back.program);
  gl.uniform3fv(back.uTop, background.top);
  gl.uniform3fv(back.uBottom, background.bottom);
  bindVertices(buffers.quad, false);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  if (!ready || !buffers.vertices) return;

  const { rows, axes: a } = cameraRows();
  const { lit, flat } = programs, { xray } = inspect;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.indices);

  // Faces, pushed back a little so the edge lines on them win.
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.POLYGON_OFFSET_FILL);
  gl.polygonOffset(1, 1);
  gl.useProgram(lit.program);
  gl.uniformMatrix3fv(lit.uTurn, false, [0, 1, 2].flatMap(i => [a.r[i], a.u[i], a.d[i]]));
  gl.uniform4f(lit.uTint, 0, 0, 0, 0);
  gl.uniform1f(lit.uAlpha, 1);
  bindVertices(buffers.vertices, true);
  const transparent = [];
  for (const part of parts) {
    if (!part.visible) continue;
    if (part.ghost || (xray && part.id !== selected)) {
      part.sortDepth = boxMid(boxOf(part), a.d);
      transparent.push(part);
    } else faces(part, rows);
  }
  if (transparent.length) {
    transparent.sort((p, q) => p.sortDepth - q.sortDepth);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.uniform1f(lit.uAlpha, xray ? 0.16 : 0.22);
    for (const part of transparent) faces(part, rows);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }
  gl.disable(gl.POLYGON_OFFSET_FILL);

  gl.useProgram(flat.program);
  bindVertices(buffers.vertices, false);
  gl.enable(gl.BLEND);
  gl.depthMask(false);
  if (edgesOn) {
    let shade = -1;
    for (const part of parts) {
      if (!part.visible || part.id === selected) continue;
      // Dark lines on light parts, light lines on dark ones.
      const tone = part.ghost || xray ? 2 : part.darkness;
      if (tone !== shade) {
        shade = tone;
        gl.uniform4f(flat.uColor, ...[[0.05, 0.07, 0.1, 0.62], [1, 1, 1, 0.34], [0.36, 0.56, 0.78, 0.28]][shade]);
      }
      if (setPartMatrix(flat.uMatrix, rows, part)) drawRanges(part, false, true);
    }
  }
  const chosen = parts[selected];
  if (chosen && chosen.visible && setPartMatrix(flat.uMatrix, rows, chosen)) {
    // The selected part's edges show faintly through whatever covers it, then firmly on top.
    gl.disable(gl.DEPTH_TEST);
    gl.uniform4f(flat.uColor, ...HIGHLIGHT, 0.3);
    drawRanges(chosen, false, true);
    gl.enable(gl.DEPTH_TEST);
    gl.uniform4f(flat.uColor, 0.45, 0.2, 0.0, 0.85);
    drawRanges(chosen, false, true);
  }
}

const pickable = () => gl && !lost && ready && buffers.vertices;

/** Draws the square of device pixels around a stage point into the picking target. */
function drawForPick(x, y, depthOnly) {
  const px = Math.floor(clamp(x * size.dpr, 0, canvas.width - 1));
  const py = Math.floor(clamp(canvas.height - y * size.dpr, 0, canvas.height - 1));
  const camera = cameraRows([px, py]);
  gl.bindFramebuffer(gl.FRAMEBUFFER, pickTarget);
  gl.viewport(0, 0, PICK, PICK);
  gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);
  gl.depthMask(true);
  gl.clearColor(0, 0, 0, 0);
  gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const program = depthOnly ? programs.depth : programs.flat;
  gl.useProgram(program.program);
  bindVertices(buffers.vertices, false);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.indices);
  for (const part of parts) {
    if (!part.visible || part.ghost) continue;
    const code = part.id + 1;
    if (!depthOnly) gl.uniform4f(program.uColor, (code & 255) / 255, ((code >> 8) & 255) / 255, ((code >> 16) & 255) / 255, 1);
    if (setPartMatrix(program.uMatrix, camera.rows, part)) drawRanges(part, false, false);
  }
  gl.readPixels(0, 0, PICK, PICK, gl.RGBA, gl.UNSIGNED_BYTE, pickPixels);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return camera;
}

/**
 * The part drawn at a stage point, or -1. Exactly that pixel decides; only when it is empty
 * does the nearest part within `within` px count, so a fingertip can hit a thin part.
 */
function pickAt(x, y, within) {
  if (!pickable()) return -1;
  drawForPick(x, y, false);
  const half = (PICK - 1) / 2;
  const limit = Math.min(half, Math.round(within * size.dpr));
  let best = -1, bestDistance = Infinity;
  for (let dy = -limit; dy <= limit; dy++) {
    for (let dx = -limit; dx <= limit; dx++) {
      const distance = dx * dx + dy * dy;
      if (distance >= bestDistance || distance > limit * limit) continue;
      const at = ((half + dy) * PICK + half + dx) * 4;
      if (!pickPixels[at + 3]) continue;
      best = (pickPixels[at] | (pickPixels[at + 1] << 8) | (pickPixels[at + 2] << 16)) - 1;
      bestDistance = distance;
      hitX = (Math.floor(x * size.dpr) + dx + 0.5)/size.dpr;
      hitY = (Math.floor(y * size.dpr) - dy + 0.5)/size.dpr;
    }
  }
  return best;
}

/**
 * Before an orbit: slide the target along the line of sight onto the surface in the middle of
 * the stage (or level with the middle of the model when nothing is there). The picture does not
 * change, and the model then turns around what is being looked at.
 */
function anchorTarget() {
  if (!pickable()) return;
  const camera = drawForPick(size.width / 2, size.height / 2, true);
  const [r, g, b, hit] = pickPixels.subarray((PICK * PICK - 1) / 2 * 4);
  const list = visibleParts(), { d } = camera.axes;
  let depth;
  if (hit) depth = camera.middle - (2 * (r / 255 + g / 65025 + b / 16581375) - 1) * camera.half;
  else if (list.length) {
    const [low, high] = reach(list, d);
    depth = (low + high) / 2 - dot(view.target, d);
  } else return;
  view.target = view.target.map((v, k) => v + d[k] * depth);
}

// ---------------------------------------------------------------------------------------------
// Frames: drawn only when something changed

let frameRequested = false;

function requestRender() {
  if (frameRequested) return;
  frameRequested = true;
  requestAnimationFrame(frame);
}

const frame = guard(now => {
  frameRequested = false;
  measure();
  if (inspect) inspect.flush();
  if (animation) {
    const { from, to, start } = animation;
    const t = clamp((now - start) / 280, 0, 1);
    const e = 1 - Math.pow(1 - t, 3);
    view.q = blendRotation(from.q, to.q, e);
    view.scale = from.scale * Math.pow(to.scale / from.scale, e);
    view.target = mix3(from.target, to.target, e);
    if (t >= 1) animation = null; else requestRender();
  }
  draw();
  drawTriad();
  if (inspect && inspect.overlay) inspect.draw();
  if (firstDraw && pickable()) {
    firstDraw();
    firstDraw = null;
  }
});

/** Follows the stage's size; a view that was fitted stays fitted. */
function measure() {
  const rect = stage.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width)), height = Math.max(1, Math.round(rect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (width === size.width && height === size.height && dpr === size.dpr) return;
  Object.assign(size, { width, height, dpr });
  const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  if (ready && view.fitted && !animation) Object.assign(view, fitFor(visibleParts(), view.q));
}

function drawTriad() {
  if (!ready) return;
  const a = axes(view.q);
  $("triad").innerHTML = ["#e5484d", "#30a46c", "#3e82f7"]
    .map((color, i) => ({ color, name: "XYZ"[i], x: a.r[i], y: -a.u[i], z: a.d[i] }))
    .sort((p, q) => p.z - q.z)
    .map(({ color, name, x, y }) => `<line x1="0" y1="0" x2="${(x * 17).toFixed(1)}" y2="${(y * 17).toFixed(1)}" stroke="${color}" stroke-width="2" stroke-linecap="round"/>` +
      `<text x="${(x * 24).toFixed(1)}" y="${(y * 24).toFixed(1)}" fill="${color}">${name}</text>`).join("");
}
