import { posix, win32 } from "node:path";
import type { SheetInfo } from "../shared";
import { MIB } from "../../../core/server/memory";
import type { Book } from "./book";
import { areasIn, describe, MAX_COLS, parseArea, type Sheet, STRETCH, withResults } from "./cells";
import { readRules } from "./conditions";
import { type ChartRef, type RawDrawing, readDrawings } from "./drawings";
import { fitRows } from "./heights";
import { readLooks, readTheme } from "./looks";
import { Rows, Texts } from "./rows";
import { shown } from "./show";
import { readTable, readTableStyles } from "./tables";
import { asExcel, attributes, element, elements, unescapeXml } from "./xml";
import { Zip } from "../../../core/server/zip";
import { t } from "../../../core/shared/words";

// Reads .xlsx and .xlsm without Excel. A sheet is unpacked when somebody looks at it, and of its rows only the places
// are noted: what a cell holds is read together with its neighbours, once it is shown, searched or added up.

const MAX_UNPACKED_BYTES = 1024 * MIB;
const LIST_OPTIONS = 300;
const isOn = (value: string | undefined) => value === "1" || value === "true";

/**
 * A formula as Excel shows it, where the file has a number for another workbook and calls the row of a table [#This Row].
 * Typed as it is in the file, the number would become #REF!.
 */
function readable(formula: string, others: string[]): string {
  if (!formula.includes("[")) return formula;
  const named = (whole: string, number: string, sheet: string) => {
    const at = others[Number(number) - 1], cut = at ? Math.max(at.lastIndexOf("\\"), at.lastIndexOf("/")) + 1 : 0;
    return !at ? whole : `'${(sheet ? `${at.slice(0, cut)}[${at.slice(cut)}]` : at).replaceAll("'", "''")}${sheet}'!`;
  };
  return formula.replace(/"(?:[^"]|"")*"|'\[(\d+)\]((?:[^']|'')*)'!|'(?:[^']|'')*'|(?<![\p{L}\d_.\]'])\[(\d+)\]([\p{L}\d_.:]*)!|\[\[#This Row\],\[([\p{L}\d_.]+)\]\]|\[\[#This Row\],?|\[#This Row\]/gu,
    (whole, quoted, sheet, plain, name, simple) => quoted ? named(whole, quoted, sheet) : plain ? named(whole, plain, name) : simple ? `[@${simple}]` : whole.startsWith("[[") ? "[@" : whole === "[#This Row]" ? "[@]" : whole);
}

/** `path` is where the workbook is, as others next to it are only called by their name. `excel` opens it in Excel, for sheets with formulas nobody has worked out yet. */
export async function readXlsx(file: Buffer, path = "", excel?: () => Promise<Book>): Promise<Book> {
  const zip = new Zip(file);
  // A few MB can unpack to more than the daemon has, which would end it.
  if (zip.size > MAX_UNPACKED_BYTES) throw new Error(t("File is too large when extracted (over 1 GB)."));
  const part = async (path: string) => asExcel(await zip.read(path) ?? Buffer.alloc(0)), text = async (path: string) => (await part(path)).toString();
  const links = async (of: string) => {
    const dir = posix.dirname(of), found = new Map<string, { path: string; type: string }>();
    for (const { Id, Target, TargetMode, Type = "" } of elements(await zip.text(posix.join(dir, "_rels", posix.basename(of) + ".rels")), "Relationship"))
      if (Id && Target) found.set(Id, { path: TargetMode === "External" ? Target : Target.startsWith("/") ? Target.slice(1) : posix.join(dir, Target), type: Type.slice(Type.lastIndexOf("/") + 1) });
    return found;
  };
  const linked = async (of: string, type: string) => [...(await links(of)).values()].filter(link => link.type === type).map(link => link.path);

  const main = (await linked("", "officeDocument"))[0] ?? "xl/workbook.xml", workbook = await text(main), targets = await links(main);
  if (!workbook) throw new Error("no workbook");
  const about = async (type: string) => part([...targets.values()].find(link => link.type === type)?.path ?? "");
  const all = [...elements(element(workbook, "sheets")?.inner ?? "", "sheet")].map(({ name = "", state = "visible", id = "" }, place) => ({ place, name, state, path: targets.get(id)?.path ?? "", type: targets.get(id)?.type })), sheets = all.filter(({ state, type }) => state === "visible" && type === "worksheet");
  const names = [...elements(element(workbook, "definedNames")?.inner ?? "", "definedName")];
  /** What a name stands for on the sheet at `place`, which may have one of its own. */
  const meant = (name: string, place: number) => {
    const found = names.filter(each => each.name?.toLowerCase() === name.toLowerCase()), { inner } = found.find(({ localSheetId }) => localSheetId === String(place)) ?? found.find(({ localSheetId }) => localSheetId === undefined) ?? {};
    return inner === undefined ? undefined : unescapeXml(inner);
  };
  /** The other workbooks that formulas look at, in the order of their numbers. */
  const others = await Promise.all([...elements(element(workbook, "externalReferences")?.inner ?? "", "externalReference")].map(async ({ id = "" }) => {
    const known = [...(await links(targets.get(id)?.path ?? "")).values()].map(link => link.path), found = known.find(target => target.startsWith("file:")) ?? known[0] ?? "";
    let target = found.replace(/^file:\/{3}/, "");
    try { target = decodeURIComponent(target); } catch { /* Left as written. */ }
    return !target || target.startsWith("http") ? target : win32.resolve(win32.dirname(path), target);
  }));
  const theme = readTheme((await about("theme")).toString()), late = isOn(element(workbook, "workbookPr")?.date1904), styles = (await about("styles")).toString(), looks = readLooks(styles, theme, late), strings = await about("sharedStrings"), texts = new Texts(strings), tableStyles = readTableStyles(styles, looks.dresses), read = { look: looks.look, text: (index: number) => texts.get(index) };
  const media: Book["media"] = new Map(), charts = new Map<string, ChartRef>();
  // Excel notes the order it worked the formulas out in. Other programs do not, and some ask for all of them to be worked out again.
  const stale = isOn(attributes(/<calcPr\b[^>]*>/.exec(workbook)?.[0] ?? "").fullCalcOnLoad), finished = !stale && [...targets.values()].some(({ type }) => type === "calcChain");
  let counted: Promise<Book> | undefined, told = 0;
  const results = async (index: number): Promise<Sheet> => {
    const other = await (counted ??= excel!());
    if (other.names[index] !== book.names[index]) throw new Error("another sheet");
    const sheet = await other.sheet(index);
    for (const [id, picture] of other.media) media.set(id, picture);
    book.size += other.size - told;
    told = other.size;
    return sheet;
  };

  /** Reads once, however often it is asked. */
  const once = <T>(read: (index: number) => Promise<T>) => { const known: Promise<T>[] = []; return (index: number) => known[index] ??= read(index); };
  /** By the place of a sheet, as lists and conditional formats look at hidden ones too. */
  const contents = once(async place => {
    const xml = await part(all[place].path), from = Math.max(0, xml.indexOf("<sheetData")), end = Math.max(from, xml.lastIndexOf("</sheetData>"));
    if (from === end && !xml.includes("<sheetData")) throw new Error(t("Couldn't read sheet '{0}'. The file may be corrupted.", all[place].name));
    book.size += xml.length;
    const head = xml.toString("utf8", 0, from), size = attributes(/<sheetFormatPr\b[^>]*>/.exec(head)?.[0] ?? ""), usual = Math.max(Number(size.defaultRowHeight ?? 15), isOn(size.customHeight) ? 0 : looks.line);
    return { head, size, usual, tail: xml.toString("utf8", end), rows: new Rows(xml, from, end, texts, late, usual) };
  });
  /** What lies on a sheet. Trouble with it only costs this, never the cells. */
  const drawings = once(index => (async () => {
    const [path] = await linked(sheets[index].path, "drawing");
    return path ? readDrawings(await zip.text(path), await links(path), theme, { sheet: sheets[index].name, index, media, charts }) : [];
  })().catch((): RawDrawing[] => []));

  const book: Book = {
    names: sheets.map(({ name }) => name), size: file.length + strings.length,
    labelled: zip.has("docMetadata/LabelInfo.xml") || /MSIP_Label_/.test(await zip.text("docProps/custom.xml")), mayEdit: true,
    media, charts, part: path => zip.read(path), close: () => { counted?.then(other => other.close?.(), () => {}); return !!counted; },
    sheet: once(async index => {
      const { path, name, place } = sheets[index], { head, size, usual, tail, rows } = await contents(place), { digit } = looks;
      const working = excel && !finished && rows.unfinished(stale) ? results(index).catch(() => null) : undefined, spilt = rows.spills() && await working;
      if (spilt) return spilt;
      const view = element(head, "sheetView"), pane = attributes(/<pane\b[^>]*>/.exec(view?.inner ?? "")?.[0] ?? ""), frozen = /^frozen/.test(pane.state ?? ""), [top, left] = parseArea(view?.topLeftCell ?? "") ?? [0, 0];
      // What Excel had scrolled past when it was frozen is out of reach there, and stays with it here.
      const until = (split: string | undefined, before: number) => frozen && Number(split) ? before + Number(split) : 0;
      const widths: number[] = [], columnLooks: number[] = [];
      for (const { min, max, width, hidden, style } of elements(head, "col")) for (let c = Number(min) - 1; c < Math.min(Number(max), MAX_COLS); c++) {
        if (isOn(hidden)) widths[c] = 0; else if (width) widths[c] = Math.round(Number(width) * digit);
        if (style) columnLooks[c] = Number(style);
      }
      const made = tail.includes("<tablePart") ? await Promise.all((await linked(path, "table")).map(text)) : [], tables = made.map(xml => readTable(xml, tableStyles, looks.color)).filter(table => table !== null);
      // The table with Excel's filter buttons, or the first one made with "Format as Table".
      const filters = [tail, ...made].flatMap(xml => { const found = element(xml, "autoFilter"), area = parseArea(found?.ref ?? ""); return area ? [{ area, on: [...elements(found!.inner, "filterColumn")].some(({ inner }) => inner.trim()) }] : []; });
      const lists: SheetInfo["lists"] = [];
      // Plain ones, and the newer kind (x14), which may look at another sheet.
      for (const { type, sqref, inner } of elements(tail, "dataValidation")) {
        const cells = sqref ?? element(inner, "sqref")?.inner, source = element(inner, "formula1")?.inner;
        if (type === "list" && cells && source) lists.push({ ranges: areasIn(cells), options: await options(unescapeXml(source.replace(/<[^>]+>/g, "")), index).catch(() => []) });
      }
      const merges = [...elements(tail, "mergeCell")].flatMap(({ ref = "" }) => areasIn(ref));
      // Without a width of their own, columns have room for eight digits, up to the next eight pixels.
      const width = size.defaultColWidth ? Math.round(Number(size.defaultColWidth) * digit) : Math.ceil((Number(size.baseColWidth ?? 8) * digit + 2 * Math.ceil(digit / 4) + 1) / 8) * 8;
      // Excel's own files say how high the rows are that are not like the others.
      if (rows.loose.length && !size.dyDescent && looks.tall()) await fitRows(rows, looks, read.text, widths, width, merges);
      const rules = tail.includes("onditionalFormatting") ? readRules(tail, looks.dresses, looks.color) : [], info = describe({
        name, conditional: rules.length > 0, rows: rows.rows, cols: rows.cols, widths, heights: rows.heights, lists, filter: filters[0]?.area ?? null, hidden: rows.unseen, chosen: rows.own, filtered: filters.flatMap(({ area, on }) => on ? [area] : []), drawings: await drawings(index), merges, width,
        height: isOn(size.zeroHeight) ? 0 : Math.round(usual * 4 / 3),
        frozenRows: until(pane.ySplit, top), frozenCols: until(pane.xSplit, left), gridLines: !view?.showGridLines || isOn(view.showGridLines), zoom: Number(view?.zoomScale ?? 100),
      });
      const own: Sheet = { ...read, info, end: rows.length, cells: row => rows.cells(row), formula: (at, row, col) => readable(rows.formula(at, row, col), others), rowLooks: rows.looks, columnLooks,
        ...(rules.length + tables.length > 0 && { over: async () => ({ rules, tables, late, name: (name: string) => meant(name, place), other: (name: string) => other(name).catch(() => undefined) }) }),
      };
      // The sheet shows at once. Excel takes seconds for it.
      own.working = working?.then(other => { own.working = undefined; if (other) own.cells = withResults(own.cells, other, text => texts.add(text)); });
      return own;
    }),
  };
  return book;

  function placeOf(name: string) { return all.findIndex(sheet => sheet.type === "worksheet" && sheet.name.toLowerCase() === name.toLowerCase()); }
  /** The cells of any sheet for a formula. */
  async function other(name: string) {
    const place = placeOf(name), shown = sheets.findIndex(sheet => sheet.place === place);
    if (shown >= 0) { const sheet = await book.sheet(shown); await sheet.working; return sheet; }
    const { rows } = await contents(place);
    return finished || !rows.unfinished(stale) ? { ...read, end: rows.length, cells: (row: number) => rows.cells(row) } : undefined;
  }
  /** The choices of a list: written out in quotes, or the cells of a range or a name. */
  async function options(source: string, index: number): Promise<string[]> {
    source = source.trim().replace(/^=/, "");
    if (source.startsWith('"')) return source.replace(/^"|"$/g, "").split(",").map(option => option.trim()).filter(Boolean).slice(0, LIST_OPTIONS);
    const { place } = sheets[index], text = meant(source, place) ?? source, bang = text.lastIndexOf("!"), area = parseArea(text.slice(bang + 1)), sheet = bang < 0 ? place : placeOf(text.slice(0, bang).replace(/^'|'$/g, "").replaceAll("''", "'")), found: string[] = [];
    if (!area || sheet < 0) return found;
    const { rows } = await contents(sheet);
    for (let r = area[0]; r <= Math.min(area[2], rows.length - 1) && found.length < LIST_OPTIONS; r++) {
      const cells = rows.cells(r);
      for (let i = cells.start[r % STRETCH]; i < cells.start[r % STRETCH + 1]; i++) if (cells.col[i] >= area[1] && cells.col[i] <= area[3]) found.push(shown(read, cells, i));
    }
    return found.filter(Boolean).slice(0, LIST_OPTIONS);
  }
}
