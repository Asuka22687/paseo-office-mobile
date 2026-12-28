// What a converter says when it cannot go on, in the language that the plugin starts it with. The code has it in English, and ko.json the Korean.
"use strict";

const words = /^ko\b/i.test(process.env.PASEO_OFFICE_LANGUAGE ?? "") ? require("./ko.json") : {};
const tr = (text, ...args) => (words[text] ?? text.replace(/##.*$/s, "")).replace(/\{(\d)(?:\|([^|{}]*)\|([^|{}]*))?\}/g,
  (_, at, one, many) => one === undefined ? String(args[at]) : String(args[at]) === "1" ? one : many);
/** What was left out of a drawing, whose name is kept in English, some with a name of the drawing in it. frames/drawing.js does the same. */
const said = name => {
  const [, front, end] = /^(.+?)( \(.+\))$/.exec(name) ?? [], [, head, inside] = /^(.+?\()(.+)\)$/.exec(name) ?? [];
  return words[name] ?? (words["{0}" + end] ? tr("{0}" + end, tr(front)) : words[head + "{0})"] ? tr(head + "{0})", inside) : name);
};
module.exports = { said, tr };
