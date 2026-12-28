import { createHash } from "node:crypto";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { EXCEL_EXTENSIONS } from "../../../core/shared/file-types";
import { type Drawing } from "../shared";
import { officeCacheDir, pruneOlderThan, touchCache } from "../../../core/server/cache";
import { ANY_LOCK, assertPlainOfficeFile, checkVersion } from "../../../core/server/office/files";
import { runOffice } from "../../../core/server/office/runner";
import type { Book, OpenBook } from "./book";
import { type Attributes, element, elements, NONE } from "./xml";
import { t } from "../../../core/shared/words";

/** A drawing as read from the file. One that no cell holds has its place in pixels from the sheet's corner. */
export type RawDrawing = Drawing & { at?: [number, number] };
/** A chart or a shape on a sheet. Excel draws it; the file only says where it is and what it is called. */
export interface ChartRef { sheet: string; name: string }

const EMU_PER_PX = 9525;
const THEME_NAMES: Record<string, number> = { bg1: 0, lt1: 0, tx1: 1, dk1: 1, bg2: 2, lt2: 2, tx2: 3, dk2: 3, accent1: 4, accent2: 5, accent3: 6, accent4: 7, accent5: 8, accent6: 9, hlink: 10, folHlink: 11 };

/** The pictures, lines, shapes and charts of a sheet, in the order they lie on each other. */
export function readDrawings(xml: string, links: Map<string, { path: string }>, theme: string[], { sheet, index, media, charts }: { sheet: string; index: number; media: Book["media"]; charts: Map<string, ChartRef> }): RawDrawing[] {
  const found: RawDrawing[] = [], px = (value: string | undefined) => Number(value ?? 0) / EMU_PER_PX;
  const color = (part: { inner: string } | undefined) => {
    const [, kind, value] = /<(?:\w+:)?(srgb|scheme)Clr val="(\w+)"/.exec(part?.inner ?? "") ?? [];
    return kind === "srgb" ? "#" + value.toUpperCase() : theme[THEME_NAMES[value]] && "#" + theme[THEME_NAMES[value]];
  };
  const corner = (part: { inner: string }): Drawing["from"] => {
    const number = (name: string) => element(part.inner, name)?.inner;
    return [Number(number("row") ?? 0), px(number("rowOff")), Number(number("col") ?? 0), px(number("colOff"))];
  };
  for (const { inner } of elements(xml, "twoCellAnchor|oneCellAnchor|absoluteAnchor")) {
    // A group places what is in it in its own way, and is drawn as one.
    const [kind] = /(?<=<(?:\w+:)?)(?:grpSp|pic|cxnSp|sp|graphicFrame)(?=[\s>])/.exec(inner) ?? [], shape = kind && element(inner, kind), about = element(shape ? shape.inner : "", "cNvPr");
    if (!shape || !about || /^(1|true)$/.test(about.hidden ?? "")) continue;
    const from = element(inner, "from"), to = element(inner, "to"), pos = element(inner, "pos");
    // The size of the anchor, not that of something in the shape.
    const size: Attributes | undefined = element(inner.slice(0, inner.search(/<(?:\w+:)?(?:grpSp|pic|cxnSp|sp|graphicFrame|AlternateContent)\b/)), "ext");
    if (!to && !size) continue;
    const drawing: RawDrawing = {
      kind: "image", from: from ? corner(from) : [0, 0, 0, 0], to: to && corner(to), ext: to ? undefined : [px(size?.cx), px(size?.cy)], at: from ? undefined : [px(pos?.x), px(pos?.y)],
    };
    const { rot, flipH, flipV, inner: place = "" } = element(shape.inner, "xfrm") ?? NONE, turn = ((Number(rot ?? 0) / 60_000) % 360 + 360) % 360, form = element(shape.inner, "prstGeom")?.prst ?? "";
    // One without a ground or words of its own marks what is below it, which has to stay sharp.
    const [ground] = (element(shape.inner, "spPr")?.inner ?? "").split(/<(?:\w+:)?ln\b/), empty = ground.includes("noFill") || !/Fill\b/.test(ground) && !Number(element(shape.inner, "fillRef")?.idx);
    if (kind === "sp" && empty && /^(?:rect|roundRect|ellipse)$/.test(form) && !/<(?:\w+:)?t>[^<]/.test(shape.inner)) drawing.around = form === "ellipse" ? "oval" : "rect";
    else if (kind !== "pic" && kind !== "cxnSp") {
      if (!about.name) continue;
      const { x, y } = element(place, "off") ?? NONE, { cx, cy } = element(place, "ext") ?? NONE, angle = turn * Math.PI / 180, cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
      const wide = px(cx) * cos + px(cy) * sin, high = px(cx) * sin + px(cy) * cos, more = Math.min(wide, high) < 8 ? 20 / 3 : 0;
      // Excel's picture of a turned or a flat one takes more room than its anchor, as far as there is a sheet: Room in workers/office.cs.
      if ((wide || high) && (turn % 90 || more)) {
        const left = px(x) + (px(cx) - wide) / 2 - more, top = px(y) + (px(cy) - high) / 2 - more, at: [number, number] = [Math.max(0, left), Math.max(0, top)];
        Object.assign(drawing, { from: [0, 0, 0, 0], to: undefined, at, ext: [left + wide + 2 * more - at[0], top + high + 2 * more - at[1]] });
      }
      charts.set(drawing.image = `chart-${index}-${found.length}`, { sheet, name: about.name });
      found.push(drawing);
      continue;
    }
    if (turn) drawing.rot = turn;
    if (flipH === "1") drawing.flipH = true;
    if (flipV === "1") drawing.flipV = true;
    if (kind === "pic") {
      const path = links.get(element(shape.inner, "blip")?.embed ?? "")?.path;
      if (!path) continue;
      // It becomes a file name, and a zip may hold "..\\..\\name".
      media.set(drawing.image = `${index}-${basename(path).replace(/[\\/:*?"<>|]/g, "_")}`, path);
      const { l, t, r, b } = element(shape.inner, "srcRect") ?? NONE, crop = [l, t, r, b].map(cut => Math.max(0, Number(cut ?? 0) / 100_000)) as Drawing["from"];
      if (crop.some(cut => cut) && crop[0] + crop[2] < 1 && crop[1] + crop[3] < 1) drawing.crop = crop;
    } else {
      drawing.kind = "line";
      const stroke = element(shape.inner, "ln"), arrow = (end: string) => (element(stroke?.inner ?? "", end)?.type ?? "none") !== "none";
      if (stroke && element(stroke.inner, "noFill")) continue;
      drawing.color = color(stroke) ?? color(element(shape.inner, "lnRef")) ?? "#000000";
      drawing.width = Math.max(1, px(stroke?.w ?? "9525"));
      if (arrow("headEnd")) drawing.headArrow = true;
      if (arrow("tailEnd")) drawing.tailArrow = true;
      if (form.startsWith("bentConnector")) drawing.elbow = true;
    }
    found.push(drawing);
  }
  return found;
}

/** Gives what no cell holds a cell to start from, now that the sizes of the grid are known. */
export function anchorDrawings(drawings: RawDrawing[], colWidths: number[], rowHeights: number[]): Drawing[] {
  const locate = (sizes: number[], rest: number): [number, number] => {
    let index = 0;
    while (index < sizes.length - 1 && rest >= sizes[index]) rest -= sizes[index++];
    return [index, rest];
  };
  return drawings.map(({ at, ...drawing }) => at ? { ...drawing, from: [...locate(rowHeights, at[1]), ...locate(colWidths, at[0])] } : drawing);
}
/** How many rows and columns a drawing needs, so that the grid makes room for it. */
export function drawingExtent({ from, to, ext: [width, height] = [0, 0], at: [x, y] = [0, 0] }: RawDrawing, col: number, row: number): [number, number] {
  return to ? [to[0] + 1, to[2] + 1] : [from[0] + Math.ceil((from[1] + y + height) / (row || 20)) + 1, from[2] + Math.ceil((from[3] + x + width) / (col || 64)) + 1];
}

// ---- Pictures for phones

export interface Picture { mime: string; data: Buffer | string }
/** Finds a picture by its id, as soon as it is made. */
export type Pictures = (id: string) => Promise<Picture | undefined>;
/** Bumped whenever the copies change, so older cached copies are made again. */
const CACHE_VERSION = "v4";
/** Sharp when zoomed in a little, and never larger than this. */
const SHOWN_FACTOR = 2.5, MIN_EDGE_PX = 400, MAX_EDGE_PX = 1600;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp" };
const mimeOf = (name: string) => MIME[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];
/** One that workers/office.cs made, which are all of two kinds. */
export function pictureFrom(told: string): Picture {
  const data = Buffer.from(told, "base64");
  return { mime: data[0] === 0xff ? MIME.jpg : MIME.png, data };
}

/** Pictures of a workbook that Office makes in one run, once per version of the workbook. Those of a locked one are only kept in memory. */
async function drawn({ path, version, password }: OpenBook, what: string, work: "shapes" | "scale", items: { id: string }[]): Promise<Pictures> {
  const root = officeCacheDir("xl-images"), dir = join(root, createHash("sha1").update([CACHE_VERSION, path, version.mtimeMs, version.size, what].join("|")).digest("hex").slice(0, 20));
  const names = password ? [] : await readdir(dir).catch((): string[] => []);
  if (names.includes("done")) {
    void touchCache(dir);
    return async id => { const name = names.find(name => name === id + ".png" || name === id + ".jpg"); return name ? { mime: mimeOf(name), data: join(dir, name) } : undefined; };
  }
  if (!password) await mkdir(dir, { recursive: true });
  const wanted = new Set<string>(), byNeed = (a: { id: string }, b: { id: string }) => Number(wanted.has(b.id)) - Number(wanted.has(a.id));
  // Those that show come first, which are known by the time Office begins, and from then on in the order they are asked for.
  const office = runOffice(work, { path, password, get items() { return items.sort(byNeed); } }, { lane: work === "shapes" ? "excel" : undefined, before: () => assertPlainOfficeFile(path, EXCEL_EXTENSIONS, t("Excel"), version, ANY_LOCK) });
  const made = new Map(items.map(({ id }) => [id, office.told<string | null>(id, true).then(async (told): Promise<Picture | undefined> => {
    checkVersion(await stat(path), version);
    const picture = told ? pictureFrom(told) : undefined, file = join(dir, `${id}.${picture?.mime === MIME.jpg ? "jpg" : "png"}`);
    if (!picture || password) return picture;
    await writeFile(file, picture.data);
    return { ...picture, data: file };
  })]));
  void Promise.all([office.done, ...made.values()]).then(async () => {
    if (password) return;
    await writeFile(join(dir, "done"), "");
    await pruneOlderThan(root);
  }).catch(() => {});
  return async id => { wanted.add(id); office.ask(id); return made.get(id); };
}

/** The charts and shapes of a sheet in one run of Excel. One it could not draw is missing. */
export async function drawCharts(book: OpenBook, index: number): Promise<Pictures> {
  if (process.platform !== "win32") throw new Error(t("Charts and shapes require Excel on a Windows PC."));
  return drawn(book, `charts ${index}`, "shapes", [...book.charts].filter(([id]) => id.startsWith(`chart-${index}-`)).map(([id, chart]) => ({ id, ...chart })));
}

/** The pictures of a sheet as large as a phone needs them. Without Windows, and for a locked workbook, those a phone can show go out as they are. */
export async function preparePictures(book: OpenBook, index: number): Promise<Pictures> {
  const { drawings, colWidths, rowHeights } = (await book.sheet(index)).info, edges = new Map<string, number>();
  for (const drawing of drawings) if (book.media.has(drawing.image ?? "")) edges.set(drawing.image!, Math.max(edges.get(drawing.image!) ?? 0, shownEdge(drawing, colWidths, rowHeights)));
  const small = !edges.size || process.platform !== "win32" || book.password ? undefined : await drawn(book, `sheet ${index}`, "scale", [...edges].map(([id, edge]) => ({
    id, from: book.media.get(id), edge: Math.round(Math.min(MAX_EDGE_PX, Math.max(MIN_EDGE_PX, edge * SHOWN_FACTOR))),
  }))).catch(() => undefined);
  return async id => {
    const made = await small?.(id).catch(() => undefined), mime = mimeOf(id), data = made || !mime || !edges.has(id) ? null : await book.part(book.media.get(id) as string);
    return made ?? (data ? { mime, data } : undefined);
  };
}

/** The longest edge of the whole, uncropped picture as it shows on the sheet at 100%. */
function shownEdge({ from, to, ext = [0, 0], crop: [l, t, r, b] = [0, 0, 0, 0] }: Drawing, colWidths: number[], rowHeights: number[]): number {
  const edge = (sizes: number[], index: number, offset: number) => sizes.slice(0, index).reduce((sum, size) => sum + size, Math.min(offset, sizes[index] ?? offset));
  const [width, height] = to ? [edge(colWidths, to[2], to[3]) - edge(colWidths, from[2], from[3]), edge(rowHeights, to[0], to[1]) - edge(rowHeights, from[0], from[1])] : ext;
  return Math.max(Math.abs(width) / (1 - l - r), Math.abs(height) / (1 - t - b));
}
