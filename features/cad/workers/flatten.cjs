// What a drawing looks like from above: flattens the database that dxf.cjs and dwg.cjs give into 2D primitives.
//
// Blocks are expanded, colours and line types are resolved, and everything lands in world coordinates as one of six
// kinds of primitive:
//
//   lines   x1 y1 x2 y2
//   arcs    cx cy r a0 a1          counter-clockwise from a0 to a1, radians, a1 - a0 <= 2 pi
//   paths   point lists            sampled curves (ellipses, splines, squashed circles)
//   fills   polygons with holes    solids, arrowheads, hatches, polylines with a width
//   texts   x y height rotation widthFactor wrapWidth lineSpacing + alignment + string
//   points  x y
//
// Each also has its Color, Layer, Host (the layer of the outermost block reference) and Lt (line type).
"use strict";

const { bySpelling, spelledOut } = require("./dxf.cjs");

/** Colour flag: the drawing's foreground colour (ACI 7), white on dark and black on white. */
const FOREGROUND = 0x1000000;
const TAU = Math.PI * 2;
const MAX_PRIMITIVES = 6_000_000;
/** Entities looked at, counting a block's again for every reference: nested blocks multiply. */
const MAX_VISITS = 30_000_000;
const ORIGIN = { x: 0, y: 0, z: 0 };
/** The slope from which on a leader line needs a level end: 15 degrees. */
const STEEP = Math.tan(Math.PI / 12);
/** Flags of a fill: the lines of a hatch show as a tint, and the parts of a wide polyline may lie over each other. */
const [PATTERN, OVERLAPPING] = [1, 2];
/** Flag of a text's alignment, next to two bits each for horizontal, vertical and fit. */
const MIRRORED = 64;

// ---- Colours and line types

/** The AutoCAD colour index as 0xRRGGBB. */
const ACI = (() => {
  const table = new Uint32Array(256);
  const base = [0x000000, 0xff0000, 0xffff00, 0x00ff00, 0x00ffff, 0x0000ff, 0xff00ff, 0xffffff, 0x808080, 0xc0c0c0];
  for (let i = 0; i < 10; i++) table[i] = base[i];
  const values = [255, 204, 153, 127, 76];
  for (let hue = 0; hue < 24; hue++) {
    // Six sectors of four steps each around the colour wheel.
    const sector = Math.floor(hue / 4);
    const t = (hue % 4) / 4;
    const rgb = [[1, t, 0], [1 - t, 1, 0], [0, 1, t], [0, 1 - t, 1], [t, 0, 1], [1, 0, 1 - t]][sector];
    for (let shade = 0; shade < 10; shade++) {
      const value = values[shade >> 1];
      const half = shade & 1;
      const channel = (c) => Math.floor(half ? value / 2 + (c * value) / 2 : c * value);
      table[10 + hue * 10 + shade] = (channel(rgb[0]) << 16) | (channel(rgb[1]) << 8) | channel(rgb[2]);
    }
  }
  const greys = [51, 91, 132, 173, 214, 255];
  for (let i = 0; i < 6; i++) table[250 + i] = greys[i] * 0x010101;
  return table;
})();

function aciColor(index) {
  const i = Math.abs(index) & 255;
  return i === 7 || i === 0 ? FOREGROUND | 0xffffff : ACI[i];
}

/** Line type classes the page knows how to draw. */
const [LT_CONTINUOUS, LT_DASHED, LT_CENTER, LT_DOTTED] = [0, 1, 2, 3];

function lineTypeClassFromName(name) {
  const upper = String(name || "").toUpperCase();
  if (!upper || upper === "CONTINUOUS" || upper === "BYLAYER" || upper === "BYBLOCK") return LT_CONTINUOUS;
  if (/CENTER|DASHDOT|PHANTOM|DIVIDE|CHAIN|BORDER|ISO0[4-6]|ISO0[89]|ISO1[0-5]|중심|쇄선/.test(upper)) return LT_CENTER;
  if (/HIDDEN|DASH|ISO0[23]|숨은|은선|파선/.test(upper)) return LT_DASHED;
  if (/DOT|ISO07|점선/.test(upper)) return LT_DOTTED;
  return LT_CONTINUOUS;
}

function lineTypeClassFromPattern({ pattern }) {
  const lengths = (Array.isArray(pattern) ? pattern : []).map((element) => Number(element.elementLength)).filter(Number.isFinite);
  if (!lengths.some((length) => length < 0)) return null;
  const dashes = new Set(lengths.filter((length) => length > 0).map((length) => Math.round(length * 1000)));
  const dots = lengths.includes(0);
  if (dots && !dashes.size) return LT_DOTTED;
  return dots || dashes.size > 1 ? LT_CENTER : LT_DASHED;
}

// ---- Text clean-up

/** Symbols of AutoCAD's gdt.shx font, used by tolerance frames. */
const GDT = {
  a: "∠", b: "⟂", c: "⏥", d: "⌓", e: "○", f: "∥", g: "⌭", h: "↗", i: "⌯", j: "⌖", k: "⌒",
  l: "Ⓛ", m: "Ⓜ", n: "Ø", o: "□", p: "Ⓟ", r: "◎", s: "Ⓢ", t: "⌰", u: "⏤", v: "⌴", w: "⌵", x: "↧", y: "⌲",
};

function decodeCodes(text) {
  return spelledOut(text)
    .replace(/%%(\d{3})/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/%%[cC]/g, "Ø")
    .replace(/%%[dD]/g, "°")
    .replace(/%%[pP]/g, "±")
    .replace(/%%[uUoOkK]/g, "")
    .replace(/%%[vV]/g, " | ")
    .replace(/%%%/g, "%");
}

function cleanText(raw) {
  return decodeCodes(String(raw ?? "")).replace(/[\u0000-\u0008\u000b-\u001f]/g, "");
}

const code = (hex) => String.fromCharCode(Number.parseInt(hex, 16) || 32);
/** What follows a backslash in MTEXT: escapes, breaks, stacked text, and settings up to a semicolon. */
const MTEXT = /\\(?:([\\{}])|([PNX])|(~)|U\+(.{0,4})|S([^;]*);?|([fFHWQTACcp][^;]*);?|[LlOoKk]|(.))|\^([IJM])|([{}\r\n\t])|([^])/g;

/** What stands over and under a stroke, on one line: "+0.1/-0.2", or a small number when there is only one. The mark keeps it from the number before. */
function stacked(text) {
  const [, over, under] = /^\s*(.*?)\s*[\^#/]\s*(.*?)\s*$/s.exec(text.replace(/\\(.)/g, "$1")) ?? [, text, ""];
  if (over && under) return `${/^\d/.test(over) ? "\x01" : ""}${over}/${under}`;
  return (over || under).replace(/^\d.*\D/, "\x01$&").replace(/^\d+$/, (digits) => [...digits].map((digit) => (over ? "⁰¹²³⁴⁵⁶⁷⁸⁹" : "₀₁₂₃₄₅₆₇₈₉")[digit]).join(""));
}

/** MTEXT content without its formatting codes; paragraphs become line breaks. */
function cleanMText(raw) {
  let gdt = false;
  const outer = [];
  return cleanText(bySpelling(String(raw ?? "")).replace(/\\$/, "").replace(MTEXT, (_, escaped, lineBreak, space, hex, stack, setting, other, caret, control, plain) => {
    if (plain) return (gdt && GDT[plain]) || plain;
    if (escaped || other) return escaped || other;
    if (lineBreak || caret === "J" || control === "\n") return "\n";
    if (caret === "I" || control === "\t") return "  ";
    if (space) return " ";
    if (hex !== undefined) return code(hex);
    // "+0.1^-0.2;", "1/2;" or "1#2;"
    if (stack !== undefined) return stacked(stack);
    if (/^f/i.test(setting)) gdt = /^.gdt/i.test(setting);
    if (control === "{") outer.push(gdt);
    if (control === "}") gdt = outer.pop() ?? false;
    return "";
  }).replace(/(\S)\x01/g, "$1 "));
}


// ---- Planes: a drawing is flat, but its parts may lie in planes of their own

const finite = (...values) => values.every(Number.isFinite);
const upper = (name) => String(name || "").toUpperCase();
const positive = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback);

const Z = { x: 0, y: 0, z: 1 };
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const scaled = ({ x, y, z = 0 }, by) => ({ x: x * by, y: y * by, z: z * by });
/** The direction with length 1; null when it has none. */
const unit = (direction) => {
  const { x, y, z = 0 } = direction ?? ORIGIN, length = Math.hypot(x, y, z);
  return length > 0 && Number.isFinite(length) ? { x: x / length, y: y / length, z: z / length } : null;
};

/** The axes of the plane that stands on an extrusion direction, by AutoCAD's rule; null for the plane that is seen as it is. */
const planeOf = (direction) => {
  const normal = unit(direction);
  if (!normal || (Math.abs(normal.x) < 1e-9 && Math.abs(normal.y) < 1e-9 && normal.z > 0)) return null;
  const isLevel = Math.abs(normal.x) < 1 / 64 && Math.abs(normal.y) < 1 / 64;
  const x = unit(isLevel ? { x: normal.z, y: 0, z: -normal.x } : { x: -normal.y, y: normal.x, z: 0 });
  return { x, y: cross(normal, x), normal };
};

// A view is a plane as it is seen from above: where its x axis, y axis, origin and normal go, two numbers each. null is the view
// of the world itself.

/** Where a direction in the view goes. */
const along = (m, { x, y, z = 0 }) => (m ? { x: m[0] * x + m[2] * y + m[6] * z, y: m[1] * x + m[3] * y + m[7] * z } : { x, y });
/** Where a point in the view goes. */
const seen = (m, point) => {
  const { x, y } = along(m, point);
  return m ? { x: x + m[4], y: y + m[5] } : { x, y };
};
/** The view of a plane that has these axes and origin inside another. */
const inside = (m, x, y, normal, origin) => {
  const place = seen(m, origin);
  const [u, v, n] = [x, y, normal].map((axis) => along(m, axis));
  return [u.x, u.y, v.x, v.y, place.x, place.y, n.x, n.y];
};
/** The view of the plane that an entity lies in. */
const withOcs = (m, { extrusionDirection, elevation = 0 }) => {
  const plane = planeOf(extrusionDirection);
  if (plane) return inside(m, plane.x, plane.y, plane.normal, scaled(plane.normal, elevation));
  return m && elevation ? [...m.slice(0, 4), m[4] + m[6] * elevation, m[5] + m[7] * elevation, m[6], m[7]] : m;
};
/** The view of a text's own plane, for texts that tell their place and direction in the world's coordinates. */
const withText = (m, { extrusionDirection, rotation = 0 }, origin, direction) => {
  const plane = planeOf(extrusionDirection) ?? { x: { x: 1, y: 0, z: 0 }, y: { x: 0, y: 1, z: 0 }, normal: Z };
  const [cos, sin] = [Math.cos(rotation), Math.sin(rotation)];
  const x = unit(direction) ?? { x: plane.x.x * cos + plane.y.x * sin, y: plane.x.y * cos + plane.y.y * sin, z: plane.x.z * cos + plane.y.z * sin };
  return inside(m, x, cross(plane.normal, x), plane.normal, origin);
};
/** The view of a block that stands at `origin`, turned and scaled, with its content moved by (dx, dy) before. */
const withBlock = (m, { basePoint: base = ORIGIN }, origin, { xScale, yScale, zScale, rotation }, dx = 0, dy = 0) => {
  const [sx, sy, sz] = [xScale, yScale, zScale].map((scale) => (Number.isFinite(scale) && scale) || 1);
  const [cos, sin] = [Math.cos(Number(rotation) || 0), Math.sin(Number(rotation) || 0)];
  // p' = origin + R * (S * (p - base) + d)
  const x = dx - sx * base.x, y = dy - sy * base.y;
  const place = { x: origin.x + cos * x - sin * y, y: origin.y + sin * x + cos * y, z: (origin.z || 0) - sz * (base.z || 0) };
  return inside(m, { x: cos * sx, y: sin * sx }, { x: -sin * sy, y: cos * sy }, scaled(Z, sz), place);
};

// ---- Curves

/** A sweep in (0, 2 pi]; nothing, or nearly all, means the full turn. */
const turnOf = (sweep) => {
  if (!(Math.abs(sweep) < TAU - 1e-9)) return TAU;
  const turn = sweep < 0 ? sweep + TAU : sweep;
  return turn > 1e-12 ? turn : TAU;
};

function nurbs(degree, knots, control, weights) {
  const n = control.length;
  const p = Math.max(1, Math.min(degree | 0, n - 1));
  if (n < 2 || knots.length < n + p + 1) return null;
  const out = [];
  const d = new Array((p + 1) * 3);
  const evaluate = (span, u) => {
    for (let j = 0; j <= p; j++) {
      const index = span - p + j;
      const w = weights && weights.length === n && weights[index] > 0 ? weights[index] : 1;
      d[j * 3] = control[index].x * w;
      d[j * 3 + 1] = control[index].y * w;
      d[j * 3 + 2] = w;
    }
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const i = span - p + j;
        const denominator = knots[i + p - r + 1] - knots[i];
        const alpha = denominator > 0 ? (u - knots[i]) / denominator : 0;
        for (let k = j * 3; k < j * 3 + 3; k++) d[k] = (1 - alpha) * d[k - 3] + alpha * d[k];
      }
    }
    const w = d[p * 3 + 2] || 1;
    out.push(d[p * 3] / w, d[p * 3 + 1] / w);
  };
  const steps = p === 1 ? 1 : 16;
  let end = -1;
  for (let span = p; span < n; span++) {
    const width = knots[span + 1] - knots[span];
    if (!(width > 0)) continue;
    for (let i = 0; i < steps; i++) evaluate(span, knots[span] + (width * i) / steps);
    end = span;
  }
  if (end < 0) return null;
  // The end of the last span, just inside it.
  evaluate(end, knots[end + 1] - (knots[end + 1] - knots[end]) * 1e-12);
  return out;
}

/** Second derivatives of the spline through `values` at `t` (tridiagonal system). */
function secondDerivatives(t, values, tangentStart, tangentEnd) {
  const n = t.length;
  const [a, b, c, r] = [0, 0, 0, 0].map(() => new Float64Array(n));
  const slope = (i) => (values[i + 1] - values[i]) / (t[i + 1] - t[i]);
  for (let i = 1; i < n - 1; i++) {
    a[i] = t[i] - t[i - 1];
    c[i] = t[i + 1] - t[i];
    b[i] = 2 * (a[i] + c[i]);
    r[i] = 6 * (slope(i) - slope(i - 1));
  }
  b[0] = b[n - 1] = 1;
  if (tangentStart !== undefined) {
    c[0] = t[1] - t[0];
    b[0] = 2 * c[0];
    r[0] = 6 * (slope(0) - tangentStart);
  }
  if (tangentEnd !== undefined) {
    a[n - 1] = t[n - 1] - t[n - 2];
    b[n - 1] = 2 * a[n - 1];
    r[n - 1] = 6 * (tangentEnd - slope(n - 2));
  }
  for (let i = 1; i < n; i++) {
    const w = a[i] / b[i - 1];
    b[i] -= w * c[i - 1];
    r[i] -= w * r[i - 1];
  }
  const second = new Float64Array(n);
  second[n - 1] = r[n - 1] / b[n - 1];
  for (let i = n - 2; i >= 0; i--) second[i] = (r[i] - c[i] * second[i + 1]) / b[i];
  return second;
}

/** A cubic curve through fit points (chord-length parameters, natural or given end tangents), as the view `m` shows it. */
function interpolate(fit, startTangent, endTangent, m) {
  const steps = fit.map((point, i) => (i ? Math.hypot(point.x - fit[i - 1].x, point.y - fit[i - 1].y, (point.z || 0) - (fit[i - 1].z || 0)) : 1));
  const points = fit.filter((_, i) => steps[i] > 0).map((point) => seen(m, point));
  const n = points.length;
  if (n < 2) return null;
  const t = [0];
  for (const step of steps.slice(1)) if (step > 0) t.push(t[t.length - 1] + step);
  const [start, end] = [startTangent, endTangent].map((tangent) => unit(tangent) && along(m, unit(tangent)));
  if (n === 2 && !start && !end) return [points[0].x, points[0].y, points[1].x, points[1].y];
  const [x, y] = ["x", "y"].map((axis) => {
    const values = points.map((point) => point[axis]);
    const second = secondDerivatives(t, values, start?.[axis], end?.[axis]);
    return (i, h, u, v) => (second[i] * v * v * v + second[i + 1] * u * u * u) / (6 * h) + (values[i] / h - (second[i] * h) / 6) * v + (values[i + 1] / h - (second[i + 1] * h) / 6) * u;
  });
  const out = [];
  for (let i = 0; i < n - 1; i++) {
    const h = t[i + 1] - t[i];
    for (let s = 0; s < 16; s++) {
      const u = (h * s) / 16;
      out.push(x(i, h, u, h - u), y(i, h, u, h - u));
    }
  }
  out.push(points[n - 1].x, points[n - 1].y);
  return t[n - 1] > 0 ? out : null;
}

/** Points along a spline, as the view `m` shows it. */
function splinePoints(entity, m = null) {
  const control = (entity.controlPoints ?? []).map((point) => ({ ...seen(m, point), weight: point.weight }));
  const fit = entity.fitPoints ?? [];
  if (control.length < 2) return fit.length < 2 ? null : interpolate(fit, entity.startTangent, entity.endTangent, m);
  const weights = entity.weights?.length ? entity.weights : control.map((point) => point.weight ?? 1);
  return nurbs(entity.degree || 3, entity.knots ?? [], control, weights) ?? control.flatMap((point) => [point.x, point.y]);
}

/** Points of the curve c + u cos t + v sin t, `density` for a whole turn. A full one leaves out the end, which is its start. */
function curvePoints(c, u, v, t0, sweep, density) {
  const pts = [];
  const steps = Math.max(8, Math.ceil((sweep / TAU) * density));
  for (let i = 0; i < (sweep === TAU ? steps : steps + 1); i++) {
    const cos = Math.cos(t0 + (sweep * i) / steps), sin = Math.sin(t0 + (sweep * i) / steps);
    pts.push(c.x + u.x * cos + v.x * sin, c.y + u.y * cos + v.y * sin);
  }
  return pts;
}

// Both stroked polylines and sampled hatch outlines use the same signed radius.
const bulgeArc = (a, b, bulge, chord) => {
  const sagitta = (bulge * chord) / 2;
  const radius = ((chord * chord) / 4 + sagitta * sagitta) / (2 * sagitta);
  const cx = (a.x + b.x) / 2 - ((b.y - a.y) / chord) * (radius - sagitta);
  const cy = (a.y + b.y) / 2 + ((b.x - a.x) / chord) * (radius - sagitta);
  return { cx, cy, radius: Math.abs(radius), start: Math.atan2(a.y - cy, a.x - cx) };
};

/** Points along a polyline's segment without its end, each with the direction to the left of it: [x, y, left x, left y]. */
const alongSegment = (a, b, bulge) => {
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(chord > 0)) return [[a.x, a.y, 0, 0]];
  if (!bulge || Math.abs(bulge) < 1e-7) return [[a.x, a.y, (a.y - b.y) / chord, (b.x - a.x) / chord]];
  const { cx, cy, radius, start } = bulgeArc(a, b, bulge, chord);
  const sweep = 4 * Math.atan(bulge), side = -Math.sign(bulge);
  const steps = Math.max(2, Math.ceil((Math.abs(sweep) / TAU) * 64));
  return Array.from({ length: steps }, (_, i) => {
    const cos = Math.cos(start + (sweep * i) / steps), sin = Math.sin(start + (sweep * i) / steps);
    return [...(i ? [cx + radius * cos, cy + radius * sin] : [a.x, a.y]), side * cos, side * sin];
  });
};

/** The outline of each segment of a polyline with a width. Neighbours with the same width meet in a mitre. */
function bandRings(vertices, closed, width) {
  const n = vertices.length;
  const parts = Array.from({ length: closed ? n : n - 1 }, (_, i) => {
    const a = vertices[i], b = vertices[(i + 1) % n], bulge = Number(a.bulge) || 0;
    // Seen from the other end the left is the right.
    const [[, , x, y]] = alongSegment(b, a, -bulge);
    const points = [...alongSegment(a, b, bulge), [b.x, b.y, -x, -y]];
    const [from, to] = [a.startWidth ?? width, a.endWidth ?? width].map((value) => (value > 0 ? value / 2 : 0));
    return { points, from, to, isLong: a.x !== b.x || a.y !== b.y };
  }).filter(({ isLong, from, to }) => isLong && from + to > 0);
  return parts.map(({ points, from, to }, i) => {
    /** The way to the corner that this end shares with the segment next to it, for half a width of 1. */
    const corner = (end, next, half, other) => {
      const dot = next ? end[2] * next[2] + end[3] * next[3] : 0;
      const isJoint = next && end[0] === next[0] && end[1] === next[1] && half === other && dot > -0.5;
      return isJoint ? [(end[2] + next[2]) / (1 + dot), (end[3] + next[3]) / (1 + dot)] : [end[2], end[3]];
    };
    const at = (step) => parts[(i + step + parts.length) % parts.length], [before, after] = [at(-1), at(1)];
    const lefts = points.map(([, , x, y]) => [x, y]), last = points.length - 1;
    lefts[0] = corner(points[0], before.points.at(-1), from, before.to);
    lefts[last] = corner(points[last], after.points[0], to, after.from);
    const side = (sign) => points.map(([x, y], j) => {
      const half = sign * (from + ((to - from) * j) / last);
      return [x + lefts[j][0] * half, y + lefts[j][1] * half];
    });
    return [...side(1), ...side(-1).reverse()].flat();
  });
}

function hatchRing(boundary) {
  if (Array.isArray(boundary.vertices)) {
    return boundary.vertices.flatMap((vertex, i, all) =>
      alongSegment(vertex, all[(i + 1) % all.length], i === all.length - 1 && boundary.isClosed === false ? 0 : Number(vertex.bulge) || 0).flatMap(([x, y]) => [x, y]));
  }
  const ring = [];
  for (const edge of boundary.edges ?? []) {
    const { type, start, end, center } = edge;
    if (type === 1 && start && end) ring.push(start.x, start.y, end.x, end.y);
    else if (type === 4) for (const value of splinePoints(edge) ?? []) ring.push(value);
    else if (center && (type === 2 || (type === 3 && end))) {
      // A circular arc is an ellipse whose axes are both its radius.
      const major = type === 2 ? { x: edge.radius, y: 0 } : end;
      const ratio = (type === 2 ? 1 : Number(edge.lengthOfMinorAxis) || 1) * (edge.isCCW === false ? -1 : 1);
      ring.push(...curvePoints(center, major, { x: -major.y * ratio, y: major.x * ratio }, edge.startAngle, turnOf(edge.endAngle - edge.startAngle), 64));
    }
  }
  return ring;
}

// ---- Sizes as text

const plain = (text) => (text.includes(".") ? text.replace(/\.?0+$/, "") : text);
/** An angle as the style writes it. */
const angleText = (degrees, { DIMAUNIT: unit, DIMADEC: own, DIMDEC: digits = 2, DIMAZIN: zeros }) => {
  // Below 0 it has the digits of a length.
  const known = own >= 0 ? own : own < 0 ? digits : undefined, write = (number) => { const text = number.toFixed(known ?? 2); return known === undefined || zeros & 2 ? plain(text) : text; };
  if (unit === 1 && known > 0) {
    // Minutes, from 3 on seconds as well, and from 5 on parts of these.
    const parts = known < 3 ? 1 : 2, decimals = Math.max(0, known - 4), whole = +(degrees * 60 ** parts).toFixed(decimals), minutes = Math.floor(parts > 1 ? whole / 60 : whole);
    return `${Math.floor(minutes / 60)}°${minutes % 60}'${parts > 1 ? `${(whole - minutes * 60).toFixed(decimals)}"` : ""}`;
  }
  return unit === 2 ? `${write(degrees / 0.9)}g` : unit === 3 ? `${write((degrees * Math.PI) / 180)}r` : `${write(degrees)}°`;
};
/** The measured size as the style writes it, on a layout or not. A wrong number of digits or a forgotten scale would be another size. */
const measurement = (entity, type, length, style, isLayout) => {
  const { DIMLFAC: scale, DIMRND: step, DIMDEC: digits, DIMZIN: zeros, DIMPOST: post, DIMTOL: hasTolerance, DIMLIM: hasLimits, DIMTP: over = 0, DIMTM: under = 0, DIMTDEC: fine = 4 } = style;
  // Only a place on an axis can be 0. Otherwise the file does not know the size, as a DWG from before 2000, and the points tell it.
  // Nor is a size below 0 one: some programs write -1 for what they have not measured.
  let value = Number(entity.measurement > 0 || (type === 6 && entity.measurement === 0) ? entity.measurement : length);
  if (!Number.isFinite(value)) return "";
  const isAngle = (type === 2 || type === 5) && entity.type !== "ARC_DIMENSION", unit = isAngle ? "°" : "";
  if (isAngle) value *= 180 / Math.PI;
  // Below 0 the scale is for layouts only.
  else if (scale > 0 || (scale < 0 && isLayout)) value *= Math.abs(scale);
  if (step > 0 && !isAngle) value = Math.round(value / step) * step;
  const write = (number) => { if (isAngle) return angleText(number, style); const text = number.toFixed(digits >= 0 && digits <= 8 ? digits : 4); return zeros === undefined || zeros & 8 ? plain(text) : text; };
  const exact = (number, most = 8) => plain((number || 0).toFixed(most)) + unit, signed = (number) => (number > 0 ? "+" : "") + exact(number);
  const limit = (number) => exact(number, Math.min(8, Math.max(digits || 0, fine)));
  const size = (type === 3 ? "Ø" : type === 4 ? "R" : "") + (hasLimits ? `${limit(value + over)}/${limit(value - under)}` : write(value))
    + (!hasTolerance || hasLimits ? "" : over === under ? ` ±${exact(over)}` : ` ${signed(over)}/${signed(-under)}`);
  if (isAngle) return size;
  const around = cleanMText(post).replace("[]", "");
  return around.includes("<>") ? around.replace("<>", () => size) : size + around;
};

// ---- The scene: growing arrays of primitives

/** Arrays of one kind of primitive in file order: its own, then what every primitive has. */
const kind = (...own) => Object.fromEntries([...own, "Color", "Layer", "Host", "Lt"].map((name) => [name, []]));

function flatten(db) {
  const scene = {
    line: kind("Geom"),
    arc: kind("Geom"),
    path: kind("Pts", "Start", "Flags"),
    fill: kind("Pts", "RingStart", "Start", "Flags"),
    text: kind("Geom", "Align"),
    point: kind("Geom"),
  };
  const strings = [];
  const skipped = {};
  const skip = (reason) => {
    skipped[reason] = (skipped[reason] || 0) + 1;
  };
  if (db.isCut) skip("Truncated end of file");
  const entries = (table) => (db.tables?.[table]?.entries ?? []).filter((entry) => typeof entry?.name === "string");
  let primitives = 0;
  let visits = 0;
  let truncated = false;

  // ---- layers, blocks and styles
  const layers = [];
  const layerByName = new Map();
  const ltypes = new Map(entries("LTYPE").map((entry) => [upper(entry.name), lineTypeClassFromPattern(entry) ?? lineTypeClassFromName(entry.name)]));
  const lineTypeClass = (name) => ltypes.get(upper(name)) ?? lineTypeClassFromName(name);
  const addLayer = (name, entry) => {
    const key = String(name).toUpperCase();
    const known = layerByName.get(key);
    if (known !== undefined) return known;
    if (layers.length >= 65535) return 0;
    let color = FOREGROUND | 0xffffff;
    // An index of 1..255 is the colour; without one, a true colour.
    const aci = Number(entry?.colorIndex);
    if (aci >= 1 && aci <= 255) color = aciColor(aci);
    else if (typeof entry?.color === "number") color = entry.color & 0xffffff;
    layerByName.set(key, layers.length);
    return layers.push({ name: String(name), color, off: !!entry?.off, frozen: !!entry?.frozen, lt: entry ? lineTypeClass(entry.lineType) : LT_CONTINUOUS, count: 0 }) - 1;
  };
  for (const entry of entries("LAYER")) addLayer(entry.name, entry);

  const blocks = new Map();
  for (const block of entries("BLOCK_RECORD")) {
    for (const key of [upper(block.name), `#${block.handle}`]) if (!blocks.has(key) || block.entities?.length) blocks.set(key, block);
  }
  /** The block that an entity shows: a DWG has it at hand, a DXF tells its name or, in a balloon, its handle. */
  const blockOf = ({ block, name, blockHandle }) => block ?? blocks.get(blockHandle ? `#${blockHandle}` : upper(name));
  const dimStyles = new Map(entries("DIMSTYLE").map((entry) => [upper(entry.name), entry]));
  const dimStyle = (name, own) => {
    const entry = { ...dimStyles.get(upper(name)) ?? dimStyles.values().next().value, ...own };
    const scale = positive(entry.DIMSCALE, 1);
    return { text: positive(entry.DIMTXT, 2.5) * scale, arrow: positive(entry.DIMASZ, 2.5) * scale, entry };
  };

  const FREE = { m: null, inBlock: false, layer: 0, color: FOREGROUND | 0xffffff, lt: LT_CONTINUOUS, host: -1, skipPoints: false };
  /** Colour, layer and line type of an entity in its context. */
  const styleOf = (entity, ctx) => {
    let layer = addLayer(entity.layer ?? "0", null);
    // Inside a block, layer 0 means the layer of the block reference.
    if (ctx.inBlock && layers[layer].name === "0") layer = ctx.layer;
    const { colorIndex: index } = entity;
    let color = layers[layer].color;
    if (typeof entity.color === "number") color = entity.color & 0xffffff;
    else if (index === 0) color = ctx.color;
    else if (typeof index === "number" && Math.abs(index) <= 255) color = aciColor(index);
    const name = upper(entity.lineType);
    const lt = !name || name === "BYLAYER" ? layers[layer].lt : name === "BYBLOCK" ? ctx.lt : lineTypeClass(name);
    const host = ctx.host >= 0 ? ctx.host : layer;
    return { color, layer, host, lt, visible: !layers[layer].off && !layers[layer].frozen && !layers[host].frozen };
  };

  // ---- extents: of what shows at the start, and of everything
  let visibleBox = [Infinity, Infinity, -Infinity, -Infinity];
  let allBox = [...visibleBox];
  const extend = (box, x, y) => {
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  };
  const grow = (style, x, y) => {
    if (!finite(x, y)) return;
    extend(allBox, x, y);
    if (style.visible) extend(visibleBox, x, y);
  };

  // ---- emitters. Points and sizes are those of the entity, in the view `m`.
  const add = (arrays, style) => {
    arrays.Color.push(style.color);
    arrays.Layer.push(style.layer);
    arrays.Host.push(style.host);
    arrays.Lt.push(style.lt);
    layers[style.layer].count++;
    if (++primitives > MAX_PRIMITIVES) truncated = true;
  };

  const emitLine = (m, style, from, to) => {
    const a = seen(m, from), b = seen(m, to);
    if (!finite(a.x, a.y, b.x, b.y)) return;
    scene.line.Geom.push(a.x, a.y, b.x, b.y);
    grow(style, a.x, a.y);
    grow(style, b.x, b.y);
    add(scene.line, style);
  };
  const emitChain = (m, style, pts) => {
    for (let i = 0; i + 1 < pts.length; i++) emitLine(m, style, pts[i], pts[i + 1]);
  };

  /** Adds flat x and y pairs to a list of points. */
  const appendPoints = (out, pts, m, style) => {
    for (let i = 0; i + 1 < pts.length; i += 2) {
      let { x, y } = seen(m, { x: pts[i], y: pts[i + 1] });
      // A broken vertex repeats its predecessor.
      if (!finite(x, y)) [x, y] = out.length ? out.slice(-2) : [0, 0];
      out.push(x, y);
      grow(style, x, y);
    }
  };

  const emitPath = (m, style, pts, closed) => {
    if (pts.length < 4) return;
    if (pts.length === 4 && !closed) return emitLine(m, style, { x: pts[0], y: pts[1] }, { x: pts[2], y: pts[3] });
    scene.path.Start.push(scene.path.Pts.length / 2);
    appendPoints(scene.path.Pts, pts, m, style);
    scene.path.Flags.push(closed ? 1 : 0);
    add(scene.path, style);
  };

  /** The curve c + u cos t + v sin t from t0 on to t1: an arc where it is seen as one, otherwise points. */
  const emitCurve = (m, style, c, u, v, t0, t1) => {
    const { x, y } = seen(m, c), major = along(m, u), minor = along(m, v);
    const r = Math.hypot(major.x, major.y), size = Math.max(r, Math.hypot(minor.x, minor.y));
    if (!finite(x, y, size, t0, t1) || !(size > 0)) return;
    const sweep = turnOf(t1 - t0);
    // Seen from behind it goes the other way around.
    const way = major.x * minor.y < major.y * minor.x ? -1 : 1;
    if (Math.hypot(minor.x + way * major.y, minor.y - way * major.x) > 1e-9 * size) {
      return emitPath(null, style, curvePoints({ x, y }, major, minor, t0, sweep, 180), sweep === TAU);
    }
    const turn = Math.atan2(major.y, major.x);
    let a0 = (way > 0 ? turn + t0 : turn - t0 - sweep) % TAU;
    if (a0 < 0) a0 += TAU;
    scene.arc.Geom.push(x, y, r, a0, a0 + sweep);
    // Bounding box: the ends and the quadrant points inside the sweep.
    const reach = (angle) => grow(style, x + r * Math.cos(angle), y + r * Math.sin(angle));
    reach(a0);
    reach(a0 + sweep);
    for (let q = Math.ceil(a0 / (Math.PI / 2)); q * (Math.PI / 2) < a0 + sweep; q++) reach((q * Math.PI) / 2);
    add(scene.arc, style);
  };
  const emitArc = (m, style, center, r, a0, a1) => {
    if (r > 0) emitCurve(m, style, { x: center.x, y: center.y }, { x: r, y: 0 }, { x: 0, y: r }, a0, a1);
  };

  const emitBulge = (m, style, a, b, bulge) => {
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (!(chord > 0)) return;
    if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-7) return emitLine(m, style, a, b);
    const { cx, cy, radius, start } = bulgeArc(a, b, bulge, chord);
    const end = Math.atan2(b.y - cy, b.x - cx);
    emitArc(m, style, { x: cx, y: cy }, radius, bulge > 0 ? start : end, bulge > 0 ? end : start);
  };

  const emitFill = (m, style, rings, flags = 0) => {
    const { fill } = scene;
    const start = fill.RingStart.length;
    for (const ring of rings) {
      if (ring.length < 6) continue;
      fill.RingStart.push(fill.Pts.length / 2);
      appendPoints(fill.Pts, ring, m, style);
    }
    if (fill.RingStart.length === start) return;
    fill.Start.push(start);
    fill.Flags.push(flags);
    add(fill, style);
  };

  /**
   * Text anchored at (x, y). `horizontal`: 0 left, 1 centre, 2 right. `vertical`: 0 baseline,
   * 1 bottom, 2 middle, 3 top. `fit`: 1 stretch to `width`, 2 scale to `width`; otherwise
   * `width` is where lines wrap (0: never). `backward` and `upsideDown` mirror it at its anchor.
   */
  const emitText = (m, style, text, anchor, height, { rotation = 0, widthFactor = 1, horizontal = 0, vertical = 0, width = 0, fit = 0, spacing = 1, backward, upsideDown }) => {
    const [cos, sin] = [Math.cos(rotation), Math.sin(rotation)];
    const right = along(m, scaled({ x: cos, y: sin }, backward ? -1 : 1)), up = along(m, scaled({ x: -sin, y: cos }, upsideDown ? -1 : 1));
    const { x, y } = seen(m, { x: anchor.x, y: anchor.y }), stretch = Math.hypot(right.x, right.y);
    const area = right.x * up.y - right.y * up.x, mirrored = area < 0, rise = Math.abs(area) / stretch;
    // One that stands upright is seen from its edge.
    if (!text?.trim() || !finite(x, y, height, rise) || !(height > 0) || !(rise > 1e-9 * stretch)) return;
    const [size, factor, limit] = [height * rise, positive(widthFactor * (stretch / rise), 1), positive(width * stretch, 0)];
    scene.text.Geom.push(x, y, size, Math.atan2(right.y, right.x), factor, limit, positive(spacing, 1));
    scene.text.Align.push((horizontal & 3) | ((vertical & 3) << 2) | ((fit & 3) << 4) | (mirrored ? MIRRORED : 0));
    strings.push(text);
    // A rough box, so that fitting the view does not cut the text off.
    const wrap = !fit && limit > 0 ? limit : Infinity;
    let longest = 0;
    let rows = 0;
    for (const line of text.split("\n")) {
      let units = 0;
      for (let i = 0; i < line.length; i++) units += line.charCodeAt(i) > 0x2e80 ? 1.1 : 0.62;
      const length = units * size * factor;
      longest = Math.max(longest, length);
      rows += Math.max(1, Math.ceil(length / wrap));
    }
    const boxWidth = fit ? limit : Math.min(wrap, longest);
    const boxHeight = size * (1 + (rows - 1) * 1.67);
    const left = [0, -boxWidth / 2, -boxWidth][horizontal] ?? 0;
    const bottom = vertical === 3 ? -boxHeight : vertical === 2 ? -boxHeight / 2 : rows > 1 ? -boxHeight + size : 0;
    for (const u of [left / stretch, (left + boxWidth) / stretch]) {
      for (const v of [bottom / rise, (bottom + boxHeight) / rise]) grow(style, x + u * right.x + v * up.x, y + u * right.y + v * up.y);
    }
    add(scene.text, style);
  };

  const emitPoint = (m, style, point) => {
    const { x, y } = seen(m, point);
    if (!finite(x, y)) return;
    scene.point.Geom.push(x, y);
    grow(style, x, y);
    add(scene.point, style);
  };

  // ---- shapes shared by several entity types
  const drawArrow = (m, style, tip, from, size) => {
    const [a, b] = [seen(m, tip), seen(m, from)], way = unit({ x: b.x - a.x, y: b.y - a.y });
    if (!way || !(size > 0)) return;
    const [x, y, half] = [a.x + way.x * size, a.y + way.y * size, size / 6];
    emitFill(null, style, [[a.x, a.y, x - way.y * half, y + way.x * half, x + way.y * half, y - way.x * half]]);
  };
  /** A leader line, straight or as a curve, whose arrow head is at most half its first segment. */
  const drawLeader = (m, style, pts, arrow, isSpline = false) => {
    if (isSpline && pts.length > 2) {
      const way = (a, b) => ({ x: b.x - a.x, y: b.y - a.y, z: (b.z || 0) - (a.z || 0) });
      emitPath(null, style, interpolate(pts, way(...pts), way(...pts.slice(-2)), m) ?? [], false);
    } else emitChain(m, style, pts);
    if (arrow && pts.length > 1) drawArrow(m, style, pts[0], pts[1], Math.min(arrow, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) / 2));
  };

  const drawText = (m, style, base) => {
    const text = (base.hasLines ? cleanMText : cleanText)(base.text);
    const horizontal = Number(base.halign) || 0;
    const vertical = Number(base.valign) || 0;
    const start = base.startPoint ?? ORIGIN;
    const end = base.endPoint ?? ORIGIN;
    const hasEnd = base.hasAlignPoint;
    const height = Number(base.textHeight) || 0;
    const [backward, upsideDown] = [2, 4].map((flag) => (base.generation & flag) !== 0);
    const options = { rotation: Number(base.rotation) || 0, widthFactor: Number(base.xScale) || 1, backward, upsideDown };
    const width = Math.hypot(end.x - start.x, end.y - start.y);
    if ((horizontal === 3 || horizontal === 5) && vertical === 0 && hasEnd && width > 0) {
      // Aligned or fit between the two points.
      emitText(m, style, text, backward ? end : start, height, { ...options, rotation: Math.atan2(end.y - start.y, end.x - start.x), width, fit: horizontal === 5 ? 1 : 2 });
    } else if ((horizontal === 0 && vertical === 0) || !hasEnd) emitText(m, style, text, start, height, options);
    else if (horizontal === 4 && vertical === 0) emitText(m, style, text, end, height, { ...options, horizontal: 1, vertical: 2 });
    else emitText(m, style, text, end, height, { ...options, horizontal: horizontal > 2 ? 0 : horizontal, vertical });
  };

  const drawPolyline = (m, style, vertices, { closed, width, isCurved = true }) => {
    const n = vertices.length;
    if (n === 1) return emitPoint(m, style, vertices[0]);
    // The band of one with a dashed line would hide the dashes.
    if (style.lt === LT_CONTINUOUS && (width > 0 || vertices.some(({ startWidth, endWidth }) => startWidth > 0 || endWidth > 0))) {
      emitFill(m, style, bandRings(vertices, closed, width), OVERLAPPING);
    }
    for (let i = 0; i < (closed ? n : n - 1); i++) emitBulge(m, style, vertices[i], vertices[(i + 1) % n], isCurved ? Number(vertices[i].bulge) || 0 : 0);
  };

  /** For what belongs to an entity with this style and lies in the view `m`: what a block consists of, or its attributes. */
  const within = (ctx, style, m, skipPoints = false) => {
    const host = ctx.host >= 0 && (layers[ctx.host].frozen || !layers[style.layer].frozen) ? ctx.host : style.layer;
    return { m, inBlock: true, layer: style.layer, color: style.color, lt: style.lt, host, skipPoints };
  };
  /** The blocks being drawn: a broken file can have one that contains itself. */
  const open = new Set();
  /** Draws a block's entities; false when there are none. */
  const drawBlock = (block, ctx, style, m, skipPoints = false) => {
    if (!block?.entities?.length) {
      if (block?.xref) skip(`External reference (${block.xref.split(/[\\/]/).at(-1)})`);
      return false;
    }
    if (open.has(block)) return skip("INSERT (self-referencing)"), true;
    const child = within(ctx, style, m, skipPoints);
    open.add(block);
    for (const inner of block.entities) {
      if (truncated) break;
      drawEntity(inner, child);
    }
    open.delete(block);
    return true;
  };
  const moved = (m, point) => (point && (point.x || point.y) ? inside(m, { x: 1, y: 0 }, { x: 0, y: 1 }, Z, point) : m);

  const attribute = (entity, ctx) => {
    if (Number(entity.flags) & 1 || typeof entity.text !== "object" || !entity.text) return;
    drawText(withOcs(ctx.m, entity), styleOf(entity, ctx), entity.text);
  };
  const solid = (entity, ctx) => {
    const { corner1: a, corner2: b, corner3: c, corner4: d = c } = entity;
    // The third and fourth corners are stored crosswise.
    const ring = [a.x, a.y, b.x, b.y, d.x, d.y];
    if (c.x !== d.x || c.y !== d.y) ring.push(c.x, c.y);
    emitFill(withOcs(ctx.m, entity), styleOf(entity, ctx), [ring]);
  };
  const spline = (entity, ctx) => {
    const pts = splinePoints(entity, ctx.m);
    if (!pts) return skip("SPLINE (no points)");
    emitPath(null, styleOf(entity, ctx), pts, false);
  };
  const rays = [];
  const ray = ({ type, firstPoint, unitDirection, ...entity }, ctx) => {
    if (firstPoint && unitDirection) rays.push({ type, origin: seen(ctx.m, firstPoint), direction: along(ctx.m, unitDirection), style: styleOf(entity, ctx) });
  };
  /** Lines from each of `points` to the next, back to the first when it goes `around`. */
  const mesh = (m, style, points, around) => emitChain(m, style, around ? [...points, points[0]] : points);
  const nothing = () => undefined;

  // ---- entities
  const draw = {
    LINE(entity, ctx) {
      const [a, b] = [entity.startPoint, entity.endPoint].map((point) => seen(ctx.m, point));
      if (a.x === b.x && a.y === b.y) emitPoint(null, styleOf(entity, ctx), a);
      else emitLine(null, styleOf(entity, ctx), a, b);
    },
    CIRCLE(entity, ctx) {
      emitArc(withOcs(ctx.m, entity), styleOf(entity, ctx), entity.center, entity.radius, 0, TAU);
    },
    ARC(entity, ctx) {
      emitArc(withOcs(ctx.m, entity), styleOf(entity, ctx), entity.center, entity.radius, entity.startAngle, entity.endAngle);
    },
    LWPOLYLINE(entity, ctx) {
      drawPolyline(withOcs(ctx.m, entity), styleOf(entity, ctx), entity.vertices ?? [], entity);
    },
    POLYLINE2D(entity, ctx) {
      // Spline-fit and curve-fit polylines keep their frame's control points; those are not drawn. The height is that of the whole.
      const vertices = (entity.vertices ?? []).filter((vertex) => !(vertex.flag & 16)).map((vertex) => ({ ...vertex, z: 0 }));
      drawPolyline(withOcs(ctx.m, entity), styleOf(entity, ctx), vertices, { closed: (entity.flag & 1) !== 0, width: entity.width });
    },
    POLYLINE3D(entity, ctx) {
      const style = styleOf(entity, ctx);
      const flag = Number(entity.flag) || 0;
      const all = entity.vertices ?? [];
      if (!(flag & 64)) return drawPolyline(ctx.m, style, all.filter((vertex) => !(vertex.flag & 16)), { closed: (flag & 1) !== 0, isCurved: false });
      // Polyface mesh: corner vertices, then faces that index them.
      const corners = all.filter((vertex) => vertex.flag & 128 && vertex.flag & 64);
      for (const face of all) {
        if (!(face.flag & 128) || face.flag & 64) continue;
        const indices = [face.polyfaceIndex0, face.polyfaceIndex1, face.polyfaceIndex2, face.polyfaceIndex3].filter(Boolean);
        indices.forEach((index, i) => {
          const a = corners[index - 1];
          const b = corners[Math.abs(indices[(i + 1) % indices.length]) - 1];
          if (a && b && indices.length > 1) emitLine(ctx.m, style, a, b);
        });
      }
    },
    POLYMESH(entity, ctx) {
      const style = styleOf(entity, ctx);
      const flag = Number(entity.flag) || 0;
      // A smoothed one has more points than its frame, which is not drawn.
      const points = (entity.vertices ?? []).filter((vertex) => !(vertex.flag & 16));
      const [rows, columns] = flag & 4 ? entity.density : entity.size;
      if (!(rows * columns > 1) || points.length < rows * columns) return skip("POLYMESH");
      for (let row = 0; row < rows; row++) mesh(ctx.m, style, points.slice(row * columns, (row + 1) * columns), flag & 32);
      for (let column = 0; column < columns; column++) mesh(ctx.m, style, points.slice(0, rows * columns).filter((_, i) => i % columns === column), flag & 1);
    },
    ELLIPSE(entity, ctx) {
      const { center, majorAxisEndPoint: major, startAngle, endAngle } = entity;
      const minor = scaled(cross(unit(entity.extrusionDirection) ?? Z, { z: 0, ...major }), Number(entity.axisRatio) || 1);
      emitCurve(ctx.m, styleOf(entity, ctx), center, major, minor, Number(startAngle) || 0, Number.isFinite(endAngle) ? endAngle : TAU);
    },
    SPLINE: spline,
    HELIX: spline,
    POINT(entity, ctx) {
      if (!ctx.skipPoints) emitPoint(ctx.m, styleOf(entity, ctx), entity.position);
    },
    SOLID: solid,
    TRACE: solid,
    "3DFACE"(entity, ctx) {
      // In a 2D view a face shows its edges; the flag hides some of them.
      const style = styleOf(entity, ctx);
      const corners = [entity.corner1, entity.corner2, entity.corner3, entity.corner4].map((point) => seen(ctx.m, point));
      corners.forEach((a, i) => {
        const b = corners[(i + 1) % 4];
        if (!(entity.flag & (1 << i)) && (a.x !== b.x || a.y !== b.y)) emitLine(null, style, a, b);
      });
    },
    TEXT(entity, ctx) {
      drawText(withOcs(ctx.m, entity), styleOf(entity, ctx), entity);
    },
    ATTRIB: attribute,
    ATTDEF(entity, ctx) {
      // In a block only constant attributes show (the others arrive as ATTRIB of the insert);
      // loose in model space the tag shows.
      if (ctx.inBlock ? !(entity.flags & 2) : !entity.text) return;
      attribute(ctx.inBlock ? entity : { ...entity, text: { ...entity.text, text: entity.tag || entity.text.text } }, ctx);
    },
    MTEXT(entity, ctx) {
      const attachment = Math.min(9, Math.max(1, Number(entity.attachmentPoint) || 1));
      const m = withText(ctx.m, entity, entity.insertionPoint ?? ORIGIN, entity.direction);
      emitText(m, styleOf(entity, ctx), cleanMText(entity.text), ORIGIN, Number(entity.textHeight) || 0, {
        horizontal: (attachment - 1) % 3, vertical: 4 - Math.ceil(attachment / 3), width: Number(entity.rectWidth) || 0, spacing: Number(entity.lineSpacing) || 1,
      });
    },
    INSERT(entity, ctx) {
      const style = styleOf(entity, ctx);
      const block = blockOf(entity);
      const { x = 0, y = 0 } = entity.insertionPoint ?? ORIGIN;
      const outer = withOcs(ctx.m, entity);
      const [columns, rows] = [entity.columnCount, entity.rowCount].map((count) => Math.max(1, Math.min(10000, count | 0 || 1)));
      // Attributes have their own positions even when the block definition was lost.
      if (!block) skip("INSERT (missing block)");
      else for (let i = 0; i < rows * columns; i++) {
        const [dx, dy] = [(i % columns) * (Number(entity.columnSpacing) || 0), Math.floor(i / columns) * (Number(entity.rowSpacing) || 0)];
        if (truncated || !drawBlock(block, ctx, style, withBlock(outer, block, { x, y }, entity, dx, dy))) break;
      }
      for (const item of entity.attribs ?? []) if (item && item.isVisible !== false) attribute(item, within(ctx, style, ctx.m));
    },
    DIMENSION(entity, ctx) {
      const { m } = ctx;
      const style = styleOf(entity, ctx);
      // Definition points in the picture are for editing, not part of it.
      if (drawBlock(blockOf(entity), ctx, style, moved(m, entity.insertionPoint), true)) return;
      // No picture of the dimension in the file: its lines from the definition points, and the text.
      const sizes = dimStyle(entity.styleName, entity.ownStyle);
      const type = (Number(entity.dimensionType) || 0) & 7;
      const { subDefinitionPoint1: p1, subDefinitionPoint2: p2, definitionPoint: def, centerPoint } = entity;
      // The place of the text and the angle lie in the plane of the dimension.
      const plane = withOcs(null, { extrusionDirection: entity.extrusionDirection });
      let rotation = 0, length;
      if (type < 2 && p1 && p2 && def) {
        const turn = Number(entity.rotationAngle) || 0, way = type === 0 ? along(plane, { x: Math.cos(turn), y: Math.sin(turn) }) : { x: p2.x - p1.x, y: p2.y - p1.y };
        rotation = Math.atan2(way.y, way.x);
        const ux = Math.cos(rotation);
        const uy = Math.sin(rotation);
        // The dimension line runs through `def` along (ux, uy); the first point is dropped onto it.
        const reach = (p1.x - def.x) * ux + (p1.y - def.y) * uy;
        const foot = { x: def.x + ux * reach, y: def.y + uy * reach };
        length = Math.abs((p2.x - p1.x) * ux + (p2.y - p1.y) * uy);
        emitChain(m, style, [p1, foot]);
        emitChain(m, style, [p2, def]);
        emitChain(m, style, [foot, def]);
        drawArrow(m, style, foot, def, sizes.arrow);
        drawArrow(m, style, def, foot, sizes.arrow);
        if (rotation > Math.PI / 2 + 1e-9 || rotation <= -Math.PI / 2 + 1e-9) rotation += Math.PI;
      } else if ((type === 3 || type === 4) && def && centerPoint) {
        emitChain(m, style, [def, centerPoint]);
        length = Math.hypot(def.x - centerPoint.x, def.y - centerPoint.y);
      }
      const custom = cleanMText(entity.text);
      const measured = measurement(entity, type, length, sizes.entry, db.isLayout);
      if (!measured && (!custom.trim() || custom.includes("<>")) && custom !== " ") skip("DIMENSION (no value)");
      // An angle or an ordinate: no lines, only the number.
      else if (length === undefined) skip("DIMENSION (text only)");
      const text = custom.trim() ? custom.replace(/<>/g, () => measured) : custom === " " ? "" : measured;
      if (entity.textPoint) emitText(m, style, text, seen(plane, entity.textPoint), sizes.text, { rotation: rotation + (Number(entity.textRotation) || 0), horizontal: 1, vertical: 2 });
    },
    LEADER(entity, ctx) {
      const points = [...entity.vertices ?? []], { arrow } = dimStyle(entity.styleName), [a, b] = points.slice(-2);
      // To a note a steep line ends with a level piece, as long as an arrow. A DXF has it among the points, a DWG has not.
      if (entity.hasNote && b && !entity.isSpline && Math.abs(b.y - a.y) > Math.abs(b.x - a.x) * STEEP) points.splice(-1, 0, { ...b, x: b.x - Math.sign(b.x - a.x) * arrow });
      drawLeader(ctx.m, styleOf(entity, ctx), points, entity.isArrowheadEnabled !== false && arrow, entity.isSpline);
    },
    MULTILEADER(entity, ctx) {
      const { m } = ctx;
      const style = styleOf(entity, ctx);
      for (const section of entity.leaderSections ?? []) {
        const { lastLeaderLinePoint: end, doglegVector: dogleg } = section;
        for (const line of section.leaderLines ?? []) drawLeader(m, style, [...(line.vertices ?? []), ...(end ? [end] : [])], positive(entity.arrowheadSize, dimStyle("").arrow), entity.isSpline);
        const length = Number(section.doglegLength) || 0;
        if (end && dogleg && length > 0) emitChain(m, style, [end, { x: end.x + dogleg.x * length, y: end.y + dogleg.y * length }]);
      }
      const { textAnchor, balloon } = entity;
      if (textAnchor) {
        const place = withText(m, { rotation: entity.textRotation }, textAnchor, entity.textDirection);
        emitText(place, style, cleanMText(entity.textContent), ORIGIN, Number(entity.textHeight) || dimStyle("").text, {
          // Of a leader that comes from the right the text ends there: 1 left, 2 centre, 3 right.
          horizontal: Math.max(0, Math.min(2, (Number(entity.textAlignment) || 1) - 1)), vertical: 3, width: Number(entity.textWidth) || 0,
        });
      }
      const block = balloon && blockOf(balloon);
      if (!block) return balloon && skip("MULTILEADER (missing block)");
      const place = withBlock(withText(m, { extrusionDirection: balloon.extrusionDirection }, balloon.origin), block, ORIGIN, balloon);
      drawBlock(block, ctx, style, place);
      for (const { definition, text } of entity.labels) {
        const item = block.entities?.find(({ type, handle }) => type === "ATTDEF" && handle === definition);
        if (item) attribute({ ...item, text: { ...item.text, text } }, within(ctx, style, place));
      }
    },
    MLINE(entity, ctx) {
      const style = styleOf(entity, ctx);
      const vertices = entity.vertices ?? [];
      const elements = Number(entity.numberOfLines) || 0;
      if (vertices.length < 2 || !elements) return skip("MLINE");
      for (let element = 0; element < elements; element++) {
        const pts = vertices.map(({ vertex, miterDirection: way, lines }) => {
          const offset = Number(lines?.[element]?.segmentParams?.[0]) || 0;
          return { x: vertex.x + way.x * offset, y: vertex.y + way.y * offset, z: (vertex.z || 0) + (way.z || 0) * offset };
        });
        drawPolyline(ctx.m, style, pts, { closed: (Number(entity.flags) & 2) !== 0 });
      }
    },
    HATCH(entity, ctx) {
      const rings = (entity.boundaryPaths ?? []).map(hatchRing).filter((ring) => ring.length >= 6);
      if (!rings.length) return skip("HATCH (no boundary)");
      emitFill(withOcs(ctx.m, entity), styleOf(entity, ctx), rings, entity.solidFill ? 0 : PATTERN);
    },
    TOLERANCE(entity, ctx) {
      const m = withText(ctx.m, entity, entity.insertionPoint ?? ORIGIN, entity.xAxisDirection);
      emitText(m, styleOf(entity, ctx), cleanMText(entity.text).replace(/\n/g, " / "), ORIGIN, dimStyle(entity.styleName).text, { vertical: 2 });
    },
    ACAD_TABLE(entity, ctx) {
      if (!drawBlock(blockOf(entity), ctx, styleOf(entity, ctx), moved(ctx.m, entity.startPoint))) skip("ACAD_TABLE");
    },
    XLINE: ray,
    RAY: ray,
    SEQEND: nothing,
    VERTEX: nothing,
    BLOCK: nothing,
    ENDBLK: nothing,
    // A window of a layout.
    VIEWPORT: nothing,
  };
  draw.ARC_DIMENSION = draw.LARGE_RADIAL_DIMENSION = draw.DIMENSION;
  const drawEntity = (entity, ctx) => {
    if (++visits > MAX_VISITS) truncated = true;
    if (typeof entity?.type !== "string") return;
    if (entity.isVisible === false) return skip("Hidden object");
    if (!Object.hasOwn(draw, entity.type)) return skip(entity.type);
    try {
      draw[entity.type](entity, ctx);
    } catch {
      skip(`${entity.type} (read failed)`);
    }
  };

  for (const entity of db.modelSpace) {
    if (truncated) break;
    drawEntity(entity, FREE);
  }

  // Construction lines have no end: they are cut to a frame around everything else, and count for
  // the extents only when there is nothing else.
  const boxes = [visibleBox, allBox];
  const frame = visibleBox[0] <= visibleBox[2] ? visibleBox : allBox;
  const empty = !(frame[0] <= frame[2]);
  if (!empty) [visibleBox, allBox] = [[...visibleBox], [...allBox]];
  for (const { type, origin, direction, style } of rays) {
    if (!(Math.hypot(direction.x, direction.y) > 0)) continue;
    // Liang-Barsky clipping of the line origin + t * direction.
    let t0 = type === "RAY" ? 0 : -Infinity;
    let t1 = Infinity;
    ["x", "y"].forEach((axis, i) => {
      const margin = empty ? 100 : (frame[i + 2] - frame[i]) * 0.05 + 1e-9;
      const low = (empty ? origin[axis] : frame[i]) - margin - origin[axis];
      const high = (empty ? origin[axis] : frame[i + 2]) + margin - origin[axis];
      const d = direction[axis];
      if (d === 0) {
        if (low > 0 || high < 0) t1 = -Infinity;
        return;
      }
      t0 = Math.max(t0, (d > 0 ? low : high) / d);
      t1 = Math.min(t1, (d > 0 ? high : low) / d);
    });
    if (!(t1 > t0) || !finite(t0, t1)) continue;
    const [from, to] = [t0, t1].map((t) => ({ x: origin.x + direction.x * t, y: origin.y + direction.y * t }));
    emitLine(null, style, from, to);
  }

  return { scene, strings, layers, skipped, truncated, visibleBox: boxes[0], allBox: boxes[1] };
}

module.exports = { flatten };
