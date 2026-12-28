// What a page says. The code and the page itself have it in English. `WORDS` is set by kit/speaking.ts and has the same in the language of the app.
const WORDS = window.WORDS || {};
const tr = (text, ...args) => (WORDS[text] ?? text.replace(/##.*$/s, "")).replace(/\{(\d)(?:\|([^|{}]*)\|([^|{}]*))?\}/g,
  (_, at, one, many) => one === undefined ? String(args[at]) : String(args[at]) === "1" ? one : many);
if (window.WORDS) {
  for (const element of document.body.querySelectorAll("*")) {
    for (const name of ["aria-label", "title", "placeholder", "data-name"]) {
      const words = WORDS[element.getAttribute(name)];
      if (words) element.setAttribute(name, words);
    }
    for (const node of element.childNodes) {
      const words = node.nodeType === 3 && !/^(?:SCRIPT|STYLE)$/.test(element.tagName) && WORDS[node.data.trim()];
      if (words) node.data = words;
    }
  }
}
