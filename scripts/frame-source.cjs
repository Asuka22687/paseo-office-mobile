const fs = require("node:fs");
const path = require("node:path");
const { buildSync, transformSync } = require("esbuild");

const root = path.join(__dirname, "..");
/** Where the pages are: a feature's own, and in the kit those that several use. No two files have the same name. */
const folders = ["kit", ...fs.readdirSync(path.join(root, "features")).map(name => "features/" + name)].map(owner => owner + "/frames").filter(folder => fs.existsSync(path.join(root, folder)));
const locate = file => path.join(root, folders.find(folder => fs.existsSync(path.join(root, folder, file))) ?? "kit/frames", file);

// Paseo frames have no network access. Inline local scripts identically in tests and releases.
const read = file => fs.readFileSync(locate(file), "utf8").replace(/\r\n/g, "\n");
// Each script travels as text. Without a module format esbuild keeps globals shared between script tags.
// What the page shares with the server and the tests, as one global.
const api = () => buildSync({ stdin: { contents: 'export * from "./tailremote"; export * from "./channel";', resolveDir: path.join(root, "features/remote/shared") },
  bundle: true, write: false, minify: true, format: "iife", globalName: "Remote", target: "es2020" }).outputFiles[0].text;
const inlineScript = file => file === "remote-api.js" ? api() : transformSync(read(file), { minify: true, target: "es2020" }).code.trim();
module.exports = file => read(file).replace(/<script src="([\w-]+\.js)"><\/script>/g,
  (_, script) => `<script>${inlineScript(script)}</script>`);
Object.assign(module.exports, { inlineScript, read, folders });
