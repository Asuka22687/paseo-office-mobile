// DWG reader for dwg-convert.cjs: LibreDWG (WebAssembly) reads the file, and this gives the same database shape as dxf.cjs.
//
// LibreDWG keeps a drawing as C structs. Its own converter asks for each field of each entity through a slow call; here
// they are read where they are, in the library's memory. It tells itself how far into a struct a field is, except for
// what all entities have in common (COMMON).
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { PAPER, ownStyle, pageOf, spelledOut } = require("./dxf.cjs");

/** Places in `Dwg_Object_Entity`, which every entity begins with a pointer to. The test with a DWG checks them. */
const COMMON = { color: 48, lineTypeKind: 96, invisible: 104, oldFlags: 107, layer: 164, lineType: 168 };
const LINE_TYPES = ["BYLAYER", "BYBLOCK", "CONTINUOUS"];
/** Before release 13 a reference is the place of an entry in its table, which stands here in `Dwg_Object_Ref`. */
const PLACE = 40;
/** For a line type these places mean that of the block. */
const BY_BLOCK = [0x7ffe, -1];
/** Without this flag such an entity has the colour of its layer, and none of its own. */
const HAS_COLOR = 1;
/** A colour is an index. From 2004 on this may be further on in it: 0xC2RRGGBB, a true colour, or 0xC30000II, an index. */
const COLOR_RGB = 8, TRUE_COLOR = 0xc2, INDEXED = 0xc3;
/** LibreDWG's numbers for releases. */
const [R13, R2000, R2007] = [20, 24, 34];
/** Code pages by LibreDWG's numbers, as `$DWGCODEPAGE` calls them. */
const PAGES = { 22: "932", 24: "950", 25: "949", 26: "JOHAB", 28: "1250", 29: "1251", 30: "1252", 31: "GB2312", 32: "1253", 33: "1254", 34: "1255",
  35: "1256", 36: "1257", 37: "874", 38: "932", 39: "936", 40: "949", 41: "950", 42: "JOHAB", 44: "1258" };
const ENTITY = 0;
/** The table of blocks. */
const HEADER = "BLOCK_HEADER";
/** Types that belong to another entity: attributes and vertices, then the ends of a block or a list. */
const OWNED = [2, 10, 11, 12, 13, 14], INNER = new Set([...OWNED, 4, 5, 6]);
/** Before release 13 what was deleted stays in the file, with this added to its type. */
const DELETED = 128;
/** Where an object was in the file stands here in `Dwg_Object`, and in such a file the place of what was added later. */
const ADDRESS = 4, EXTRAS = 0x24;
/** What a leader says when nothing stands at its end. */
const NO_NOTE = 3;
/** The number of the first type that a drawing defines itself. */
const FIRST_CLASS = 500;
/** Errors of LibreDWG from here on mean that the file could not be read; those below are about some detail. */
const CRITICAL = 128;

let engine;
/** LibreDWG's code, compiled once: that takes longer than most drawings. Its functions are compiled further as they are first used. */
const prepare = () => engine ??= Promise.all([
  import("@mlightcad/libredwg-web"),
  WebAssembly.compile(fs.readFileSync(path.join(path.dirname(require.resolve("@mlightcad/libredwg-web")), "../wasm/libredwg-web.wasm"))),
]).catch((error) => { engine = undefined; throw error; });

/** The library with a memory of its own, for one drawing. */
async function start() {
  const [{ createModule }, compiled] = await prepare();
  // What it reports about a file on the way.
  const quiet = () => undefined;
  let memory;
  const lib = await createModule({
    print: quiet, printErr: quiet,
    instantiateWasm(imports, done) {
      WebAssembly.instantiate(compiled, imports).then((instance) => {
        memory = instance.exports.memory;
        done(instance, compiled);
      });
    },
  });
  return { lib, memory };
}

/** The database of a DWG, or of a DXF that dxf.cjs cannot read; null when LibreDWG cannot read it either. */
async function readWithLibreDwg(bytes, isDxf = false) {
  const { lib, memory } = await start();
  lib.FS.writeFile("drawing", bytes);
  const { data, error } = lib[isDxf ? "dxf_read_file" : "dwg_read_file"]("drawing");
  return data && error < CRITICAL ? databaseOf(lib, memory, data, bytes) : null;
}

function databaseOf(lib, memory, data, bytes) {
  // LibreDWG's memory moves when it grows.
  let view = new DataView(memory.buffer);
  const refresh = () => {
    if (view.buffer !== memory.buffer) view = new DataView(memory.buffer);
  };
  const [byteAt, shortAt, wordAt, realAt] = ["getUint8", "getInt16", "getUint32", "getFloat64"].map((read) => (at) => view[read](at, true));
  const pointAt = (at) => ({ x: realAt(at), y: realAt(at + 8), z: realAt(at + 16) });
  const flatAt = (at) => ({ x: realAt(at), y: realAt(at + 8) });
  /** `count` things of `size` bytes each, from the array that `at` points to. */
  const list = (count, at, size, read) => Array.from({ length: count }, (_, i) => read(wordAt(at) + i * size));

  const release = lib.dwg_get_version_type(data), wide = release >= R2007;
  const decoder = new TextDecoder(pageOf(PAGES[lib.dwg_get_codepage(data)]));
  const textAt = (at) => {
    const start = wordAt(at);
    if (!start) return "";
    let end = start;
    while (wide ? shortAt(end) : byteAt(end)) end += wide ? 2 : 1;
    const text = Buffer.from(view.buffer, start, end - start);
    return wide ? text.toString("utf16le") : decoder.decode(text);
  };

  // ---- fields of the entity or table entry being read
  let base = 0;
  let places = {};
  const known = new Map();
  /** Where a field is in memory. */
  const at = (field) => {
    if (places[field] === undefined) {
      places[field] = lib.dwg_dynapi_entity_field_offset(base, field);
      refresh();
    }
    return base + places[field];
  };
  const real = (field) => realAt(at(field));
  const byte = (field) => byteAt(at(field));
  const short = (field) => shortAt(at(field));
  const word = (field) => wordAt(at(field));
  const point = (field) => pointAt(at(field));
  const text = (field) => textAt(at(field));
  const array = (field, size, read) => list(word(`num_${field}`), at(field), size, read);
  /** Points the reader at an object: an entity, or an entry of a table. */
  const open = (object) => {
    const type = lib.dwg_object_get_fixedtype(object);
    base = lib.dwg_object_get_supertype(object) === ENTITY ? lib.dwg_object_to_entity_tio(object) : lib.dwg_object_to_object_tio(object);
    if (!known.has(type)) known.set(type, {});
    places = known.get(type);
    refresh();
  };
  /** Reads another object in between. */
  const visit = (object, read) => {
    const before = [base, places];
    open(object);
    const result = read();
    [base, places] = before;
    return result;
  };
  const nameHere = () => spelledOut(text("name"));
  const names = new Map();
  const nameAt = (object) => {
    if (!names.has(object)) names.set(object, object ? visit(object, nameHere) : "");
    return names.get(object);
  };
  const count = lib.dwg_get_num_objects(data);
  const rowsOf = new Map();
  /** The entries of a table as a file from before release 13 has them. LibreDWG puts some of its own in front, most of which come again. */
  const oldRows = (table) => {
    if (!rowsOf.has(table)) {
      const all = Array.from({ length: count }, (_, i) => lib.dwg_get_object(data, i)).filter((object) => lib.dwg_object_get_dxfname(object) === table);
      const known = all.map(nameAt);
      rowsOf.set(table, all.filter((_, i) => !/^(\*(MODEL|PAPER)_SPACE|BYBLOCK|BYLAYER)$/i.test(known[i]) && (!known[i] || known.lastIndexOf(known[i]) === i)));
    }
    return rowsOf.get(table);
  };
  /** The object that a reference leads to, which is in `table`. */
  const targetOf = (reference, table) => {
    const object = reference ? lib.dwg_ref_get_object(reference) : 0;
    return object || !reference || release >= R13 ? object : oldRows(table)[shortAt(reference + PLACE)] ?? 0;
  };
  /** The name of the table entry that a reference leads to. */
  const nameOf = (reference, table) => nameAt(targetOf(reference, table));
  /** Offsets inside the structs that are parts of an entity. */
  const partOf = (struct, ...fields) => [lib.dwg_dynapi_subclass_size(struct), ...fields.map((field) => lib.dwg_dynapi_subclass_field_offset(struct, field))];
  const colorAt = (at) => {
    const rgb = wordAt(at + COLOR_RGB), index = shortAt(at);
    if (rgb >>> 24 === TRUE_COLOR) return { color: rgb & 0xffffff };
    // Below 0 it is that of a layer that is off.
    return { colorIndex: index < 0 ? -index : rgb >>> 24 === INDEXED ? rgb & 0xff : index };
  };

  // ---- entities
  const common = () => {
    const entity = wordAt(base);
    const line = wordAt(entity + COMMON.lineType);
    const lineType = release < R13 && line && BY_BLOCK.includes(shortAt(line + PLACE)) ? "BYBLOCK" : nameOf(line, "LTYPE");
    return {
      layer: nameOf(wordAt(entity + COMMON.layer), "LAYER") || "0",
      ...(release < R13 && !(byteAt(entity + COMMON.oldFlags) & HAS_COLOR) ? { colorIndex: 256 } : colorAt(entity + COMMON.color)),
      lineType: lineType || LINE_TYPES[byteAt(entity + COMMON.lineTypeKind)], isVisible: !(shortAt(entity + COMMON.invisible) & 1),
    };
  };
  const ocs = () => ({ extrusionDirection: point("extrusion") });
  const elevated = () => ({ ...ocs(), elevation: real("elevation") });
  /** The scales, by the names they have in a DXF. */
  const scales = ({ x, y, z }) => ({ xScale: x, yScale: y, zScale: z });
  const isDeleted = (object) => release < R13 && lib.dwg_object_get_type(object) >= DELETED;
  let byAddress;
  /** What comes next in a file from before release 13, where a jump leads to what was added at the end, and back. */
  const nextOf = (object) => {
    const next = lib.dwg_next_object(object);
    if (!next || lib.dwg_object_get_dxfname(next) !== "JUMP") return next;
    byAddress ??= new Map(Array.from({ length: count }, (_, i) => lib.dwg_get_object(data, i)).map((each) => [wordAt(each + ADDRESS), each]));
    const place = visit(next, () => word("jump_address") + (word("jump_entity_section") ? Buffer.from(bytes.buffer, bytes.byteOffset).readUInt32LE(EXTRAS) : 0));
    return byAddress.get(place) ?? 0;
  };
  /** What an entity owns: the vertices of an old polyline, the attributes of a block reference. */
  const owned = (object, read) => {
    const items = [];
    const add = (item) => {
      const value = visit(item, () => read(item));
      if (value) items.push(value);
    };
    // Before release 13 a file does not tell: they simply come next.
    if (release < R13) {
      for (let item = nextOf(object), known = new Set(); item && !known.has(item) && OWNED.includes(lib.dwg_object_get_fixedtype(item)); item = nextOf(item)) {
        known.add(item);
        if (!isDeleted(item)) add(item);
      }
    } else for (let item = lib.get_first_owned_subentity(object); item; item = lib.get_next_owned_subentity(object, item)) add(item);
    return items;
  };
  const textBase = (value = "text_value") => {
    const flat = (field) => flatAt(at(field));
    return {
      text: text(value), startPoint: flat("ins_pt"), endPoint: flat("alignment_pt"), hasAlignPoint: short("horiz_alignment") + short("vert_alignment") !== 0,
      textHeight: real("height"), rotation: real("rotation"), xScale: real("width_factor") || 1, generation: short("generation"),
      halign: short("horiz_alignment"), valign: short("vert_alignment"),
    };
  };
  const attribute = (value) => ({ ...elevated(), text: { ...textBase(value), hasLines: byte("mtext_type") > 1 }, tag: text("tag"), flags: byte("flags") });
  const circle = () => ({ ...ocs(), elevation: point("center").z, center: point("center"), radius: real("radius") });
  const corners = () => ({ ...elevated(), ...Object.fromEntries([1, 2, 3, 4].map((n) => [`corner${n}`, flatAt(at(`corner${n}`))])) });
  const ray = () => ({ firstPoint: point("point"), unitDirection: point("vector") });
  const spline = () => {
    // Each of these begins with a pointer to the spline.
    const control = array("ctrl_pts", 40, (at) => ({ ...pointAt(at + 8), weight: realAt(at + 32) }));
    return {
      degree: word("degree"), knots: array("knots", 8, realAt), controlPoints: control,
      fitPoints: array("fit_pts", 24, pointAt), startTangent: point("beg_tan_vec"), endTangent: point("end_tan_vec"),
    };
  };
  const dimension = (type, center, from = "xline1_pt", to = "xline2_pt") => (object) => {
    const block = blockOf(targetOf(word("block"), HEADER));
    return {
      ...ocs(), dimensionType: type, block, styleName: nameOf(word("dimstyle"), "DIMSTYLE"), text: text("user_text"),
      // Before release 2000 a file does not tell the size.
      measurement: release < R2000 ? undefined : real("act_measurement"),
      // Only a dimension without a picture needs the rest, and these are slow to ask for.
      ownStyle: block?.entities.length ? {} : ownStyle((lib.dwg_object_entity_get_xdata(lib.dwg_object_to_entity(object)) ?? []).map(({ type, value }) => [type, value])),
      definitionPoint: point("def_pt"), textPoint: flatAt(at("text_midpt")), insertionPoint: flatAt(at("clone_ins_pt")), textRotation: real("text_rotation"),
      ...(type < 2 && { subDefinitionPoint1: point(from), subDefinitionPoint2: point(to), rotationAngle: type ? 0 : real("dim_rotation") }),
      ...(center && { centerPoint: point(center) }),
    };
  };
  const spatialVertex = () => ({ ...point("point"), flag: byte("flag") });
  const faceVertex = () => (byte("flag") & 64 ? spatialVertex() : { flag: byte("flag"), ...Object.fromEntries([0, 1, 2, 3].map((n) => [`polyfaceIndex${n}`, shortAt(at("vertind") + n * 2)])) });

  const hatch = () => {
    const [pathSize, flag, segments, segs, polylines, bulged, closed] = partOf("HATCH_Path", "flag", "num_segs_or_paths", "segs", "polyline_paths", "bulges_present", "closed");
    const [vertexSize, corner, bulge] = partOf("HATCH_PolylinePath", "point", "bulge");
    const [edgeSize, type, start, end, center, radius, from, to, ccw, major, ratio, degree, knots, knotList, control, controlList, fit, fitList] = partOf("HATCH_PathSeg",
      "curve_type", "first_endpoint", "second_endpoint", "center", "radius", "start_angle", "end_angle", "is_ccw", "endpoint", "minor_major_ratio", "degree",
      "num_knots", "knots", "num_control_points", "control_points", "num_fitpts", "fitpts");
    const edge = (at) => {
      const kind = byteAt(at + type), arc = { startAngle: realAt(at + from), endAngle: realAt(at + to), isCCW: byteAt(at + ccw) !== 0 };
      if (kind === 1) return { type: 1, start: flatAt(at + start), end: flatAt(at + end) };
      if (kind === 2) return { type: 2, center: flatAt(at + center), radius: realAt(at + radius), ...arc };
      if (kind === 3) return { type: 3, center: flatAt(at + center), end: flatAt(at + major), lengthOfMinorAxis: realAt(at + ratio), ...arc };
      return {
        type: 4, degree: wordAt(at + degree), knots: list(wordAt(at + knots), at + knotList, 8, realAt),
        // LibreDWG does not tell the layout of these: a pointer, the place and the weight.
        controlPoints: list(wordAt(at + control), at + controlList, 32, (at) => ({ ...flatAt(at + 8), weight: realAt(at + 24) || 1 })), fitPoints: list(wordAt(at + fit), at + fitList, 16, flatAt),
      };
    };
    return {
      ...elevated(), solidFill: byte("is_solid_fill"),
      boundaryPaths: array("paths", pathSize, (at) => (wordAt(at + flag) & 2
        ? { isClosed: byteAt(at + closed) !== 0, vertices: list(wordAt(at + segments), at + polylines, vertexSize, (vertex) => ({ ...flatAt(vertex + corner), bulge: byteAt(at + bulged) ? realAt(vertex + bulge) : 0 })) }
        : { edges: list(wordAt(at + segments), at + segs, edgeSize, edge) })),
    };
  };

  const multiLeader = () => {
    const [, textHeight, hasText, hasBlock, content, sectionCount, sections] = partOf("MLEADER_AnnotContext",
      "text_height", "has_content_txt", "has_content_blk", "content", "num_leaders", "leaders");
    const [, string, anchor, direction, textTurn, width, side] = partOf("MLEADER_Content_MText", "default_text", "location", "direction", "rotation", "width", "alignment");
    const [, table, normal, place, scale, turn] = partOf("MLEADER_Content_Block", "block_table", "normal", "location", "scale", "rotation");
    const [sectionSize, last, dogleg, length, lineCount, lines] = partOf("LEADER_Node", "lastleaderlinepoint", "dogleg_vector", "dogleg_length", "num_lines", "lines");
    const [lineSize, pointCount, points] = partOf("LEADER_Line", "num_points", "points");
    const [labelSize, definition, label] = partOf("LEADER_BlockLabel", "attdef", "label_text");
    const context = at("ctx"), inside = context + content;
    return {
      type: "MULTILEADER", arrowheadSize: real("arrow_size"), isSpline: short("type") === 2,
      leaderSections: list(wordAt(context + sectionCount), context + sections, sectionSize, (at) => ({
        lastLeaderLinePoint: pointAt(at + last), doglegVector: pointAt(at + dogleg), doglegLength: realAt(at + length),
        leaderLines: list(wordAt(at + lineCount), at + lines, lineSize, (at) => ({ vertices: list(wordAt(at + pointCount), at + points, 24, pointAt) })),
      })),
      ...(byteAt(context + hasText) && {
        textContent: textAt(inside + string), textAnchor: pointAt(inside + anchor), textDirection: pointAt(inside + direction), textRotation: realAt(inside + textTurn),
        textHeight: realAt(context + textHeight), textWidth: realAt(inside + width), textAlignment: shortAt(inside + side),
      }),
      ...(byteAt(context + hasBlock) && {
        balloon: {
          block: blockOf(targetOf(wordAt(inside + table))), origin: pointAt(inside + place), extrusionDirection: pointAt(inside + normal),
          ...scales(pointAt(inside + scale)), rotation: realAt(inside + turn),
        },
        labels: array("blocklabels", labelSize, (at) => ({ definition: targetOf(wordAt(at + definition)), text: textAt(at + label) })),
      }),
    };
  };

  const multiLine = () => {
    const [vertexSize, vertex, miter, lineCount, lines] = partOf("MLINE_vertex", "vertex", "miter_direction", "num_lines", "lines");
    const [lineSize, count, params] = partOf("MLINE_line", "num_segparms", "segparms");
    return {
      numberOfLines: byte("num_lines"), flags: short("flags"),
      vertices: list(short("num_verts"), at("verts"), vertexSize, (at) => ({
        vertex: pointAt(at + vertex), miterDirection: pointAt(at + miter),
        lines: list(wordAt(at + lineCount) & 0xffff, at + lines, lineSize, (at) => ({ segmentParams: list(wordAt(at + count) & 0xffff, at + params, 8, realAt) })),
      })),
    };
  };

  /** The fields of each entity type besides the common ones, by its name in a DXF. Other types only count as skipped. */
  const fields = {
    LINE: () => ({ startPoint: point("start"), endPoint: point("end") }),
    POINT: () => ({ position: { x: real("x"), y: real("y"), z: real("z") } }),
    CIRCLE: circle,
    ARC: () => ({ ...circle(), startAngle: real("start_angle"), endAngle: real("end_angle") }),
    ELLIPSE: () => ({
      ...ocs(), center: point("center"), majorAxisEndPoint: point("sm_axis"), axisRatio: real("axis_ratio"), startAngle: real("start_angle"), endAngle: real("end_angle"),
    }),
    LWPOLYLINE: () => {
      const bulges = array("bulges", 8, realAt), widths = array("widths", 16, (at) => [realAt(at), realAt(at + 8)]);
      return {
        ...elevated(), closed: (short("flag") & 512) !== 0, width: real("const_width"),
        vertices: array("points", 16, flatAt).map((vertex, i) => ({ ...vertex, bulge: bulges[i] ?? 0, startWidth: widths[i]?.[0], endWidth: widths[i]?.[1] })),
      };
    },
    TEXT: () => ({ ...elevated(), ...textBase() }),
    ATTRIB: () => attribute(),
    // A balloon tells the text for one of these.
    ATTDEF: (object) => ({ ...attribute("default_value"), handle: object }),
    MTEXT: () => ({
      ...ocs(), text: text("text"), insertionPoint: point("ins_pt"), textHeight: real("text_height"), rectWidth: real("rect_width"), attachmentPoint: short("attachment"),
      lineSpacing: real("linespace_factor"), direction: point("x_axis_dir"),
    }),
    INSERT: (object) => {
      return {
        ...ocs(), elevation: point("ins_pt").z, block: blockOf(targetOf(word("block_header"), HEADER)), insertionPoint: point("ins_pt"), ...scales(point("scale")), rotation: real("rotation"),
        columnCount: short("num_cols"), rowCount: short("num_rows"), columnSpacing: real("col_spacing"), rowSpacing: real("row_spacing"),
        attribs: owned(object, readAttribute),
      };
    },
    LEADER: () => ({ styleName: nameOf(word("dimstyle"), "DIMSTYLE"), isArrowheadEnabled: byte("arrowhead_on") !== 0, isSpline: short("path_type") === 1, hasNote: short("annot_type") !== NO_NOTE, vertices: array("points", 24, pointAt) }),
    SOLID: corners,
    TRACE: corners,
    "3DFACE": () => ({ ...Object.fromEntries([1, 2, 3, 4].map((n) => [`corner${n}`, point(`corner${n}`)])), flag: short("invis_flags") }),
    SPLINE: spline,
    HELIX: spline,
    XLINE: ray,
    RAY: ray,
    HATCH: hatch,
    MLINE: multiLine,
    MULTILEADER: multiLeader,
    TOLERANCE: () => ({ insertionPoint: point("ins_pt"), text: text("text_value"), styleName: nameOf(word("dimstyle"), "DIMSTYLE"), xAxisDirection: point("x_direction") }),
    ACAD_TABLE: () => ({ block: blockOf(targetOf(word("block_header"))), startPoint: point("ins_pt") }),
    ARC_DIMENSION: dimension(5, "center_pt"),
    LARGE_RADIAL_DIMENSION: dimension(4, "first_arc_pt"),
  };
  /** These share a name in a DXF, so they go by their number in a DWG. */
  const byType = {
    15: (object) => ({
      ...elevated(), type: "POLYLINE2D", flag: short("flag"), width: 0,
      vertices: owned(object, () => ({ ...point("point"), flag: byte("flag"), bulge: real("bulge"), startWidth: real("start_width"), endWidth: real("end_width") })),
    }),
    16: (object) => ({ type: "POLYLINE3D", flag: byte("flag"), vertices: owned(object, spatialVertex) }),
    20: dimension(6), 21: dimension(0), 22: dimension(1), 23: dimension(5, "center_pt"), 24: dimension(2), 25: dimension(4, "first_arc_pt"), 26: dimension(3, "first_arc_pt"),
    29: (object) => ({ type: "POLYLINE3D", flag: 64, vertices: owned(object, faceVertex) }),
    30: (object) => ({
      type: "POLYMESH", flag: short("flag"), size: [short("num_m_verts"), short("num_n_verts")], density: [short("m_density"), short("n_density")], vertices: owned(object, spatialVertex),
    }),
  };

  const typeOf = (object) => {
    const name = lib.dwg_object_get_dxfname(object);
    return name === "UNKNOWN_ENT" ? lib.dwg_get_class(data, lib.dwg_object_get_type(object) - FIRST_CLASS)?.dxfname || name : name.replace(/^(DIMENSION)_.*|^M(INSERT)$/, "$1$2");
  };
  const readEntity = (object) => {
    const type = typeOf(object);
    try {
      open(object);
      const read = byType[lib.dwg_object_get_fixedtype(object)] ?? (Object.hasOwn(fields, type) ? fields[type] : null);
      return { type, ...common(), ...read?.(object) };
    } catch {
      // A damaged one leads out of the memory. It only counts as skipped, too.
      return { type: `${type} (read failed)` };
    }
  };
  const readAttribute = (object) => (lib.dwg_object_get_dxfname(object) === "SEQEND" ? null : readEntity(object));

  const parts = new Map(), model = targetOf(lib.dwg_model_space_ref(data));
  const isInner = (object) => INNER.has(lib.dwg_object_get_fixedtype(object)) || isDeleted(object) || lib.dwg_object_get_dxfname(object) === "JUMP";
  /** Sorts the entities by the block that they name as their owner. One without shows in the model rather than nowhere. */
  const sortParts = () => {
    for (let i = 0; i < count; i++) {
      const object = lib.dwg_get_object(data, i);
      if (lib.dwg_object_get_supertype(object) !== ENTITY || isInner(object)) continue;
      const owner = lib.dwg_entity_owner(lib.dwg_object_to_entity_tio(object)) || lib.dwg_object_to_object_tio(model);
      if (!parts.has(owner)) parts.set(owner, []);
      parts.get(owner).push(object);
    }
  };
  /** What a block consists of, in drawing order. LibreDWG's own list, which knows the order, leaves some out: attribute definitions, for one. */
  const partsOf = (header) => {
    const listed = [];
    for (let item = lib.get_first_owned_entity(header); item; item = lib.get_next_owned_entity(header, item)) if (!isInner(item)) listed.push(item);
    if (!parts.size) sortParts();
    return new Set([...listed, ...parts.get(lib.dwg_object_to_object_tio(header)) ?? []]);
  };

  // ---- blocks, read when something shows them: a drawing often carries many that nothing does
  const blocks = new Map();
  const blockOf = (header) => {
    if (!header) return null;
    if (!blocks.has(header)) blocks.set(header, visit(header, () => {
      let entities;
      return {
        // Before release 13 the base stands where the block begins.
        name: nameHere(), basePoint: release < R13 && word("block_entity") ? visit(targetOf(word("block_entity")), () => flatAt(at("base_pt"))) : point("base_pt"), xref: byte("blkisxref") ? text("xref_pname") : "",
        get entities() {
          if (!entities) {
            entities = [];
            const before = [base, places];
            for (const part of partsOf(header)) entities.push(readEntity(part));
            [base, places] = before;
          }
          return entities;
        },
      };
    }));
    return blocks.get(header);
  };

  // ---- tables
  const tables = { LAYER: { entries: [] }, LTYPE: { entries: [] }, BLOCK_RECORD: { entries: [] }, DIMSTYLE: { entries: [] } };
  const DIMENSIONS = { real: ["DIMSCALE", "DIMASZ", "DIMTXT", "DIMLFAC", "DIMRND", "DIMTP", "DIMTM"], short: ["DIMDEC", "DIMZIN", "DIMTDEC", "DIMAUNIT", "DIMADEC", "DIMAZIN"], byte: ["DIMTOL", "DIMLIM"] };
  /** The releases that brought some of these. */
  const SINCE = { DIMDEC: R13, DIMTDEC: R13, DIMAUNIT: R13, DIMADEC: R2000, DIMAZIN: R2000 };
  const rows = {
    LAYER: () => ({ ...colorAt(at("color")), off: byte("off") !== 0 || short("color") < 0, frozen: byte("frozen") !== 0, lineType: nameOf(word("ltype"), "LTYPE") }),
    LTYPE: () => ({ pattern: list(byte("numdashes"), at("dashes"), partOf("LTYPE_dash")[0], (at) => ({ elementLength: realAt(at + 8) })) }),
    DIMSTYLE: () => Object.fromEntries([...DIMENSIONS.real.map((key) => [key, real(key)]), ...DIMENSIONS.short.filter((key) => !(release < SINCE[key])).map((key) => [key, short(key)]), ...DIMENSIONS.byte.map((key) => [key, byte(key)]), ["DIMPOST", text("DIMPOST")]]),
  };
  const active = targetOf(lib.dwg_paper_space_ref(data)), otherLayouts = [];
  for (let i = 0; i < count; i++) {
    const object = lib.dwg_get_object(data, i);
    if (lib.dwg_object_get_supertype(object) === ENTITY) continue;
    const table = lib.dwg_object_get_dxfname(object);
    if (table === HEADER && object !== active && PAPER.test(nameAt(object))) otherLayouts.push(object);
    if (!Object.hasOwn(rows, table) || (release < R13 && !oldRows(table).includes(object))) continue;
    open(object);
    tables[table].entries.push({ name: nameHere(), ...rows[table]() });
  }
  // Every drawing has layer 0; LibreDWG gives an empty database for a file cut short.
  if (!tables.LAYER.entries.length) return null;
  const header = Object.fromEntries(["INSUNITS", "MEASUREMENT"].map((name) => [name, lib.dwg_dynapi_header_value(data, name).data]));
  const contentOf = (space) => blockOf(space)?.entities ?? [];
  return { header, tables, modelSpace: contentOf(model), get layout() { return contentOf(active); }, get otherLayouts() { return otherLayouts.map(contentOf); } };
}

module.exports = { prepare, readWithLibreDwg };
