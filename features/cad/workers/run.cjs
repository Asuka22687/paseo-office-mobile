// How the converters run: `node <converter> <input path> <output dir>` for one file, or `node <converter> --wait` for one
// after the other. Then each line of standard input is such a pair in JSON, and the program ends with its input.
//
// Each file is answered with one JSON object as a line of its own: {"ok":true,...} or {"error":"<message for the user, in Korean>"}.
// With "last" in it the program takes no more files.
"use strict";

const { createInterface } = require("node:readline"), { setFlagsFromString } = require("node:v8"), { runInNewContext } = require("node:vm");

/** A program that has grown beyond this ends after its answer, which gives the memory back. */
const MAX_BYTES = 600 * 1024 * 1024;

/**
 * Each LibreDWG has a gigabyte of memory to itself. V8 does not count that, and Windows does not show it as used: a program that waited held
 * those of all drawings before, and nothing was left to others (3 GB after three small ones, 2026-12-27).
 */
function giveBack() {
  setFlagsFromString("--expose-gc");
  runInNewContext("gc")();
}

/** `messageOf` tells what an error means to the user. `getReady` does what every file needs, before there is one. */
module.exports = async function run(convert, messageOf, getReady) {
  const answer = (result) => new Promise((done) => process.stdout.write(`\n${JSON.stringify(result)}\n`, done));
  // Whatever goes wrong, the caller gets an answer.
  process.on("uncaughtException", (error) => answer({ error: messageOf(error), last: true }).then(() => process.exit(1)));
  const run = (files) => convert(...files).catch((error) => ({ error: messageOf(error) }));
  const files = process.argv.slice(2);
  if (files[0] !== "--wait") await answer(await run(files));
  else {
    getReady().catch(() => {});
    for await (const line of createInterface({ input: process.stdin })) {
      const result = await run(JSON.parse(line)), last = process.memoryUsage.rss() > MAX_BYTES;
      await answer({ ...result, last });
      if (last) break;
      giveBack();
      getReady().catch(() => {});
    }
    process.stdin.destroy();
  }
  // Paseo's own Node may end at once. Node itself crashes on Windows when it is told to while LibreDWG's code is still being
  // compiled, and the drawing would count as failed; there the program ends by itself.
  if (process.versions.electron) process.exit(0);
};
