// Converts a DWG or DXF drawing into flat 2D primitives for the drawing viewer page.
//
//   node features/cad/workers/dwg-convert.cjs <absolute input path> <output dir>      or --wait, see run.cjs
//
// Writes <output dir>/meta.json and <output dir>/data.bin, then answers with {"ok":true,...} or {"error":"..."}.
//
// DWG files are read with LibreDWG (dwg.cjs). DXF files, text or binary, are read by the parser in dxf.cjs, which gives
// the same database shape; what it cannot read goes through LibreDWG as well. flatten.cjs makes of either the primitives
// that the page draws.
//
// data.bin holds them as plain typed arrays (little endian), each starting at a multiple of
// 8 bytes; meta.json lists for each array its byte offset `o`, element count `n` and type `t`.
// Coordinates are doubles: drawings may sit at coordinates like 500000 with 0.001 precision.
"use strict";

const fs = require("node:fs");
const { said, tr } = require("./words.cjs");
const path = require("node:path");

const { DxfCursor, UserError, decodeDxfBytes, parseDxf } = require("./dxf.cjs");
const { prepare, readWithLibreDwg } = require("./dwg.cjs");
const { flatten } = require("./flatten.cjs");

// ---- Output

const ARRAYS = { u8: Uint8Array, u16: Uint16Array, u32: Uint32Array, f64: Float64Array };
/** The type of each array of a primitive. */
const TYPES = { Geom: "f64", Pts: "f64", Start: "u32", RingStart: "u32", Color: "u32", Layer: "u16", Host: "u16", Lt: "u8", Flags: "u8", Align: "u8" };
/** Bytes after which a similar value comes again, for compression; otherwise the element size. */
const STRIDES = { lineGeom: 16, arcGeom: 40, pathPts: 16, fillPts: 16, textGeom: 56, pointGeom: 16 };

const UNITS = {
  1: ["in", "Inches"], 2: ["ft", "Feet"], 3: ["mi", "Miles"], 4: ["mm", "Millimeters"], 5: ["cm", "Centimeters"], 6: ["m", "Meters"],
  7: ["km", "Kilometers"], 8: ["µin", "Microinches"], 9: ["mil", "Mils"], 10: ["yd", "Yards"], 11: ["Å", "Angstroms"],
  12: ["nm", "Nanometers"], 13: ["µm", "Micrometers"], 14: ["dm", "Decimeters"],
};

function unitsOf(header) {
  const code = Number(header?.INSUNITS) || 0;
  if (UNITS[code]) return { code, label: UNITS[code][0], name: UNITS[code][1] };
  // No unit set: metric drawings are in millimetres, imperial ones in inches.
  const imperial = header?.MEASUREMENT !== undefined && Number(header.MEASUREMENT) === 0;
  return { code: 0, label: imperial ? "in" : "mm", name: `${imperial ? "Inches" : "Millimeters"} (no units)` };
}

const RELEASES = {
  AC1012: "R13", AC1014: "R14", AC1015: "2000", AC1018: "2004", AC1021: "2007", AC1024: "2010", AC1027: "2013", AC1032: "2018",
  AC1009: "R12", AC1006: "R10", AC1004: "R9", AC1003: "2.6", AC1002: "2.5", "AC1.50": "2.05", "AC1.40": "1.4", "AC1.2": "1.2", "AC2.10": "2.10",
};

async function writeOutput(outDir, { scene, strings, layers, skipped, truncated, visibleBox, allBox }, info) {
  const { path: curve, fill } = scene;
  // Each list of starts ends with where the next one would begin.
  curve.Start.push(curve.Pts.length / 2);
  fill.Start.push(fill.RingStart.length);
  fill.RingStart.push(fill.Pts.length / 2);
  const textOffsets = [0];
  for (const string of strings) textOffsets.push(textOffsets.at(-1) + Buffer.byteLength(string));

  const sections = {};
  const blocks = [];
  const columns = [];
  let offset = 0;
  const add = (name, values, t) => {
    const array = t === "u8" && Buffer.isBuffer(values) ? values : ARRAYS[t].from(values);
    sections[name] = { o: offset, n: array.length, t };
    const pad = -array.byteLength & 7;
    if (!array.length) return;
    blocks.push(Buffer.from(array.buffer, array.byteOffset, array.byteLength), Buffer.alloc(pad));
    columns.push([array.byteLength + pad, STRIDES[name] ?? array.BYTES_PER_ELEMENT]);
    offset += array.byteLength + pad;
  };
  for (const [prefix, arrays] of Object.entries(scene)) for (const [name, values] of Object.entries(arrays)) add(prefix + name, values, TYPES[name]);
  add("textOffsets", textOffsets, "u32");
  add("textBytes", Buffer.from(strings.join("")), "u8");

  const box = (b) => (b[0] <= b[2] ? { min: [b[0], b[1]], max: [b[2], b[3]] } : null);
  const meta = {
    ...info, extents: box(visibleBox) ?? box(allBox), extentsAll: box(allBox),
    layers, skipped, skippedTotal: Object.values(skipped).reduce((sum, value) => sum + value, 0), truncated, sections,
  };
  fs.mkdirSync(outDir, { recursive: true });
  await require("./binary.cjs")(outDir, blocks, columns, meta);
  fs.writeFileSync(path.join(outDir, "meta.json"), JSON.stringify(meta));
}

// ---- Main

/** The kind of UTF-16 that the first two bytes tell, if any. */
const wideOf = (bytes) => ({ fffe: "utf-16le", feff: "utf-16be" })[bytes.toString("hex", 0, 2)];
const brief = (error) => String(error?.message || error).slice(0, 200);

function sniff(bytes) {
  const magic = bytes.toString("latin1", 0, 6);
  if (/^AC\d[\d.]{3}$/.test(magic) || magic.startsWith("MC0.0")) return { kind: "DWG", version: magic };
  if (bytes.toString("latin1", 0, 18) === "AutoCAD Binary DXF") return { kind: "DXF", binary: true };
  // A DXF as text begins with a SECTION, after comments (999) if there are any.
  const head = bytes.subarray(0, 1024 * 1024), cursor = new DxfCursor(new TextDecoder(wideOf(head) ?? "utf-8").decode(head));
  while (cursor.next() && cursor.code === 999);
  return cursor.code === 0 && cursor.value.trim().toUpperCase() === "SECTION" ? { kind: "DXF" } : null;
}

async function readDwg(bytes, version) {
  const release = RELEASES[version];
  let reason = "";
  const db = await readWithLibreDwg(bytes).catch((error) => {
    reason = brief(error);
  });
  if (db) return db;
  if (!/^AC10(1[2-9]|[2-9]\d)$/.test(version)) throw new UserError(tr("Unsupported DWG version ({0}{1}). Save as AutoCAD R14 to 2018 and reopen.", version, release ? `, AutoCAD ${release}` : ""));
  if (reason) throw new UserError(tr("Couldn't read DWG file: {0}", reason));
  if (!release) throw new UserError(tr("Unsupported DWG version ({0}). Save as AutoCAD 2018 or earlier and reopen.", version));
  throw new UserError(tr("Couldn't read DWG file. It may be corrupted or unsupported."));
}

async function readDxf(bytes, binary) {
  try {
    if (binary) return parseDxf(bytes);
    const wide = wideOf(bytes);
    return parseDxf(wide ? new TextDecoder(wide).decode(bytes) : decodeDxfBytes(bytes));
  } catch (error) {
    if (error instanceof UserError) throw error;
    // Fall back on LibreDWG's DXF reader.
  }
  const db = await readWithLibreDwg(bytes, true).catch(() => null);
  if (!db) throw new UserError(binary ? tr("Couldn't read binary DXF. Save as ASCII DXF or DWG and reopen.") : tr("Couldn't read DXF file. It may be corrupted."));
  return db;
}

async function convert(input, outDir) {
  if (!input || !outDir) throw new UserError(tr("Input file and output folder are required."));
  let bytes;
  try {
    bytes = fs.readFileSync(input);
  } catch (error) {
    throw new UserError(tr("Couldn't read file: {0}", error.code === "ENOENT" ? tr("File not found.") : error.message));
  }
  if (!bytes.length) throw new UserError(tr("Empty file (0 bytes)."));
  const found = sniff(bytes);
  if (!found) {
    throw new UserError(path.extname(input).toLowerCase() === ".dwg"
      ? tr("Not a DWG file or locked by DRM. Remove protection and reopen.")
      : tr("Not a DXF file or locked by DRM. Remove protection and reopen."));
  }
  const { kind, version, binary } = found;
  const db = await (kind === "DWG" ? readDwg(bytes, version) : readDxf(bytes, binary));
  const isDrawn = ({ scene }) => Object.values(scene).some(({ Lt }) => Lt.length);
  let flat = flatten(db);
  const source = { kind }, layouts = [db.layout, ...db.otherLayouts];
  // Some draw in a layout only.
  while (!isDrawn(flat) && layouts.length) {
    const { skipped } = flat;
    flat = flatten({ ...db, modelSpace: layouts.shift(), isLayout: true });
    flat.skipped = { ...skipped, ...flat.skipped };
    source.isLayout = true;
  }
  source.inLayout = layouts.flat().filter(({ type }) => type !== "VIEWPORT").length || undefined;
  const { scene, skipped } = flat, left = Object.keys(skipped);
  if (!isDrawn(flat)) {
    throw new UserError(left.length ? tr("Nothing to draw in this file (skipped: {0}). 3D solids aren't shown.", left.slice(0, 6).map(said).join(", ")) : tr("Empty drawing with no objects."));
  }
  await writeOutput(outDir, flat, { source, units: unitsOf(db.header) });
  return { ok: true, counts: Object.fromEntries(Object.entries(scene).map(([name, { Lt }]) => [`${name}s`, Lt.length])), skipped };
}

const messageOf = (error) => {
  if (error instanceof UserError) return error.message;
  if (error instanceof RangeError || /memory|allocation/i.test(String(error?.message))) return tr("Drawing is too large to convert. Not enough memory.");
  return tr("Error converting drawing: {0}", brief(error));
};

module.exports = { convert };

if (require.main === module) require("./run.cjs")(convert, messageOf, prepare);
