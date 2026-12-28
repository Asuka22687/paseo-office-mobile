// DXF reader for dwg-convert.cjs: DXF in, as text or binary, the same database shape LibreDWG gives.
"use strict";

const { isUtf8 } = require("node:buffer");
const { tr } = require("./words.cjs");

const TAU = Math.PI * 2;
const RAD = Math.PI / 180;

/** A problem with the file itself; its message is shown to the user as is. */
class UserError extends Error {}

const CODE_PAGES = {
  874: "windows-874", 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", DOS932: "shift_jis",
  KSC5601: "euc-kr", JOHAB: "euc-kr", BIG5: "big5", GB2312: "gbk",
};

/** The encoding a drawing's `$DWGCODEPAGE` names, Korean by default. */
function pageOf(named) {
  named = named?.trim().toUpperCase().replace(/^ANSI_/, "");
  return CODE_PAGES[named] ?? (/^125[0-8]$/.test(named) ? `windows-${named}` : "euc-kr");
}

/** Letters outside its code page that a drawing spells out: `\U+C678`, or by the bytes of another code page as in `\M+3BFDC`. */
const PAGES = { 1: "shift_jis", 2: "big5", 3: "euc-kr", 5: "gbk" };
const bySpelling = (text) => text.replace(/\\M\+(\d)([0-9A-Fa-f]{4})/g, (_, page, hex) => PAGES[page] ? new TextDecoder(PAGES[page]).decode(Buffer.from(hex, "hex")).replace(/\0/g, "") : "");
const spelledOut = (text) => (text.includes("\\") ? bySpelling(text).replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))) : text);

/** DXF text: UTF-8 when it is valid UTF-8, otherwise the drawing's code page. */
function decodeDxfBytes(bytes) {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 65536)).toString("latin1");
  const version = /\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(AC\d{4})/i.exec(head)?.[1];
  const page = pageOf(/\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n\s*([^\r\n]+)/i.exec(head)?.[1]);
  for (const label of ["utf-8", page, "euc-kr", "windows-1252"]) {
    try {
      const text = new TextDecoder(label, { fatal: label === "utf-8" }).decode(bytes);
      // Pre-2007 CP949 drawings whose only Korean words happen to be valid 2-byte UTF-8 (e.g. "홀", "홈") decode into U+0180..U+07FF.
      if (label === "utf-8" && page === "euc-kr" && (!version || version < "AC1021")
        && /[\u0180-\u07ff]/.test(text) && !/[\uac00-\ud7a3\u3131-\u318e\u4e00-\u9fff]/.test(text)) {
        const local = new TextDecoder(page).decode(bytes);
        if (/[\uac00-\ud7a3]/.test(local)) return local;
      }
      return text;
    } catch {
      // Not UTF-8, or this Node build lacks the encoding; try the next. A letter cut in half does not make the others noise.
      if (label !== "utf-8") continue;
      const text = new TextDecoder().decode(bytes), count = (letters) => text.match(letters)?.length ?? 0;
      if (count(/\ufffd/g) < count(/[\uac00-\ud7a3]/g)) return text;
    }
  }
}

/** Reads group code and value pairs one at a time. */
class DxfCursor {
  constructor(text) {
    if (text.indexOf("\n") < 0) text = text.replace(/\r/g, "\n");
    Object.assign(this, { text, at: 0, code: -1, value: "", done: false });
  }
  next() {
    const text = this.text;
    while (this.at < text.length) {
      let start = this.at;
      let end = text.indexOf("\n", start);
      if (end < 0) end = text.length;
      // Decode the short numeric group code in place. Keep parseInt semantics for
      // unusual input (signed values, non-ASCII leading whitespace, broken pairs).
      let pos = start;
      while (pos < end && (text.charCodeAt(pos) === 32 || text.charCodeAt(pos) === 9)) pos++;
      let code = 0;
      const first = pos;
      for (; pos < end; pos++) {
        const digit = text.charCodeAt(pos) - 48;
        if (digit < 0 || digit > 9) break;
        code = code * 10 + digit;
      }
      if (pos === first) code = Number.parseInt(text.slice(start, end), 10);
      start = end + 1;
      end = text.indexOf("\n", start);
      if (end < 0) end = text.length;
      this.at = end + 1;
      if (Number.isNaN(code)) continue;
      if (end > start && text.charCodeAt(end - 1) === 13) end--;
      this.code = code;
      this.value = text.slice(start, end);
      return true;
    }
    this.done = true;
    return false;
  }
}

const READERS = { f64: [8, "readDoubleLE"], i64: [8, "readBigInt64LE"], i32: [4, "readInt32LE"], i16: [2, "readInt16LE"], i8: [1, "readInt8"] };
/** What the value of a group is in a binary DXF, by the last code of each range. */
const KINDS = [
  [9, "text"], [59, "f64"], [79, "i16"], [89, null], [99, "i32"], [109, "text"], [149, "f64"], [159, null], [169, "i64"], [179, "i16"], [209, null], [239, "f64"],
  [269, null], [289, "i16"], [299, "i8"], [309, "text"], [319, "bytes"], [369, "text"], [389, "i16"], [399, "text"], [409, "i16"], [419, "text"], [429, "i32"], [439, "text"],
  [459, "i32"], [469, "f64"], [481, "text"], [998, null], [1003, "text"], [1004, "bytes"], [1009, "text"], [1059, "f64"], [1070, "i16"], [1071, "i32"],
];
const kindOf = Array.from({ length: 1072 }, (_, code) => KINDS.find(([last]) => code <= last)[1]);

/** The same pairs in a binary DXF, where a number follows its code as bytes and a text ends with a zero. */
class BinaryCursor {
  constructor(bytes) {
    this.bytes = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
    const head = this.bytes.toString("latin1", 0, 65536), start = 22;
    // Before release 13 a code took one byte, or three that begin with 255. The first is that of a SECTION, or 999.
    const short = this.bytes[start] === 255 || (this.bytes[start] === 0 && this.bytes[start + 1] !== 0);
    const version = /\$ACADVER\0\x01\0?(AC\d{4})/.exec(head)?.[1], page = new TextDecoder(pageOf(/\$DWGCODEPAGE\0\x03\0?([^\0]+)/.exec(head)?.[1]));
    // From 2007 on all is UTF-8. A file that does not tell its version may be, too.
    const decode = (part) => (version >= "AC1021" || (!version && isUtf8(part)) ? part.toString() : page.decode(part));
    Object.assign(this, { at: start, short, decode, code: -1, value: "", done: false });
  }
  next() {
    const { bytes } = this, wide = !this.short || bytes[this.at] === 255;
    let at = this.at + (wide && this.short ? 1 : 0);
    const end = () => { this.done = true; return false; };
    if (at + 2 > bytes.length) return end();
    const code = wide ? bytes.readInt16LE(at) : bytes[at];
    at += wide ? 2 : 1;
    const kind = kindOf[code];
    if (!kind) throw new Error(`group ${code}`);
    if (kind === "text") {
      const stop = bytes.indexOf(0, at);
      if (stop < 0) return end();
      const plain = bytes.latin1Slice(at, stop);
      this.value = /[\x80-\xff]/.test(plain) ? this.decode(bytes.subarray(at, stop)) : plain;
      at = stop + 1;
    } else if (kind === "bytes") {
      if (at >= bytes.length || at + 1 + bytes[at] > bytes.length) return end();
      this.value = "";
      at += 1 + bytes[at];
    } else {
      const [size, read] = READERS[kind];
      if (at + size > bytes.length) return end();
      this.value = String(bytes[read](at));
      at += size;
    }
    Object.assign(this, { at, code });
    return true;
  }
}

/** The names of the blocks that hold the layouts. */
const PAPER = /^\*PAPER_SPACE/i;

const int = (value) => Number.parseInt(value, 10);
/** A number as a Fortran program writes it: 1.5D+03. */
const FORTRAN = /^\s*[-+]?[\d.]+d/i;
const num = (value) => {
  const parsed = Number.parseFloat(FORTRAN.test(value) ? value.replace(/d/i, "e") : value);
  return Number.isFinite(parsed) ? parsed : 0;
};
/** The last item, or a throwaway object for values that arrive before the first item. */
const last = (list) => list[list.length - 1] ?? {};

/** What a dimension style, or a dimension for itself, says about arrows and numbers, by group. */
const DIM = { 3: "DIMPOST", 40: "DIMSCALE", 41: "DIMASZ", 45: "DIMRND", 47: "DIMTP", 48: "DIMTM", 71: "DIMTOL", 72: "DIMLIM", 78: "DIMZIN",
  79: "DIMAZIN", 140: "DIMTXT", 144: "DIMLFAC", 179: "DIMADEC", 271: "DIMDEC", 272: "DIMTDEC", 275: "DIMAUNIT" };

/** What a dimension says differently from its style, from its extended data: pairs of a group and its value after a mark. */
function ownStyle(data) {
  const own = {};
  for (let i = data.findIndex(([code, value]) => code === 1000 && value.trim() === "DSTYLE") + 2; i > 1 && data[i]?.[0] === 1070; i += 2) {
    const key = DIM[data[i][1]];
    if (key) own[key] = data[i + 1]?.[1];
  }
  return own;
}

/** Reads the text of a DXF, or the bytes of a binary one. */
function parseDxf(source) {
  const cursor = typeof source === "string" ? new DxfCursor(source) : new BinaryCursor(source);
  /** The name of the current group 0; null on any other group. */
  const markOf = () => (cursor.code === 0 ? cursor.value.trim().toUpperCase() : null);
  const tables = { LAYER: { entries: [] }, LTYPE: { entries: [] }, BLOCK_RECORD: { entries: [] }, DIMSTYLE: { entries: [] } };
  const db = { header: {}, tables, entities: [] };

  // The pairs of one entity, up to the next group 0; the cursor ends on that group.
  const codes = [], values = [];
  let own = true;
  const collect = () => {
    codes.length = 0;
    values.length = 0;
    // Group 101 starts an embedded object (the columns of an MTEXT, the lines of an attribute), which reuses the entity's own groups.
    own = true;
    while (cursor.next() && cursor.code !== 0) {
      if (cursor.code === 101) own = false;
      if (!own) continue;
      codes.push(cursor.code);
      values.push(cursor.value);
    }
  };
  const has = (code) => codes.includes(code);
  /** The first value of a group. */
  const string = (code, fallback = "") => values[codes.indexOf(code)] ?? fallback;
  const name = (code) => spelledOut(string(code).trim());
  const first = (code, fallback = 0) => {
    const i = codes.indexOf(code);
    return i < 0 ? fallback : num(values[i]);
  };
  const angle = (code) => first(code) * RAD;
  const point = (x) => ({ x: first(x), y: first(x + 10), z: first(x + 20) });
  const all = (code) => values.filter((_, i) => codes[i] === code).map(num);
  /** Every point of a repeated point group, in order, with what `others` say about it by their groups. */
  const points = (x, others = {}) => {
    const list = [], names = { [x + 10]: "y", [x + 20]: "z", ...others };
    for (let i = 0; i < codes.length; i++) {
      if (codes[i] === x) list.push({ x: num(values[i]), y: 0, z: 0 });
      else if (names[codes[i]]) last(list)[names[codes[i]]] = num(values[i]);
    }
    return list;
  };

  const common = (type) => {
    const entity = { type, layer: "0", colorIndex: 256, lineType: "", isVisible: true };
    let normal;
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      const value = values[i];
      if (code === 5) entity.handle = value.trim();
      else if (code === 8) entity.layer = spelledOut(value.trim());
      else if (code === 6) entity.lineType = spelledOut(value.trim());
      else if (code === 62) entity.colorIndex = int(value);
      else if (code === 420) entity.color = int(value) & 0xffffff;
      else if (code === 60) entity.isVisible = int(value) === 0;
      // The height of what lies in a plane.
      else if (code === 30 || code === 38) entity.elevation ||= num(value);
      else if (code === 67) entity.isInPaperSpace = int(value) === 1;
      else if (code === 210 || code === 220 || code === 230) {
        (normal ??= { x: 0, y: 0, z: 1 })["xyz"[code / 10 - 21]] = num(value);
        entity.extrusionDirection = normal;
      }
    }
    return entity;
  };

  const textBase = (verticalCode) => ({
    text: string(1), startPoint: point(10), endPoint: point(11), hasAlignPoint: has(11),
    textHeight: first(40, 2.5), rotation: angle(50), xScale: first(41, 1) || 1, generation: first(71), halign: first(72), valign: first(verticalCode),
  });

  const hatch = () => {
    const n = codes.length;
    const boundaryPaths = [];
    let i = 0;
    /** Moves to a group and returns its value; the end of the entity when there is none. */
    const seek = (code) => {
      while (i < n && codes[i] !== code) i++;
      return i < n ? num(values[i++]) : 0;
    };
    /** Hands the pairs from here on to `take` until it returns false. */
    const each = (take) => {
      while (i < n && take(codes[i], num(values[i])) !== false) i++;
    };
    const solid = codes.lastIndexOf(70, codes.includes(91) ? codes.indexOf(91) : n);
    const pathCount = seek(91);
    const polyline = () => {
      const boundary = { isClosed: true, vertices: [] };
      each((code, value) => {
        if (code === 73) boundary.isClosed = value !== 0;
        else if (code === 10) boundary.vertices.push({ x: value, y: 0, bulge: 0 });
        else if (code === 20 && boundary.vertices.length) last(boundary.vertices).y = value;
        else if (code === 42 && boundary.vertices.length) last(boundary.vertices).bulge = value;
        else return code === 72 || code === 93;
      });
      return boundary;
    };
    const curve = (type) => {
      // Groups 10/20 describe the line start or the center of either arc.
      const origin = { x: 0, y: 0 };
      const edge = type === 1 ? { type, start: origin } : { type, center: origin, isCCW: true };
      if (type !== 2) edge.end = { x: 0, y: 0 };
      each((code, value) => {
        if (code === 72 || code === 97 || code === 92 || code === 75) return false;
        if (code === 10) origin.x = value;
        else if (code === 20) origin.y = value;
        else if (code === 11 && edge.end) edge.end.x = value;
        else if (code === 21 && edge.end) edge.end.y = value;
        else if (type === 1) return;
        else if (code === 40) edge[type === 2 ? "radius" : "lengthOfMinorAxis"] = value;
        else if (code === 50) edge.startAngle = value * RAD;
        else if (code === 51) edge.endAngle = value * RAD;
        else if (code === 73) edge.isCCW = value !== 0;
      });
      return edge;
    };
    const spline = () => {
      const edge = { type: 4, degree: 3, knots: [], controlPoints: [], fitPoints: [] };
      each((code, value) => {
        if (code === 94) edge.degree = value;
        else if (code === 40) edge.knots.push(value);
        else if (code === 10) edge.controlPoints.push({ x: value, y: 0 });
        else if (code === 20 && edge.controlPoints.length) last(edge.controlPoints).y = value;
        else if (code === 42 && edge.controlPoints.length) last(edge.controlPoints).weight = value;
        else if (code === 11) edge.fitPoints.push({ x: value, y: 0 });
        else if (code === 21 && edge.fitPoints.length) last(edge.fitPoints).y = value;
        // Group 97 counts the fit points, or the path's source objects when no edge, tangent, fit point or source count follows.
        // Splines use 73 and 74 for flags, so stop only at their own end.
        else return code === 97 ? [11, 12, 13, 72, 97].includes(codes[i + 1]) : [73, 74, 95, 96, 12, 22, 13, 23].includes(code);
      });
      return edge;
    };
    for (let p = 0; p < pathCount && i < n; p++) {
      const start = i;
      const flag = seek(92);
      if (i >= n && codes.indexOf(92, start) < 0) break;
      if (flag & 2) boundaryPaths.push(polyline());
      else {
        const edges = [];
        for (let left = codes[i] === 93 ? num(values[i++]) : 0; left > 0 && codes[i] === 72; left--) {
          const type = num(values[i++]);
          if (![1, 2, 3, 4].includes(type)) break;
          edges.push(type === 4 ? spline() : curve(type));
        }
        boundaryPaths.push({ edges });
      }
      // Source boundary objects.
      if (codes[i] === 97) for (i++; codes[i] === 330;) i++;
    }
    return { solidFill: solid >= 0 && num(values[solid]) ? 1 : 0, boundaryPaths };
  };

  const multiLeader = () => {
    const entity = { type: "MULTILEADER", isSpline: false, leaderSections: [], labels: [] };
    const balloon = { origin: { x: 0, y: 0, z: 0 }, extrusionDirection: { x: 0, y: 0, z: 0 } };
    const balloonPart = { 341: [balloon, "blockHandle"], 46: [balloon, "rotation"], 16: [balloon, "xScale"], 26: [balloon, "yScale"], 36: [balloon, "zScale"] };
    ["x", "y", "z"].forEach((axis, i) => {
      balloonPart[14 + i * 10] = [balloon.extrusionDirection, axis];
      balloonPart[15 + i * 10] = [balloon.origin, axis];
    });
    let section = null;
    let leaderLine = null;
    let depth = 0;
    const set = (target, key, axis, value) => {
      (target[key] ??= { x: key === "textDirection" ? 1 : 0, y: 0 })[axis] = value;
    };
    codes.forEach((code, i) => {
      const text = values[i].trim();
      const value = num(values[i]);
      if (/^(CONTEXT_DATA|LEADER|LEADER_LINE)\{$/.test(text)) {
        depth++;
        if (text === "LEADER{") entity.leaderSections.push((section = { leaderLines: [] }));
        else if (text === "LEADER_LINE{" && section) section.leaderLines.push((leaderLine = { vertices: [] }));
      } else if (code >= 300 && code <= 309 && text === "}") {
        depth--;
        if (leaderLine) leaderLine = null;
        else section = null;
      } else if (depth === 0) {
        if (code === 170) entity.isSpline = value === 2;
        else if (code === 42) entity.arrowheadSize = value;
        else if (code === 330) entity.labels.push({ definition: text, text: "" });
        else if (code === 302) last(entity.labels).text = values[i];
      } else if (leaderLine) {
        if (code === 10) leaderLine.vertices.push({ x: value, y: 0 });
        else if (code === 20) last(leaderLine.vertices).y = value;
      } else if (section) {
        if (code === 10 || code === 20) set(section, "lastLeaderLinePoint", code === 10 ? "x" : "y", value);
        else if (code === 11 || code === 21) set(section, "doglegVector", code === 11 ? "x" : "y", value);
        else if (code === 40) section.doglegLength = value;
      } else if (code === 304) entity.textContent = values[i];
      else if (code === 12 || code === 22) set(entity, "textAnchor", code === 12 ? "x" : "y", value);
      else if (code === 13 || code === 23) set(entity, "textDirection", code === 13 ? "x" : "y", value);
      else if (code === 41) entity.textHeight ??= value;
      else if (code === 42) entity.textRotation ??= value;
      else if (code === 43) entity.textWidth ??= value;
      else if (code === 171) entity.textAlignment ??= value;
      else if (code === 296 && value) entity.balloon = balloon;
      else if (balloonPart[code]) balloonPart[code][0][balloonPart[code][1]] = code === 341 ? text : value;
    });
    return entity;
  };

  const multiLine = () => {
    const vertices = [];
    codes.forEach((code, i) => {
      const value = num(values[i]);
      const { vertex = {}, miterDirection = {}, lines = [] } = last(vertices);
      if (code === 11) vertices.push({ vertex: { x: value, y: 0, z: 0 }, miterDirection: { x: 0, y: 0, z: 0 }, lines: [] });
      else if (code === 21) vertex.y = value;
      else if (code === 31) vertex.z = value;
      else if (code === 13) miterDirection.x = value;
      else if (code === 23) miterDirection.y = value;
      else if (code === 33) miterDirection.z = value;
      else if (code === 74) lines.push({ segmentParams: [] });
      else if (code === 41) last(lines).segmentParams?.push(value);
    });
    return { numberOfLines: first(73), flags: first(71), vertices };
  };

  const dimension = () => ({
    ownStyle: ownStyle(codes.map((code, i) => [code, code === 1000 ? values[i] : num(values[i])])), name: name(2), styleName: name(3), text: string(1), dimensionType: first(70), measurement: has(42) ? first(42) : undefined,
    definitionPoint: point(10), textPoint: point(11), insertionPoint: point(12), subDefinitionPoint1: point(13), subDefinitionPoint2: point(14),
    centerPoint: point(15), rotationAngle: angle(50), textRotation: angle(53),
  });
  const circle = () => ({ center: point(10), radius: first(40) });
  const corners = () => ({ corner1: point(10), corner2: point(11), corner3: point(12), corner4: point(has(13) ? 13 : 12), flag: first(70) });
  const attribute = () => {
    const text = { ...textBase(74), hasLines: !own }, part = codes.findIndex((code, i) => code === 100 && values[i].trim().startsWith("AcDbAttribute"));
    // From 2018 on its own part says in the same group, 71, whether it has lines.
    if (part >= 0 && codes.indexOf(71) > part) text.generation = 0;
    return { text, tag: name(2), flags: first(70) };
  };
  const ray = () => ({ firstPoint: point(10), unitDirection: point(11) });
  // Splines carry their normal in 210, which is not an OCS for their points.
  const spline = () => ({
    extrusionDirection: undefined, degree: first(71, 3), knots: all(40), weights: all(41), controlPoints: points(10), fitPoints: points(11),
    startTangent: point(12), endTangent: point(13),
  });
  /** The fields of each entity type besides the common ones. Other types only count as skipped. */
  const fields = {
    LINE: () => ({ startPoint: point(10), endPoint: point(11) }),
    POINT: () => ({ position: point(10) }),
    CIRCLE: circle,
    ARC: () => ({ ...circle(), startAngle: angle(50), endAngle: angle(51) }),
    ELLIPSE: () => ({ center: point(10), majorAxisEndPoint: point(11), axisRatio: first(40, 1), startAngle: first(41), endAngle: first(42, TAU) }),
    LWPOLYLINE: () => ({ closed: (first(70) & 1) !== 0, width: first(43), vertices: points(10, { 40: "startWidth", 41: "endWidth", 42: "bulge" }) }),
    TEXT: () => textBase(73),
    ATTRIB: attribute,
    ATTDEF: attribute,
    MTEXT: () => ({
      text: values.filter((_, i) => codes[i] === 3).join("") + string(1), insertionPoint: point(10), textHeight: first(40, 2.5), rectWidth: first(41),
      attachmentPoint: first(71, 1), lineSpacing: first(44, 1), rotation: angle(50), direction: point(11),
    }),
    INSERT: () => ({
      name: name(2), insertionPoint: point(10), xScale: first(41, 1), yScale: first(42, 1), zScale: first(43, 1), rotation: angle(50),
      columnCount: first(70, 1) || 1, rowCount: first(71, 1) || 1, columnSpacing: first(44), rowSpacing: first(45),
      attribs: [], attribsFollow: first(66) === 1,
    }),
    DIMENSION: dimension,
    // From release 2018 on it says 8, which is that of a straight one without its flag.
    ARC_DIMENSION: () => ({ ...dimension(), dimensionType: 5 }),
    LARGE_RADIAL_DIMENSION: () => ({ ...dimension(), dimensionType: 4 }),
    LEADER: () => ({ styleName: name(3), isArrowheadEnabled: first(71, 1) !== 0, isSpline: first(72) === 1, vertices: points(10) }),
    SOLID: corners,
    TRACE: corners,
    "3DFACE": corners,
    SPLINE: spline,
    HELIX: () => {
      // What makes it a helix follows its curve, in the same groups.
      codes.length = Math.max(codes.findIndex((code, i) => code === 100 && values[i].trim() === "AcDbHelix"), 0) || codes.length;
      return spline();
    },
    XLINE: ray,
    RAY: ray,
    HATCH: hatch,
    MLINE: multiLine,
    MLEADER: multiLeader,
    MULTILEADER: multiLeader,
    TOLERANCE: () => ({ insertionPoint: point(10), text: string(1), styleName: name(3), xAxisDirection: has(11) ? point(11) : { x: 1, y: 0 } }),
    ACAD_TABLE: () => ({ name: name(2), startPoint: point(10) }),
    POLYLINE: () => {
      const flag = first(70);
      const type = flag & 16 ? "POLYMESH" : flag & (8 | 64) ? "POLYLINE3D" : "POLYLINE2D";
      return { flag, type, width: first(40), size: [first(71), first(72)], density: [first(73), first(74)], vertices: [] };
    },
  };

  /** Moves to the next group 0 and returns its name; null at the end of the section or file. */
  const nextMark = () => {
    while (!cursor.done && cursor.code !== 0) cursor.next();
    const mark = markOf();
    return cursor.done || mark === "ENDSEC" || mark === "EOF" ? null : mark;
  };

  /** Puts entities together that own others (POLYLINE with VERTEX, INSERT with ATTRIB). */
  const readEntities = (target) => {
    let owner = null;
    for (let type; (type = nextMark()) && type !== "ENDBLK";) {
      collect();
      // A file cut short ends in the middle of this one, and maybe of a number.
      if (cursor.done) return;
      if (type === "VERTEX") {
        const widths = owner?.type === "POLYLINE2D" && { startWidth: first(40, owner.width), endWidth: first(41, owner.width) };
        owner?.vertices?.push({ ...point(10), ...widths, bulge: first(42), flag: first(70), polyfaceIndex0: first(71), polyfaceIndex1: first(72), polyfaceIndex2: first(73), polyfaceIndex3: first(74) });
        continue;
      }
      if (type === "SEQEND") {
        owner = null;
        continue;
      }
      const entity = Object.assign(common(type), fields[type]?.());
      if (type === "ATTRIB" && owner?.attribs) {
        owner.attribs.push(entity);
        continue;
      }
      owner = type === "POLYLINE" || entity.attribsFollow ? entity : null;
      target.push(entity);
    }
  };

  const sections = {
    HEADER() {
      let variable = null;
      while (cursor.next() && cursor.code !== 0) {
        const { code, value } = cursor;
        if (code === 9) variable = value.trim().replace(/^\$/, "");
        else if (variable) db.header[variable] ??= code >= 10 && code < 60 ? num(value) : code >= 60 && code < 100 ? int(value) : value.trim();
      }
    },
    TABLES() {
      for (let type; (type = nextMark());) {
        collect();
        if (!has(2)) continue;
        if (type === "LAYER") {
          const colorIndex = int(string(62, "7")) || 7;
          // A true colour next to an index is the colour that shows.
          tables.LAYER.entries.push({
            name: name(2), ...(has(420) ? { color: int(string(420)) & 0xffffff } : { colorIndex: Math.abs(colorIndex) }),
            off: colorIndex < 0, frozen: (first(70) & 1) !== 0, lineType: name(6),
          });
        } else if (type === "LTYPE") tables.LTYPE.entries.push({ name: name(2), pattern: all(49).map((elementLength) => ({ elementLength })) });
        else if (type === "DIMSTYLE") {
          // AutoCAD leaves out sizes that have its default; it always writes the header, unlike other programs.
          const size = db.header.DIMASZ === undefined ? 2.5 : 0.18;
          const said = Object.entries(DIM).filter(([code]) => has(+code)).map(([code, key]) => [key, key === "DIMPOST" ? string(+code) : first(+code)]);
          const digits = db.header.DIMADEC === undefined ? undefined : 0;
          tables.DIMSTYLE.entries.push({ DIMSCALE: 1, DIMASZ: size, DIMTXT: size, DIMADEC: digits, ...Object.fromEntries(said), name: name(2) });
        }
      }
    },
    BLOCKS() {
      for (let type; (type = nextMark());) {
        collect();
        if (type !== "BLOCK") continue;
        // A balloon tells its block by the handle of what owns this. In an external reference only a file is named.
        const block = { name: name(2), handle: (values[codes.lastIndexOf(330)] ?? "").trim(), xref: first(70) & 4 ? name(1) || name(2) : "", basePoint: point(10), entities: [] };
        readEntities(block.entities);
        tables.BLOCK_RECORD.entries.push(block);
      }
    },
    ENTITIES() {
      readEntities(db.entities);
    },
  };
  let sawSection = false;
  cursor.next();
  while (!cursor.done && markOf() !== "EOF") {
    const section = markOf() === "SECTION";
    if (!cursor.next()) break;
    if (!section) continue;
    sawSection = true;
    const read = sections[cursor.value.trim().toUpperCase()];
    if (!read) continue;
    if (read !== sections.HEADER) cursor.next();
    read();
    db.isCut = cursor.done;
  }
  if (!sawSection) throw new UserError(tr("Not a DXF file or corrupted (missing SECTION)."));
  db.layout = db.entities.filter((entity) => entity.isInPaperSpace);
  // Those that were not open last are blocks.
  db.otherLayouts = tables.BLOCK_RECORD.entries.filter((block) => PAPER.test(block.name)).map((block) => block.entities);
  db.modelSpace = db.entities = db.entities.filter((entity) => !entity.isInPaperSpace);
  return db;
}

module.exports = { DxfCursor, PAPER, UserError, bySpelling, decodeDxfBytes, ownStyle, pageOf, parseDxf, spelledOut };
