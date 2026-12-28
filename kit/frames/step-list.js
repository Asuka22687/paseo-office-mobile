// The list of parts beside the model.
"use strict";

// ---------------------------------------------------------------------------------------------
// The parts list

let filter = "";
let groupRows = []; // nodes with a row on screen
const MANY_PARTS = 400; // above this, groups start closed
const MOST_ROWS = 600; // rows a search shows

const icon = name => `<svg class="ic"><use href="#i-${name}"/></svg>`;

function element(tag, className, ...children) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

/** The converter's tree with links both ways. */
function linkTree({ name, parts: ids, children }, parent) {
  const node = { name, parent, own: ids.map(id => parts[id]), row: null, open: !parent || parts.length <= MANY_PARTS };
  for (const part of node.own) part.node = node;
  node.children = children.map(child => linkTree(child, node));
  node.all = [...node.own, ...node.children.flatMap(child => child.all)];
  return node;
}

/** A product of one part is that part's own row. */
const single = node => node.children.length === 0 && node.own.length === 1;

function rowOf(kind, depth, ...children) {
  const row = element("div", `row ${kind}`, ...children, element("button", "eye"));
  row.style.paddingLeft = `${6 + depth * 16}px`;
  return row;
}

function paintEye(row, shown, label) {
  row.lastChild.innerHTML = icon(shown ? "eye" : "eye-off");
  row.lastChild.setAttribute("aria-label", label);
}

function partRow(part, depth) {
  const swatch = element("span", "sw");
  swatch.style.background = css(part.color);
  part.row = rowOf("part", depth, element("span", "twist"), swatch, element("span", "nm", part.name));
  part.row.item = part;
  paintRow(part);
  return part.row;
}

function paintRow({ row, visible, id, name }) {
  if (!row) return;
  row.classList.toggle("off", !visible);
  row.classList.toggle("sel", id === selected);
  paintEye(row, visible, `${name} ${visible ? tr("Hide") : tr("Show##2")}`);
}

function groupRow(node, depth) {
  const twist = element("span", "twist");
  twist.innerHTML = icon("chevron");
  node.row = rowOf("group", depth, twist, element("span", "nm", node.name || tr("Untitled assembly"), element("small", "", node.all.length)));
  node.row.groupNode = node;
  groupRows.push(node);
  paintGroup(node);
  return node.row;
}

function paintGroup({ row, all, open, name }) {
  const shown = all.filter(part => part.visible).length;
  row.classList.toggle("off", shown === 0);
  row.classList.toggle("some", shown > 0 && shown < all.length);
  row.classList.toggle("open", open);
  paintEye(row, shown, tr("{1} all in {0}", name || tr("Untitled assembly"), shown ? tr("Hide") : tr("Show##2")));
}

function renderList() {
  groupRows = [];
  for (const part of parts) part.row = null;
  const rows = document.createDocumentFragment();
  if (filter) {
    const found = parts.filter(part => part.name.toLowerCase().includes(filter));
    rows.append(...found.slice(0, MOST_ROWS).map(part => partRow(part, 0)));
    if (!found.length) rows.append(element("div", "note", tr("No matching part names.")));
    else if (found.length > MOST_ROWS) rows.append(element("div", "note", tr("{0} more not shown. Refine your search.", found.length - MOST_ROWS)));
  } else if (tree) {
    const add = (node, depth) => {
      if (single(node)) return rows.append(partRow(node.own[0], depth));
      // Only the outermost assembly can lack a name.
      const titled = node.name || node.parent;
      if (titled) rows.append(groupRow(node, depth));
      if (titled && !node.open) return;
      const inner = titled ? depth + 1 : depth;
      for (const part of node.own) rows.append(partRow(part, inner));
      for (const child of node.children) add(child, inner);
    };
    add(tree, 0);
    if (meta.skipped) rows.append(element("div", "note", tr("{0} {0|object|objects} without faces can't be shown.", meta.skipped)));
  }
  $("list").replaceChildren(rows);
}

function refreshRows() {
  parts.forEach(paintRow);
  groupRows.forEach(paintGroup);
}

/** Scrolls the list to a part's row, opening the groups it is in. */
function revealRow(id) {
  if ($("panel").classList.contains("hide")) return;
  const part = parts[id];
  if (!part.row) {
    if (filter) return;
    for (let { node } = part; node; node = node.parent) node.open = true;
    renderList();
  }
  const list = $("list"), box = list.getBoundingClientRect(), at = part.row.getBoundingClientRect();
  if (at.top < box.top || at.bottom > box.bottom) list.scrollTop += at.top - box.top - (box.height - at.height) / 2;
}

function setListOpen(open) {
  const panel = $("panel");
  if (panel.classList.contains("hide") === !open) return;
  panel.classList.toggle("hide", !open);
  app.classList.toggle("listing", open);
  $("toolList").classList.toggle("on", open);
  if (inspect) inspect.close();
  closeMenu();
  if (open) {
    renderList();
    if (selected >= 0) revealRow(selected);
  }
  // The stage changes size; the next frame follows it.
  requestRender();
}

click("list", event => {
  const row = event.target.closest(".row");
  if (!row) return;
  const { groupNode: node, item: part } = row, list = $("list");
  const hiding = event.target.closest(".eye");
  if (hiding) setVisible(node ? node.all : [part], node ? !node.all.some(p => p.visible) : !part.visible);
  else if (part) select(part.id === selected ? -1 : part.id, false);
  else {
    node.open = !node.open;
    const top = list.scrollTop;
    renderList();
    list.scrollTop = top;
  }
});
on($("search"), "input", () => {
  filter = $("search").value.trim().toLowerCase();
  renderList();
  $("list").scrollTop = 0;
});
