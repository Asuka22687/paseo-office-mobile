// Paseo runs this from paseo-plugin.json after it downloads the plugin from Git (install and update).
// It replaces the two entry files with their bundles, so it must never run in a development checkout.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
// Paseo checks out a commit without a branch.
if (spawnSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: root, windowsHide: true }).status !== 1)
  throw Error("Don't run this from a dev folder. It only runs when Paseo installs or updates from Git.");

if (process.platform === "win32")
  execFileSync(process.execPath, [path.join(__dirname, "engine.cjs")], { cwd: root, windowsHide: true, stdio: "inherit" });

const build = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true }).trim();
const files = require("./bundle.cjs")(build);
for (const [file, text] of files) fs.writeFileSync(path.join(root, file), text);
fs.writeFileSync(path.join(root, "workers", ".build"), build);
console.log(`${build.slice(0, 8)}: ${files.map(([file, text]) => `${file} ${text.length}`).join(", ")}`);
