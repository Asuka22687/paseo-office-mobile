// STEP and DWG share this writer. Both files must be complete before publishing metadata.
"use strict";
const { createWriteStream } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
const { createGzip } = require("node:zlib");

/** Bytes held at once while regrouping. */
const MAX_RUN = 32 * 1024 * 1024;
const MIN_GZIP = 32 * 1024;

/**
 * Records with all their first bytes together, then all their second bytes and so on, each as the
 * difference from the record before. Neighbouring coordinates and indices are alike, so a 3D model
 * becomes a third of its plain gzip. `inflateViewer` in kit/frames/transfer.js puts them back.
 */
function regroup(records, stride) {
  // Text and flags pack best as they are.
  if (stride === 1) return records;
  const out = Buffer.allocUnsafe(records.length);
  let at = 0;
  for (let plane = 0; plane < stride; plane++) {
    for (let i = plane, last = 0; i < records.length; i += stride) {
      out[at++] = records[i] - last;
      last = records[i];
    }
  }
  return out;
}

/** The blocks laid end to end, cut into the runs and each run regrouped. */
function* regrouped(blocks, runs) {
  let next = 0;
  let run = null;
  let used = 0;
  for (let block of blocks) {
    while (block.length) {
      run ??= Buffer.allocUnsafe(runs[next][0]);
      const copied = block.copy(run, used);
      used += copied;
      block = block.subarray(copied);
      if (used < run.length) continue;
      yield regroup(run, runs[next++][1]);
      run = null;
      used = 0;
    }
  }
}

/** `columns` describes the blocks laid end to end as [bytes, bytes per record] pairs, none of them empty. */
module.exports = async function writeBinary(outDir, blocks, columns, meta) {
  const bytes = columns.reduce((sum, [length]) => sum + length, 0);
  if (blocks.reduce((sum, block) => sum + block.length, 0) !== bytes) throw Error("Invalid CAD section lengths");
  meta.bytes = bytes;
  const compressed = path.join(outDir, "data.gz");
  const runs = [];
  for (let [left, stride] of columns) {
    const most = MAX_RUN - (MAX_RUN % stride);
    for (; left > 0; left -= most) runs.push([Math.min(left, most), stride]);
  }
  await Promise.all([
    pipeline(blocks, createWriteStream(path.join(outDir, "data.bin"))),
    bytes > MIN_GZIP && pipeline(regrouped(blocks, runs), createGzip(), createWriteStream(compressed)),
  ]);
  if (bytes <= MIN_GZIP) return;
  const { size } = await fs.stat(compressed);
  if (size < bytes * 0.92) Object.assign(meta, { gzipBytes: size, runs });
  else await fs.rm(compressed);
};
