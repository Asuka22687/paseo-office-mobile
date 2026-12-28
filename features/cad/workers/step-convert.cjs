// Converts a STEP file into what the STEP viewer page (kit/frames/step-viewer.html) draws.
//
//   node step-convert.cjs <absolute input path> <output dir>      or --wait, see run.cjs
//
// Writes <output dir>/meta.json and <output dir>/data.bin, then answers with {"ok":true,...} or {"error":"..."}.
//
// data.bin, little-endian, three blocks one after the other:
//
//   vertices  meta.vertex.count records of 12 bytes:
//               uint16 x, y, z   position on a 0..65535 grid spanning the bounding box of its part:
//                                world = bbox.min + value / 65535 * (bbox.max - bbox.min), in mm
//               int8   nx, ny, nz  unit normal times 127
//               uint8  r, g, b     color of the face the vertex belongs to
//   indices   meta.index.count uint16 values, starting at byte meta.index.offset
//   details   JSON of meta.details = [offset, length] with the rest of the metadata, which is large
//             for an assembly and packs well:
//               parts: [{ id, name, color: [r, g, b], bbox, triangles, ranges }],
//               tree: { name, parts: [part ids], children: [...] }
//
// A part is one solid (or loose shell) of the file. It is drawn from one or more ranges, each
// [vertexStart, vertexCount, triangleStart, triangleIndexCount, edgeStart, edgeIndexCount]:
// vertexStart counts records in the vertex block, triangleStart and edgeStart count values in the
// index block, and the index values themselves count from the range's vertexStart. Triangles take
// three indices each, edge segments two. No range has more than 65536 vertices, so a part with
// more is split into several ranges and 16-bit indices always do. Parts that are the same share
// indices, and also vertices unless one is turned, so ranges of different parts may be equal.
//
// meta.json: { format, version, unit, bbox: [minX, minY, minZ, maxX, maxY, maxZ], skipped,
//   vertex: { offset, count }, index: { offset, count }, details }
"use strict";

const { isUtf8 } = require("node:buffer");
const { tr } = require("./words.cjs");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const VERTEX_BYTES = 12;
/** Vertices one range may hold. */
const MAX_RANGE_VERTICES = 65536;
/** Light gray-blue metal, for solids the file gives no color. */
const DEFAULT_COLOR = [0.71, 0.75, 0.8];
/** Faces that meet at more than this angle get an edge line. */
const CREASE_COS = Math.cos((30 * Math.PI) / 180);

class UserError extends Error {}

function validateInput(file) {
  const header = Buffer.alloc(4096);
  let head;
  try {
    const fd = fs.openSync(file, "r");
    try {
      head = header.toString("latin1", 0, fs.readSync(fd, header));
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    const reasons = {
      ENOENT: tr("File not found. Check if it was moved or deleted."),
      EACCES: tr("No permission to read this file."),
      EPERM: tr("No permission to read this file."),
      EBUSY: tr("File is in use by another app and couldn't be read."),
      EISDIR: tr("This is a folder, not a file."),
    };
    throw new UserError(tr("Couldn't read STEP file: {0}", reasons[error.code] || error.message));
  }
  if (!head) throw new UserError(tr("Empty file (0 bytes). Export the STEP file again."));
  // Every STEP file (ISO 10303-21) starts with this word, after an optional byte order mark,
  // blank lines or comments.
  if (head.includes("ISO-10303-21")) return;
  if (head.startsWith("PK")) throw new UserError(tr("This is an archive. Extract it and open the .stp/.step file inside."));
  throw new UserError(tr("Not a STEP file. It may be another format renamed to .stp."));
}

/** What FreeCAD should read: names in the letters of a Korean PC, which it would take for UTF-8, need a copy. */
function readable(file, copy) {
  const bytes = fs.readFileSync(file);
  if (isUtf8(bytes)) return file;
  let text;
  try { text = new TextDecoder("euc-kr", { fatal: true }).decode(bytes); } catch { return file; }
  fs.writeFileSync(copy, text);
  return copy;
}

/** STEP names can carry line breaks and padding; an importer's stand-in names are no names. */
function cleanName(name) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
  const text = String(name || "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return /^(solid|shell|compound|compsolid|face|open_shell|closed_shell|none|unnamed|nauo\d*)$/i.test(text) ? "" : text;
}

// Reuse one scratch vector per pass. The unnormalized cross product preserves face area.
function faceNormal(p, indices, t, out) {
  const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
  const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
  const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
  out.x = uy * vz - uz * vy;
  out.y = uz * vx - ux * vz;
  out.z = ux * vy - uy * vx;
}

const byte = (value) => Math.max(0, Math.min(255, Math.round(value * 255)));
const round = (value) => Math.round(value * 10000) / 10000;
/** A color as one number above zero, which stands for no color. */
const tintOf = (color) => 1 + (byte(color[0]) << 16) + (byte(color[1]) << 8) + byte(color[2]);
const rgbOf = (tint) => [(tint - 1) >> 16, ((tint - 1) >> 8) & 255, (tint - 1) & 255];

/**
 * FreeCAD shares vertices across sharp edges and color boundaries. Gives each smooth, evenly
 * colored patch its own, otherwise holes and right angles get smoothed into their neighbours.
 * Vertices come out in the order the triangles use them. Triangles with broken coordinates are dropped.
 */
function splitCreases(points, indices, runs) {
  const paint = runs.length ? new Uint32Array(indices.length / 3) : null;
  for (const [first, last, color] of runs) paint.fill(tintOf(color), first, last + 1);
  let positions = new Float32Array(Math.min(points.length, indices.length * 3));
  const tints = [];
  const groups = new Array(points.length / 3);
  const n = {};
  let kept = 0;
  for (let t = 0; t < indices.length; t += 3) {
    faceNormal(points, indices, t, n);
    const { x, y, z } = n;
    if (!Number.isFinite(x + y + z)) continue;
    const length = Math.hypot(x, y, z) || 1;
    const tint = paint ? paint[t / 3] : 0;
    for (let j = t; j < t + 3; j++) {
      const id = indices[j];
      let g = groups[id];
      while (g && (g.tint !== tint || g.x * x + g.y * y + g.z * z < CREASE_COS * length)) g = g.next;
      if (!g) {
        const index = tints.push(tint) - 1;
        if (index * 3 === positions.length) {
          const larger = new Float32Array(Math.min(indices.length * 3, positions.length * 2));
          larger.set(positions);
          positions = larger;
        }
        g = groups[id] = { tint, x: x / length, y: y / length, z: z / length, index, next: groups[id] };
        for (let axis = 0; axis < 3; axis++) positions[index * 3 + axis] = points[id * 3 + axis];
      }
      indices[kept++] = g.index;
    }
  }
  return { positions: positions.subarray(0, tints.length * 3), indices: indices.subarray(0, kept), tints, paint };
}

function computeNormals(positions, indices) {
  const normals = new Float32Array(positions.length);
  const n = {};
  for (let t = 0; t < indices.length; t += 3) {
    faceNormal(positions, indices, t, n);
    for (let j = t; j < t + 3; j++) {
      const v = indices[j] * 3;
      normals[v] += n.x;
      normals[v + 1] += n.y;
      normals[v + 2] += n.z;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const scale = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    for (let axis = 0; axis < 3; axis++) normals[i + axis] /= scale;
  }
  return normals;
}

/** Vertices as whole steps on a grid that spans the box. */
function gridOf(positions, bbox, cells) {
  const grid = new Int32Array(positions.length);
  for (let axis = 0; axis < 3; axis++) {
    const extent = bbox[axis + 3] - bbox[axis];
    const scale = extent > 0 ? cells / extent : 0;
    for (let i = axis; i < grid.length; i += 3) grid[i] = Math.round((positions[i] - bbox[axis]) * scale);
  }
  return grid;
}

/** Numbers the different places among the vertices: vertices of neighbouring faces are separate but sit on the same spot. */
function spotsOf(positions, bbox) {
  const grid = gridOf(positions, bbox, 131071);
  const spot = new Int32Array(positions.length / 3);
  // An open hash table of vertices, counted from 1.
  const mask = 2 ** Math.ceil(Math.log2(spot.length * 2)) - 1;
  const table = new Int32Array(mask + 1);
  let count = 0;
  for (let v = 0, i = 0; v < spot.length; v++, i += 3) {
    let slot = (grid[i] * 73856093 ^ grid[i + 1] * 19349663 ^ grid[i + 2] * 83492791) & mask;
    for (;; slot = (slot + 1) & mask) {
      const j = (table[slot] - 1) * 3;
      if (j < 0) {
        table[slot] = v + 1;
        spot[v] = count++;
        break;
      }
      if (grid[j] === grid[i] && grid[j + 1] === grid[i + 1] && grid[j + 2] === grid[i + 2]) {
        spot[v] = spot[j / 3];
        break;
      }
    }
  }
  return { spot, count };
}

const following = (h) => (h % 3 === 2 ? h - 2 : h + 1);

/**
 * The half-edges (triangle * 3 + corner) to draw as edge lines: where the mesh ends, where more
 * than two triangles meet, and where the surface turns by more than the crease angle. The turn is
 * measured between the surface normals on both sides, not between the flat triangles, so a
 * coarsely cut cylinder gets no lines along its length.
 */
function featureEdges(positions, normals, indices, bbox) {
  const { spot, count } = spotsOf(positions, bbox);
  // The first half-edge between two spots is kept in a chain at the lower one, with the higher one in \`far\`.
  const head = new Int32Array(count).fill(-1);
  const next = new Int32Array(indices.length);
  const far = new Int32Array(indices.length);
  // The other half-edge, which always comes later. Zero means boundary, -1 non-manifold.
  const mate = new Int32Array(indices.length);
  for (let h = 0; h < indices.length; h++) {
    const a = spot[indices[h]];
    const b = spot[indices[following(h)]];
    if (a === b) continue;
    const low = Math.min(a, b);
    const high = Math.max(a, b);
    let g = head[low];
    while (g >= 0 && far[g] !== high) g = next[g];
    if (g >= 0) mate[g] = mate[g] ? -1 : h;
    else {
      far[h] = high;
      next[h] = head[low];
      head[low] = h;
    }
  }
  const turned = (v, w) => normals[v * 3] * normals[w * 3] + normals[v * 3 + 1] * normals[w * 3 + 1] + normals[v * 3 + 2] * normals[w * 3 + 2] < CREASE_COS;
  const edges = [];
  for (let g = 0; g < indices.length; g++) {
    if (!far[g]) continue;
    if (mate[g] > 0) {
      const g0 = indices[g], g1 = indices[following(g)];
      const h0 = indices[mate[g]], h1 = indices[following(mate[g])];
      // The neighbour usually runs the other way along the edge.
      const same = spot[g0] === spot[h0];
      if (!turned(g0, same ? h0 : h1) && !turned(g1, same ? h1 : h0)) continue;
    }
    edges.push(g);
  }
  return edges;
}

/** The solid's own color, or else the one most of its faces have. */
function mainColor(color, paint) {
  if (color) return color.map(byte);
  const share = new Map();
  for (const tint of paint ?? []) share.set(tint, (share.get(tint) ?? 0) + 1);
  const plain = share.get(0) ?? 0;
  share.delete(0);
  const [best, triangles] = [...share].reduce((most, entry) => (entry[1] > most[1] ? entry : most), [0, 0]);
  return best && triangles >= plain ? rgbOf(best) : DEFAULT_COLOR.map(byte);
}

function bboxOf(positions) {
  const bbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    if (positions[i] < bbox[0]) bbox[0] = positions[i];
    if (positions[i] > bbox[3]) bbox[3] = positions[i];
    if (positions[i + 1] < bbox[1]) bbox[1] = positions[i + 1];
    if (positions[i + 1] > bbox[4]) bbox[4] = positions[i + 1];
    if (positions[i + 2] < bbox[2]) bbox[2] = positions[i + 2];
    if (positions[i + 2] > bbox[5]) bbox[5] = positions[i + 2];
  }
  return bbox;
}

/** Makes a mesh ready to be drawn, wherever parts with it stand: creases, normals, edge lines, and ranges with their indices. */
function prepareMesh(points, source, runs, output) {
  const { positions, indices, tints, paint } = splitCreases(points, source, runs);
  if (!indices.length) return null;
  const bbox = bboxOf(positions);
  const normals = computeNormals(positions, indices);
  const edges = featureEdges(positions, normals, indices, bbox);

  // Triangles in order, a new range whenever the next one would not fit. Its edges follow its triangles.
  const ranges = [];
  const local = new Int32Array(tints.length).fill(-1);
  let members = [];
  const packed = new Uint16Array(indices.length + edges.length * 2);
  let start = 0, cursor = 0, nextEdge = 0;
  const flush = (end) => {
    const lines = cursor;
    for (; edges[nextEdge] < end; nextEdge++) {
      packed[cursor++] = local[indices[edges[nextEdge]]];
      packed[cursor++] = local[indices[following(edges[nextEdge])]];
    }
    ranges.push([members, output.indexCount + start, lines - start, output.indexCount + lines, cursor - lines]);
    for (const v of members) local[v] = -1;
    members = [];
    start = cursor;
  };
  for (let t = 0; t < indices.length; t += 3) {
    if (members.length > MAX_RANGE_VERTICES - 3) {
      const fresh = new Set(indices.subarray(t, t + 3).filter((v) => local[v] < 0)).size;
      if (members.length + fresh > MAX_RANGE_VERTICES) flush(t);
    }
    for (let k = t; k < t + 3; k++) {
      const v = indices[k];
      if (local[v] < 0) local[v] = members.push(v) - 1;
      packed[cursor++] = local[v];
    }
  }
  flush(indices.length);
  output.indexBlocks.push(Buffer.from(packed.buffer));
  output.indexCount += cursor;
  return { positions, normals, tints, paint, bbox, ranges, triangles: indices.length / 3, written: {} };
}

/** Writes the vertices of a mesh and returns where each of its ranges begins. */
function writeVertices({ ranges, tints }, positions, normals, bbox, plain, output) {
  const grid = gridOf(positions, bbox, 65535);
  return ranges.map(([members]) => {
    const block = Buffer.allocUnsafe(members.length * VERTEX_BYTES);
    members.forEach((v, i) => {
      const at = i * VERTEX_BYTES;
      const rgb = tints[v] ? rgbOf(tints[v]) : plain;
      for (let axis = 0; axis < 3; axis++) {
        block.writeUInt16LE(grid[v * 3 + axis], at + axis * 2);
        block[at + 6 + axis] = Math.round(normals[v * 3 + axis] * 127);
        block[at + 9 + axis] = rgb[axis];
      }
    });
    output.vertexBlocks.push(block);
    output.vertexCount += members.length;
    return output.vertexCount - members.length;
  });
}

/** One part: a mesh at a place, which is none, [x, y, z] for a move, or the three rows of a turn, each with its move at the end. */
function addPart(mesh, color, place, output) {
  const plain = mainColor(color, mesh.paint);
  let bbox, starts;
  if (place?.length === 12) {
    const turned = (from, moves) => {
      const to = new Float32Array(from.length);
      for (let i = 0; i < to.length; i++) {
        const axis = i % 3, v = i - axis, row = axis * 4;
        to[i] = place[row] * from[v] + place[row + 1] * from[v + 1] + place[row + 2] * from[v + 2] + moves * place[row + 3];
      }
      return to;
    };
    const positions = turned(mesh.positions, 1);
    bbox = bboxOf(positions);
    starts = writeVertices(mesh, positions, turned(mesh.normals, 0), bbox, plain, output);
  } else {
    // A place on the grid is told from the corner of the part's box, so equal parts that are not turned share their vertices.
    bbox = place ? mesh.bbox.map((value, i) => value + place[i % 3]) : mesh.bbox;
    starts = mesh.written[plain] ??= writeVertices(mesh, mesh.positions, mesh.normals, mesh.bbox, plain, output);
  }
  return { color: plain, bbox: bbox.map(round), triangles: mesh.triangles, ranges: mesh.ranges.map(([members, ...indices], i) => [starts[i], members.length, ...indices]) };
}

/**
 * Reads what freecad-step.py wrote and packs one solid at a time. Each block is [JSON bytes, vertices,
 * triangles], then the JSON [labels from the outermost assembly in, color, place, mesh, assemblies]. The mesh is the
 * number of an earlier one, or the color runs of a new one: its float32 coordinates and uint32 indices follow.
 * The assemblies are what tells those with the same label apart. An empty JSON stands for a part without a surface.
 */
function readModel(file) {
  const output = { vertexBlocks: [], indexBlocks: [], vertexCount: 0, indexCount: 0 };
  const parts = [], meshes = [];
  let skipped = 0;
  const bbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const nodeOf = (name) => ({ name: cleanName(name), parts: [], children: [] });
  let tree = nodeOf("");
  const groups = new Map([[tree, new Map()]]);
  const fd = fs.openSync(file, "r");
  try {
    let remaining = fs.fstatSync(fd).size;
    const read = (target) => {
      if (target.byteLength > remaining) throw new Error("Incomplete native mesh");
      for (let offset = 0; offset < target.byteLength;) {
        const count = fs.readSync(fd, target, offset, target.byteLength - offset);
        if (!count) throw new Error("Incomplete native mesh");
        offset += count;
      }
      remaining -= target.byteLength;
      return target;
    };
    while (remaining) {
      const [length, vertices, triangles] = read(new Uint32Array(3));
      if (length + (vertices + triangles) * 12 > remaining) throw new Error("Incomplete native mesh");
      const [labels, color, place, known, within = labels] = JSON.parse(read(Buffer.allocUnsafe(length)).toString());
      if (Array.isArray(known)) meshes.push(prepareMesh(read(new Float32Array(vertices * 3)), read(new Uint32Array(triangles * 3)), known, output));
      const mesh = meshes[Array.isArray(known) ? meshes.length - 1 : known];
      if (!mesh) {
        skipped++;
        continue;
      }
      const part = addPart(mesh, color, place, output);
      let node = tree;
      labels.slice(0, -1).forEach((label, i) => {
        const known = groups.get(node), key = within[i];
        if (!known.has(key)) {
          known.set(key, nodeOf(label));
          groups.set(known.get(key), new Map());
          node.children.push(known.get(key));
        }
        node = known.get(key);
      });
      const id = parts.length;
      const leaf = nodeOf(labels.at(-1));
      leaf.parts.push(id);
      node.children.push(leaf);
      parts.push({ id, name: leaf.name || `Part ${id + 1}`, ...part });
      for (let axis = 0; axis < 3; axis++) {
        bbox[axis] = Math.min(bbox[axis], part.bbox[axis]);
        bbox[axis + 3] = Math.max(bbox[axis + 3], part.bbox[axis + 3]);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  if (!parts.length) throw new UserError(tr("Couldn't generate displayable mesh from STEP."));
  // Wrappers without a name around a single product say nothing.
  while (!tree.name && !tree.parts.length && tree.children.length === 1) tree = tree.children[0];
  return { output, parts, tree, bbox, skipped };
}

/** The Python of the newest FreeCAD. Its setup puts it in Program Files, or for one user only in a folder of theirs. */
function freeCadPython(env = process.env) {
  if (process.platform !== "win32") return;
  const inside = (root) => {
    try { return fs.readdirSync(root).filter((name) => /^FreeCAD(?: [0-9.]+)?$/i.test(name)).map((name) => [name, path.join(root, name, "bin", "python.exe")]); }
    catch { return []; }
  };
  return [env.ProgramFiles || "C:/Program Files", env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs")].flatMap((root) => root ? inside(root) : [])
    .sort(([a], [b]) => b.localeCompare(a, "en", { numeric: true })).map(([, file]) => file)
    .find((file) => fs.existsSync(file) && fs.existsSync(path.join(path.dirname(file), "FreeCAD.pyd")));
}

async function writeModel({ output, parts, tree, bbox, skipped }, outDir) {
  const vertexBytes = output.vertexCount * VERTEX_BYTES;
  const indexBytes = output.indexCount * 2;
  const details = Buffer.from(JSON.stringify({ parts, tree }));
  const meta = {
    format: "paseo-step-mesh",
    version: 1,
    unit: "mm",
    bbox,
    skipped,
    vertex: { offset: 0, count: output.vertexCount },
    index: { offset: vertexBytes, count: output.indexCount },
    details: [vertexBytes + indexBytes, details.length],
  };
  await require("./binary.cjs")(outDir, [...output.vertexBlocks, ...output.indexBlocks, details], [[vertexBytes, VERTEX_BYTES], [indexBytes, 2], [details.length, 1]], meta);
  fs.writeFileSync(path.join(outDir, "meta.json"), JSON.stringify(meta));
}

/** FreeCAD that is running, for one file. It takes longer to start than to read many a part. */
let waiting;
function startFreeCad(python) {
  const child = spawn(python, ["-I", path.join(__dirname, "freecad-step.py"), "--wait"], { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
  child.stdin.on("error", () => {});
  // While it waits it does not keep this program from ending, and ends with it.
  child.unref();
  child.stdin.unref();
  const done = new Promise((resolve, reject) => {
    child.on("error", reject).on("close", (code) => {
      if (waiting?.child === child) waiting = undefined;
      return code === 0 ? resolve() : reject(Error(`FreeCAD ${code}`));
    });
  });
  done.catch(() => {});
  return { child, done };
}
/** Has FreeCAD running. Windows or security software now and then lets no program start for some seconds. */
async function getReady() {
  const python = freeCadPython();
  if (!python) throw new UserError(tr("FreeCAD not found. Install FreeCAD on this PC."));
  for (let end = Date.now() + 15_000, wait = 200; ; wait = Math.min(wait * 2, 1000)) {
    try {
      return waiting ??= startFreeCad(python);
    } catch (error) {
      if (!/^(EPERM|EBUSY)$/.test(error?.code || "") || Date.now() >= end) throw error;
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}

async function convert(input, outDir) {
  validateInput(input);
  // All that goes between here and FreeCAD, and between FreeCAD and its helpers.
  const work = path.join(outDir, "freecad"), temp = path.join(work, "mesh.bin");
  let model;
  try {
    fs.mkdirSync(work, { recursive: true });
    const source = readable(path.resolve(input), path.join(work, "source.step")), { child, done } = await getReady();
    waiting = undefined;
    child.ref();
    // Each meshing helper is another FreeCAD process. Leave memory for the import itself.
    const helpers = Math.max(0, Math.min(3, Math.floor(os.cpus().length / 3), Math.floor(os.freemem() / 2 ** 30) - 1));
    // No time limit here: it would leave the helpers running. The server ends all of them.
    child.stdin.end(`${JSON.stringify([source, temp, helpers])}\n`);
    await done;
    model = readModel(temp);
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(tr("FreeCAD couldn't read STEP geometry. Check the source file."));
  } finally {
    // What security software has open stays until the server deletes the whole folder.
    try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
  }
  await writeModel(model, outDir).catch((error) => {
    throw new UserError(tr("Couldn't save conversion output: {0}", error.message));
  });
  return { ok: true };
}

const messageOf = (error) => (error instanceof UserError ? error.message : tr("Couldn't convert STEP file: {0}", String(error?.message || error).slice(0, 200)));

module.exports = { freeCadPython, readModel, writeModel, validateInput };

if (require.main === module) require("./run.cjs")(convert, messageOf, getReady);
