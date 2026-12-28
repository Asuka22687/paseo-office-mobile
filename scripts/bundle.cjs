// Paseo checks and compiles both entry files on every start, with TypeScript and esbuild. That took
// 35 seconds with every module, and still one second for a server bundled into one file. So the server entry
// only loads the real server from workers/, and that loads the WebRTC relay of remote control when it is needed.
const { existsSync } = require("node:fs"), path = require("node:path");
const { buildSync } = require("esbuild");
const buildFrames = require("./build-frames.cjs");

const root = path.resolve(__dirname, "..");
const SHARED = ["@getpaseo/plugin", "zod"];
const RELAY = "features/remote/server/relay.ts", SERVER_FILE = "server.cjs";
const NODE = { format: "cjs", platform: "node", target: "node20" };
/** esbuild leaves the letters of a regular expression as they are, and with a single one of Hangul V8 and Hermes keep the whole text at two bytes a letter. */
const narrow = text => text.replace(/[^\x00-\x7f]/g, letter => "\\u" + letter.charCodeAt(0).toString(16).padStart(4, "0"));
const pack = options => narrow(buildSync({ absWorkingDir: root, bundle: true, write: false, minify: true, legalComments: "inline", logLevel: "warning", ...options }).outputFiles[0].text);

// Only Paseo's own `require` has its modules. They are handed on to the server file.
const LOADER = `import { createRequire } from "node:module";
import { workerPath } from "./core/server/workers";
const host = { ${SHARED.map(name => `"${name}": require("${name}")`)} };
const file = workerPath("${SERVER_FILE}"), load = createRequire(file);
export default load(file)(name => host[name] ?? load(name)).default;`;

/** The files of an install. `build` marks the server code with the install it belongs to. */
module.exports = function bundle(build) {
  buildFrames();
  const define = { PLUGIN_RELAY: JSON.stringify("remote/relay.cjs"), ...(build && { PLUGIN_BUILD: JSON.stringify(build) }) };
  const server = pack({ ...NODE, entryPoints: ["index.server.ts"], external: SHARED, define });
  return [
    // Static imports stay real imports, as Paseo's own pass turns them into host modules.
    ["index.client.tsx", pack({ entryPoints: ["index.client.tsx"], format: "esm", platform: "neutral", target: "es2020", mainFields: ["module", "main"], jsx: "automatic",
      external: [...SHARED, "@getpaseo/plugin/*", "@tanstack/react-query", "react", "react/*", "react-native"] })],
    ["index.server.ts", pack({ ...NODE, stdin: { contents: LOADER, resolveDir: root }, external: SHARED, define,
      // It says nothing but that its folder is missing, and is read on every start: the Korean stays out.
      loader: { ".ko.ts": "empty" }, logOverride: { "import-is-undefined": "silent" } })],
    // The parentheses make V8 compile it in one go. Without them it reads it all twice.
    ["workers/" + SERVER_FILE, `module.exports = (function(require) { const module = { exports: {} }, exports = module.exports;\n${server}\nreturn module.exports; });\n`],
    ...existsSync(path.join(root, RELAY)) ? [["features/remote/workers/relay.cjs", pack({ ...NODE, entryPoints: [RELAY] })]] : [],
  ];
};
