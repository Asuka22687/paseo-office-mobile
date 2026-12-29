import { useKeyboard } from "../../../kit/keyboard";
import { Answers, Dialog } from "../../../kit/design/dialog";
import { ActionBar, type BarAction, blockColors, blockOf, corner, ink, reading, TextButton, TOUCH, type } from "../../../kit/design/look";
import { centeredRow, Centered, fieldStyle as wideField, IconButton } from "../../../kit/design/ui";
import { LockedDocument } from "../../../kit/viewer/locked";
import { ViewerProgress } from "../../../kit/design/progress";
import { useRpc } from "../../../host/client";
import { copyText, Icon, ScrollView, TextInput, useToast } from "../../../host/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, PixelRatio, type TextInput as NativeTextInput, Text, useWindowDimensions, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { type FileTool, type PanelProps, toolLines } from "../../../kit/viewer/registry";
import { useMenu } from "../../../kit/design/menu";
import { item, type Pressed } from "../../../kit/design/menu-state";
import { fileNameOf } from "../../../core/shared/file-types";
import { columnName, excelColumnValuesRpc, excelImageRpc, excelOpenRpc, excelSummaryRpc, type RowFilter } from "../shared";
import { type PointerInfo, SheetGrid, type SheetGridHandle } from "./grid";
import type { GridEditing, Hit } from "./layers";
import { buildLayout, colOfKey, indexMerges, listAt, nearestShown, parseRangeName, rangeName, rangeOf, rowOfKey } from "./model";
import type { ImageSource } from "./drawings";
import { Busy, FilterBar, FilterPicker, ListPicker, NameBox, Notice, SheetTabs, SummaryBar, WholeText } from "./tools";
import { useCopying } from "./copying";
import { useEdits } from "./edits";
import { useFilters } from "./filters";
import { useFind } from "./find";
import { FormatPanel, type LookPlace } from "./format-panel";
import { useFormats } from "./formats";
import { useGridKeys } from "./keys";
import { usePlaces } from "./places";
import { useRows } from "./rows";
import { fits, type Point, type Selection, selectionAt, shownFrom, useSelection } from "./selection";
import { type Book, placed, useSheets } from "./sheets";
import { useVersions } from "./versions";
import { WorkPanel, type WorkPlace } from "./work-panel";
import { useWorking } from "./working";
import { useSettled } from "../../../kit/use-settled";
import { useUnder } from "../../../kit/design/fold";
import { friendlyError, withRetry } from "../../../kit/rpc-retry";
import { hasMouse, isWeb } from "../../../kit/os";
import { bindOneLine, focusDom, keepsFocus, lastPointerType, typeLineBreak } from "../../../kit/web";
import { says, t } from "../../../core/shared/words";

/** Shows a web box made for several lines as one line, which scrolls to where the cursor is. */
const oneLine = (lineHeight: number) => ({ lineHeight, whiteSpace: "pre", overflow: "hidden" }) as object;
const ZOOM_MIN = 20;
const ZOOM_MAX = 400;
const ZOOM_RANGE: [number, number] = [ZOOM_MIN / 100, ZOOM_MAX / 100];

/** What survives a reload: the sheet, its zoom, the selection and the filters. */
interface ViewState {
  /** The sheets there were, as all else goes by their places. */
  names: string[];
  sheet: number;
  zoom: Record<number, number>;
  selection: Selection | null;
  /** Per sheet index. */
  filters: Record<number, RowFilter>;
}

export function ExcelPanel(props: PanelProps) {
  const { theme, host, params, tab } = props;
  const openWorkbook = useRpc(excelOpenRpc);
  const [reload, setReload] = useState(0);
  const view = useMemo<ViewState>(() => ({ names: [], sheet: 0, zoom: {}, selection: null, filters: {} }),
    [host.id, params.path]);
  const { setTitle, setModified } = tab;
  // Kept while the tab is open, for the reload after saving. It must not get into the query's key.
  const password = useRef<{ path: string; text: string }>(undefined);
  const typed = password.current?.path === params.path ? password.current.text : undefined;
  // Opening can take a while for a big file, so each try keeps Paseo's own 30 seconds.
  const open = () => withRetry(() => openWorkbook({ path: params.path, password: typed, sheet: view.sheet }), { attempts: 3 });
  const book = useQuery({
    queryKey: ["excel-open", host.id, params.path, reload],
    queryFn: open,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  });

  useEffect(() => {
    setTitle(fileNameOf(params.path));
  }, [params.path, setTitle]);

  if (book.isError) {
    const again = () => setReload((value) => value + 1);
    return <LockedDocument key={reload} theme={theme} compact={props.layout.compact} host={host} path={params.path} error={book.error} tried={typed !== undefined}
      onPassword={(text) => { password.current = { path: params.path, text }; again(); }} onRetry={again} />;
  }
  if (!book.data) {
    return (
      <Centered>
        <ViewerProgress key={params.path} theme={theme} seconds={5} label={t("Reading sheets and cell data")} />
      </Centered>
    );
  }
  return (
    <Workbook
      key={JSON.stringify([host.id, book.data.path, book.data.mtime, reload])}
      {...props}
      book={book.data}
      view={view}
      reopen={open}
      onReload={() => setReload((value) => value + 1)}
      setModified={setModified}
    />
  );
}

/** The workbook that is open. Each thing that can be done with it has a file of its own; here they meet, with the line that is written in, the pointer and what is drawn. */
function Workbook({ theme, host, layout: { compact }, backRef, toolsRef, onNote, onDown, book: opened, view, reopen, onReload, setModified }: PanelProps & {
  book: Book; view: ViewState; reopen(): Promise<Book>; onReload(): void; setModified(modified: boolean): void;
}) {
  const colors = theme.colors, lineHeight = compact ? TOUCH : 28;
  const toast = useToast(), keyboard = useKeyboard(), gridRef = useRef<SheetGridHandle>(null);
  /** A finger has picked something. The first cell is always picked, which is no reason to take room from the table. */
  const [touched, setTouched] = useState(false);
  // Late, or the second tap of two would land on the bar.
  const picking = useSettled(touched, 380);
  const [writing, setWriting] = useState(false);
  const menus = useMenu(theme, compact), { width, height } = useWindowDimensions();
  const [changedOutside, setChangedOutside] = useState(false);
  /** Nothing else may be changed while it is saved. */
  const savingRef = useRef(false);
  const showError = (error: unknown) => {
    const text = friendlyError(error), refused = says(text, "File changed elsewhere, so it wasn't saved. Your edits are still here."), outdated = says(text, "File changed elsewhere. Refresh to see the latest.");
    // What is still being read of the version before is refused as soon as the new one is written.
    if (refused || outdated && !savingRef.current) setChangedOutside(true);
    if (!outdated) toast.error(text);
  };
  const sheets = useSheets(opened, showError, ({ info }, index, wanted) => {
    // By now what is being typed may be on another sheet than the one this was asked from.
    latestCommit.current();
    setTouched(false);
    const cell = shownFrom(info, wanted);
    setSelection(selectionAt(cell));
    setJump({ sheet: index, ...cell });
  });
  const { book, sheetIndex, dataOf, opening, showSheet } = sheets, data = dataOf(sheetIndex), { cells, styles, chunks, pending } = data;
  const [kept] = useState(() => ({ filters: placed(view.filters, view.names, book.sheets), zoom: placed(view.zoom, view.names, book.sheets), selection: view.names[view.sheet] === book.sheets[book.sheet] ? view.selection : null }));
  const filters = useFilters(sheets, host.id, kept.filters), { fileSheet, sheet, filter, filtering, filtered, sparing, filterRows, setColumns } = filters;
  const [zoomBySheet, setZoomBySheet] = useState(kept.zoom);
  const zoom = zoomBySheet[sheetIndex] ?? sheet.zoom;
  const layout = useMemo(() => buildLayout(sheet, zoom / 100), [sheet, zoom]);
  const merges = useMemo(() => indexMerges(sheet.merges), [sheet]);
  const edits = useEdits(sheets, merges, savingRef), { inputAt, textAt, setCells, undo, redo } = edits;
  const rows = useRows(sheets, sheet, edits.version, showError);
  const cursor = useSelection(sheet, merges, () => {
    const saved = kept.selection;
    return saved && fits(sheet, saved) ? saved : selectionAt(shownFrom(sheet));
  }, gridRef), { selection, selectionRef, range, rangeRef, several, setSelection, anchorOf, selectCell, selectFrom, selectAll, move } = cursor;

  // Remember where the user was for a reload.
  useEffect(() => {
    view.names = book.sheets;
    view.sheet = sheetIndex;
    view.zoom = zoomBySheet;
    view.selection = selection;
    view.filters = filters.filters;
  }, [view, book, sheetIndex, zoomBySheet, selection, filters.filters]);

  const fetchImage = useRpc(excelImageRpc);
  const images = useMemo<ImageSource>(
    () => ({
      key: JSON.stringify([host.id, book.path, book.mtime]),
      load: async (image) => {
        const result = await withRetry(() => fetchImage({ path: book.path, mtime: book.mtime, image }));
        return `data:${result.mime};base64,${result.data}`;
      },
    }),
    [host.id, book, fetchImage],
  );

  // ---- Editing through the formula bar

  const [editing, setEditing] = useState<GridEditing | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const inputRef = useRef<NativeTextInput>(null);

  // When a filter hides the selected cell, keep typing and pasting on the same visible row, of those picked if one is left.
  useEffect(() => {
    const { active: { r, c }, anchor, focus } = selectionRef.current;
    if (!sparing || editing || sheet.rowHeights[r] !== 0) return;
    const row = nearestShown(sheet.rowHeights, r, 1), active = { r: row, c }, { r1, r2 } = rangeOf(anchor, focus);
    if (row !== r) setSelection(row >= r1 && row <= r2 ? { active, anchor, focus } : selectionAt(active));
  }, [sheet, sparing, editing]);

  function rowReady(row: number) {
    if (chunks.has(row, row + 1)) return true;
    void rows.ensureRows(sheetIndex, row, row + 1);
    toast.show(t("Loading cells. Try editing shortly."));
    return false;
  }

  /** The text of the cell from now on, until it is taken over or given up. */
  const write = (text: string, inCell?: boolean, { r, c }: Point = editingRef.current ?? selectionRef.current.active) => {
    if (savingRef.current || !rowReady(r)) return false;
    setEditing(editingRef.current = { r, c, text, inCell });
    setTouched(true);
    return true;
  };
  const beginEdit = (active = selectionRef.current.active) => {
    if (write(inputAt(active.r, active.c), false, active)) setTimeout(() => inputRef.current?.focus(), 0);
  };

  const commitEdit = () => {
    const current = editingRef.current;
    if (!current) return;
    editingRef.current = null;
    setEditing(null);
    setCells([[current.r, current.c, current.text]]);
  };
  const latestCommit = useRef(commitEdit);
  latestCommit.current = commitEdit;

  const submitEdit = (dr = 1) => {
    commitEdit();
    move(dr, 0, false);
    if (isWeb) focusDom(gridRef.current?.node());
    else setTimeout(() => beginEdit(), 0);
  };

  const leaveEdit = () => {
    inputRef.current?.blur();
    focusDom(gridRef.current?.node());
  };
  const cancelEdit = () => {
    editingRef.current = null;
    setEditing(null);
    leaveEdit();
  };
  const finishEdit = () => {
    commitEdit();
    leaveEdit();
  };

  const formulaValue = editing ? editing.text : inputAt(selection.active.r, selection.active.c);

  const [pasteBox, setPasteBox] = useState<string | null>(null);
  const engaged = () => savingRef.current || !!editingRef.current;

  // ---- Saving, and what the PC's Excel does before that

  function reloadClean() {
    // Rows that were put in or taken out come back or go, and the filter was for those there were with them.
    if (edits.state().held.changes.length) view.filters = {};
    setModified(false);
    onReload();
  }
  const { save, work, stop, doing, warm, unsaved } = useVersions(sheets, edits, filters, rows, cursor, savingRef, {
    zoom: zoomBySheet, setZoom: setZoomBySheet, reopen, commit: commitEdit, startOver: reloadClean, failed: showError, say: text => toast.show(text),
    leaving: changes => copying.follow(changes), saved: () => { setChangedOutside(false); find.cancelFind(); },
    went: (index, { active }) => { find.cancelFind(); setJump({ sheet: index, ...active }); },
  }), saving = doing === "save";
  const copying = useCopying(sheets, filters, merges, edits, rows, cursor, engaged, () => setPasteBox(""), work), { buildCopy, finishCut, clearRange, pasteText, copyAction, pasteAction } = copying;
  const formats = useFormats(sheets, filters, merges, edits, rows, cursor, engaged, commitEdit), looks = usePlaces<LookPlace>("letters");
  const working = useWorking(sheets, filters, edits, rows, cursor, formats, copying, engaged, commitEdit, work), jobs = usePlaces<WorkPlace>("edit"), tooled = !!(looks.place || jobs.place), jobbing = !!jobs.place;
  useEffect(() => { if (jobbing) warm(); }, [jobbing]);
  /** Also what is still being typed is lost with the screen: a button on a phone does not end it first. */
  const modified = unsaved || !!editing && editing.text !== inputAt(editing.r, editing.c);
  useEffect(() => { setModified(modified); }, [modified, setModified]);

  const [confirmReload, setConfirmReload] = useState(false);
  const reloadAction = () => {
    if (savingRef.current) return;
    commitEdit();
    if (edits.waiting()) setConfirmReload(true); else onReload();
  };

  // ---- Going to a cell

  /** One to scroll to once its sheet is showing. */
  const [jump, setJump] = useState<{ sheet: number; r: number; c: number } | null>(
    // The file opens again where the user was.
    () => view.selection ? { sheet: sheetIndex, ...selection.active } : null,
  );
  // Scroll once the target sheet is laid out; this runs after the grid's own sheet reset.
  useEffect(() => {
    if (!jump || jump.sheet !== sheetIndex || (filtering && filtered.isPending)) return;
    gridRef.current?.scrollToCell(jump.r, jump.c);
    setJump(null);
  }, [jump, sheetIndex, filtering, filtered.isPending]);

  // ---- Name box: typing an address goes there

  const jumpTo = (text: string): boolean => {
    const target = parseRangeName(/^\s*\d+\s*$/.test(text) ? columnName(selection.active.c) + text.trim() : text, sheet.rows, sheet.cols);
    if (!target) {
      toast.error(t("Invalid cell reference. Example: B12, 120, A1:C5"));
      return false;
    }
    if (editingRef.current) commitEdit();
    const start = anchorOf(target.r1, target.c1);
    setTouched(true);
    setSelection(selectionAt(start, { r: target.r2, c: target.c2 }));
    gridRef.current?.scrollToCell(start.r, start.c);
    return true;
  };

  // ---- The numbers of the selection, counted on the PC over the whole range

  const fetchSummary = useRpc(excelSummaryRpc);
  const summaryKey = useSettled(
    several ? [sheetIndex, range.r1, range.c1, range.r2, range.c2, edits.version].join("|") : "",
    300,
  );
  const summaryFilter = filters.filters[Number(summaryKey.split("|", 1)[0])];
  const summary = useQuery({
    queryKey: ["excel-summary", host.id, book.path, book.mtime, summaryKey, summaryFilter],
    queryFn: () => {
      const [index, r1, c1, r2, c2] = summaryKey.split("|").map(Number);
      const edits: [number, number, string][] = [];
      const data = dataOf(index);
      for (const [key, input] of data.pending) {
        const r = rowOfKey(key);
        const c = colOfKey(key);
        if (r >= r1 && r <= r2 && c >= c1 && c <= c2) edits.push([r, c, data.told(r, c, input)]);
      }
      return withRetry(() => fetchSummary({ path: book.path, mtime: book.mtime, sheet: index, area: [r1, c1, r2, c2], filter: summaryFilter, edits: edits.length > 0 ? edits : undefined }), { attempts: 2 });
    },
    enabled: summaryKey !== "",
    staleTime: 30_000,
    gcTime: 60_000,
    retry: false,
    placeholderData: keepPreviousData,
  });

  // ---- Cells that pick their value from a list

  const activeList = useMemo(() => listAt(sheet.lists, selection.active.r, selection.active.c), [sheet, selection.active]);
  const [listOpen, setListOpen] = useState(false);

  /** The sheet that gets another name, and what is typed for it. */
  const [naming, setNaming] = useState<{ index: number; text: string } | null>(null);
  const rename = () => {
    const to = naming?.text.trim();
    setNaming(null);
    if (naming && to && to !== book.sheets[naming.index]) working.sheetsAt(naming.index).rename(to);
  };
  const sheetMenu = (index: number, event: Pressed) => {
    const { add, double, move, drop } = working.sheetsAt(index), text = book.sheets[index], last = book.sheets.length - 1;
    menus.open(text, event, [
      [item("name", t("Rename"), "Pencil", () => setNaming({ index, text })), item("double", t("Duplicate sheet"), "Copy", double), item("add", t("New sheet after"), "Plus", add)],
      [index > 0 && item("left", t("Move left"), "ArrowLeft", () => move(-1)), index < last && item("right", t("Move right"), "ArrowRight", () => move(1))],
      [last > 0 && { ...item("drop", t("Delete sheet"), "Trash2", drop), danger: true }],
    ]);
  };

  // ---- Column filters

  const fetchColumnValues = useRpc(excelColumnValuesRpc);
  const [filterColumn, setFilterColumn] = useState<number | null>(null);
  useImperativeHandle(backRef, () => () => {
    if (doing === "work") return stop(), true;
    if (savingRef.current) return true;
    if (naming) setNaming(null);
    else if (confirmReload) setConfirmReload(false);
    else if (pasteBox !== null) setPasteBox(null);
    else if (filterColumn !== null) setFilterColumn(null);
    else if (listOpen) setListOpen(false);
    else if (editingRef.current) finishEdit();
    else if (tooled) { looks.close(); jobs.close(); }
    else if (find.open) find.closeFind();
    else return false;
    return true;
  });
  const otherFilters = filter?.columns.filter((each) => each.col !== filterColumn);
  const openFilter = (col: number) => {
    if (editingRef.current) commitEdit();
    setFilterColumn(col);
  };
  const applyFilter = (col: number, values: string[] | null) => {
    setColumns([...(otherFilters ?? []), ...(values ? [{ col, values }] : [])]);
    setFilterColumn(null);
  };

  // ---- Pointer and keyboard

  const dragZone = useRef<Hit["zone"]>("cell");
  const onPointer = (hit: Hit, phase: "start" | "move" | "end" | "done", info: PointerInfo) => {
    if (phase === "done") return setTouched(true);
    const dragging = phase === "move";
    if (!dragging) {
      // In this order: what is still being composed belongs to the cell before.
      if (info.mouse) focusDom(gridRef.current?.node());
      if (editingRef.current) commitEdit();
      dragZone.current = hit.zone;
    }
    const zone = dragZone.current;
    if (phase === "end" && zone !== "cell") setTouched(true);
    if (zone === "corner") {
      if (!dragging) selectAll();
    } else if (zone === "col" || zone === "row") {
      const column = zone === "col";
      const focus = column ? { r: sheet.rows - 1, c: hit.c } : { r: hit.r, c: sheet.cols - 1 };
      if (dragging || info.shift) setSelection(current => ({ ...current, anchor: column ? { r: 0, c: current.anchor.c } : { r: current.anchor.r, c: 0 }, focus }));
      else selectFrom(column ? { r: 0, c: hit.c } : { r: hit.r, c: 0 }, focus);
    } else if (dragging) {
      setSelection(current => current.focus.r === hit.r && current.focus.c === hit.c
        ? current : { ...current, focus: { r: hit.r, c: hit.c } });
    } else {
      // Tapped once more, the only cell picked gives the bar's room back to the table.
      const { active } = selectionRef.current, cell = anchorOf(hit.r, hit.c);
      const again = !several && active.r === cell.r && active.c === cell.c;
      if (phase === "end") setTouched(info.double || !(again && touched));
      selectCell(hit.r, hit.c, info.shift);
      if (!info.double) return;
      // A mouse has a list button. Touch opens the list on the second tap.
      if (!info.mouse && listAt(sheet.lists, hit.r, hit.c)) setListOpen(true);
      else beginEdit(info.shift ? active : cell);
    }
  };

  /** Where the other handle was when one was taken: dragged past it, the range goes on from there. */
  const held = useRef<Point>({ r: 0, c: 0 });
  const onHandle = (which: "start" | "end", hit: Hit, first: boolean) => {
    if (first) {
      commitEdit();
      const { r1, c1, r2, c2 } = rangeRef.current;
      held.current = which === "end" ? { r: r1, c: c1 } : { r: r2, c: c2 };
    }
    const anchor = held.current, focus = { r: hit.r, c: hit.c }, next = rangeOf(anchor, focus);
    setSelection({ active: shownFrom(sheet, { r: next.r1, c: next.c1 }), anchor, focus });
  };

  const setZoom = (value: number) =>
    setZoomBySheet((current) => ({ ...current, [sheetIndex]: Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(value))) }));
  const onZoom = (factor: number) => setZoom(factor * 100);

  // ---- UI

  const touch = !hasMouse || compact || lastPointerType() === "touch";
  const size = type(theme, compact), mark = ink(colors), sized = { theme, compact }, paint = blockColors(colors), { edge } = blockOf(compact);
  const fieldStyle = {
    // Android makes room for every line of a cell with line breaks, though it shows them in one.
    flex: 1, minWidth: 0, height: lineHeight, paddingVertical: 0, paddingHorizontal: compact ? 14 : 10, fontSize: size.text,
    color: colors.foreground, borderRadius: compact ? corner.card : corner.button,
  };
  const fieldProps = { placeholderTextColor: colors.foregroundMuted, autoCapitalize: "none", autoCorrect: false } as const;
  const find = useFind(sheets, sheet, edits, selectionRef, { ...sized, field: { ...fieldProps, style: { ...fieldStyle, backgroundColor: paint.rest } }, showError, forget: () => setJump(null), leave: () => focusDom(gridRef.current?.node()), replaceAll: working.replace });
  /** The keys of Excel for whole rows or columns, whichever is picked. For anything else the tools for them open. */
  const byLines = (run: (rows: boolean) => unknown) => {
    const { r1, c1, r2, c2 } = rangeRef.current, rows = c1 === 0 && c2 >= sheet.cols - 1;
    if (rows || r1 === 0 && r2 >= sheet.rows - 1) run(rows); else { looks.close(); jobs.show("rows"); }
  };
  const putIn = () => byLines(rows => working.insert(rows, false));
  useGridKeys(gridRef, {
    savingRef, editingRef, selectionRef, rangeRef, setSelection, selectAll, move, write, beginEdit, commitEdit, cancelEdit, undo, redo, save, toggle: what => { if (book.changes) formats.set({ [what]: !formats.style[what] }); }, clearRange, buildCopy, finishCut, pasteText,
    others: book.moves ? { "ctrl d": () => working.fill(true), "ctrl r": () => working.fill(false), "ctrl ;": working.today, "ctrl h": () => find.openFind(true), "alt =": () => working.sum("SUM"), f9: working.calculate,
      "ctrl +": putIn, "ctrl =": putIn, "ctrl -": () => byLines(working.remove), "ctrl 9": () => working.hide(true), "ctrl 0": () => working.hide(false) } : undefined,
    findOpen: find.open, openFind: find.openFind, closeFind: find.closeFind, runFind: find.runFind,
  });
  useEffect(() => bindOneLine(inputRef.current, lineHeight), [lineHeight]);
  const tool = ({ icon, label, name, onPress, tone, disabled, on }: BarAction) =>
    <IconButton key={label} {...sized} showLabel={!compact} {...{ icon, label, name, onPress, tone, disabled, on }} />;
  const saveIt: BarAction = {
    icon: "Save", label: saving ? t("Saving...") : edits.count > 0 ? t("Save ({0})", edits.count) : t("Save"), onPress: () => void save(),
    disabled: saving || !editing && !unsaved, tone: modified && !book.saveBlocked ? "accent" : undefined,
  };
  const undoIt: BarAction = { icon: "Undo2", label: t("Undo"), onPress: undo, disabled: !edits.canUndo }, redoIt: BarAction = { icon: "Redo2", label: t("Redo"), onPress: redo, disabled: !edits.canRedo };
  const cellTools: BarAction[] = [
    { icon: "Copy", label: t("Copy"), onPress: () => void copyAction(false) },
    { icon: "Scissors", label: t("Cut##2"), onPress: () => void copyAction(true) },
    { icon: "ClipboardPaste", label: t("Paste"), onPress: () => void pasteAction() },
    { icon: "Eraser", label: t("Clear"), onPress: () => void clearRange(range) },
  ];
  const pasteOther = isWeb ? [] : [{ icon: "ClipboardType", label: t("Paste from another app"), onPress: () => setPasteBox("") }];
  /** What else can be done with what is picked, and has no room in the bar. A PC with an older version only takes what is typed. */
  const formatIt: BarAction = { icon: "Type", label: t("Format##2"), on: !!looks.place, onPress: () => { jobs.close(); if (looks.place) looks.close(); else looks.open(); } };
  const lines = (actions: BarAction[]) => actions.map(({ icon, label, disabled, onPress }) => ({ ...item(label, label, icon, onPress as () => void), disabled }));
  const moreIt: BarAction = { icon: "Ellipsis", label: t("More"), name: t("More cell actions"), on: !!jobs.place, onPress: event => book.moves ? (looks.close(), jobs.place ? jobs.close() : jobs.open()) : menus.open(t("Cell actions"), event, [
    lines([...compact ? [cellTools[1]] : [], ...compact ? [redoIt] : []]),
    lines([{ icon: "RemoveFormatting", label: t("Clear format"), onPress: formats.clear }]),
  ]) };
  const pickedTools = book.changes ? [cellTools[0], cellTools[2], cellTools[3], formatIt, moreIt] : cellTools;
  const lookTools: BarAction[] = [
    { icon: "Search", label: t("Find"), onPress: () => (find.open ? find.closeFind() : find.openFind()) },
    { icon: "ListFilter", label: filtering ? t("Filter ({0})", filter!.columns.length) : t("Filter"), onPress: () => openFilter(cursor.chosen.active.c) },
  ];
  const jobTools: BarAction[] = [
    ...compact ? [cellTools[1]] : [], { icon: "ClipboardType", label: t("Paste values"), name: t("Paste values only"), onPress: () => void pasteAction(true) }, { icon: "Paintbrush", label: t("Paste format"), name: t("Paste format only"), onPress: copying.pasteLooks },
    { icon: "Replace", label: t("Replace"), name: t("Find and replace"), onPress: () => find.openFind(true) }, ...compact ? [redoIt] : [{ icon: "RemoveFormatting", label: t("Clear format"), onPress: formats.clear }],
  ];
  const reloadIt: BarAction = { icon: "RotateCw", label: t("Refresh"), onPress: reloadAction };
  // On a phone these are in the menu of its header. Where the file is shown inside of something else, there is one here.
  const tools: FileTool[] = [
    { icon: "Maximize", label: t("Zoom to 100%"), run: () => setZoom(100) }, { icon: "RotateCw", label: t("Refresh"), run: reloadAction }, ...pasteOther.map(({ icon, label, onPress }) => ({ icon, label, run: onPress })),
  ];
  useImperativeHandle(toolsRef, () => tools);
  const { saveBlocked: why } = book, blocked = useMemo(() => why ? { text: says(why, "This file's sensitivity label only allows viewing, not editing.") ? t("Read-only · Sensitivity label") : t("Read-only · No sensitivity label"), detail: why } : null, [why]);
  useEffect(() => { onNote?.(blocked); return () => onNote?.(null); }, [blocked]);
  const divider = <View style={{ width: 1, height: 18, backgroundColor: colors.border, marginHorizontal: 4 }} />;
  const zoomTools = <View style={{ ...centeredRow, gap: 2, paddingHorizontal: 6 }}>
    <IconButton {...sized} icon="Minus" label={t("Zoom out")} onPress={() => setZoom(zoom - 10)} />
    <Pressable accessibilityRole="button" accessibilityLabel={t("Reset zoom to 100%")} onPress={() => setZoom(100)} style={{ minWidth: 40, justifyContent: "center", borderRadius: corner.small }}>
      <Text style={{ fontSize: size.small, color: colors.foregroundMuted, textAlign: "center" }}>{zoom}%</Text>
    </Pressable>
    <IconButton {...sized} icon="Plus" label={t("Zoom in")} onPress={() => setZoom(zoom + 10)} />
  </View>;

  // The phone's bar: what a pick can be used for once a finger has picked, and saving for as long as there is something to save.
  const picked = picking && !keyboard.open;
  // Seven names do not fit in one row of a phone, nor six for someone who reads large text.
  const large = reading(theme) * PixelRatio.getFontScale() > 1.1, apart = !picked || (book.changes ? width < 640 : large);
  // With nothing left to save or undo those two stay until something else is picked: else Clear comes under a finger that presses once more.
  const changedAt = useRef<Selection>(undefined);
  if (unsaved) changedAt.current = cursor.chosen;
  const changed = unsaved || !apart && changedAt.current === cursor.chosen ? [undoIt, saveIt] : [];
  // How many there are stands beside it, in what saves them.
  const waits = book.saveBlocked ? t("Can't save") : t("Unsaved"), low = compact && height < 500, waiting = { text: compact && unsaved ? waits : undefined, side: compact && unsaved ? [undoIt, saveIt] : [] };
  const bar = editing || (writing && keyboard.open) ? compact ? (
    <ActionBar theme={theme} actions={[{ icon: "X", label: t("Cancel"), onPress: cancelEdit }, { icon: "Check", label: t("Done"), onPress: finishEdit }, saveIt]} />
  ) : null : jobs.place && !keyboard.open ? (
    <WorkPanel {...sized} low={low} at={jobs} working={working} edits={jobTools} filter={lookTools[1]} menu={menus.open} {...waiting} />
  ) : looks.place && !keyboard.open ? (
    <FormatPanel {...sized} low={low} at={looks} formats={formats} menu={menus.open} {...waiting} />
  ) : compact && (picked || changed.length) ? (
    <ActionBar theme={theme} text={apart && changed.length ? waits : undefined} side={apart ? changed : []} actions={picked ? apart ? pickedTools : [...pickedTools, ...changed] : []} />
  ) : null;
  const rowsTo = sheet.rows.toLocaleString(), colsTo = sheet.cols.toLocaleString();
  const shownTo = sheet.moreRows ? sheet.moreCols ? t("Showing up to row {0}, col {1}", rowsTo, colsTo) : t("Showing up to row {0}", rowsTo) : t("Showing up to col {0}", colsTo);
  // While something is written, picked or not saved yet, the head of the file stays.
  const still = !!bar || find.open, { style: foot, room } = useUnder();
  useEffect(() => { onDown?.(0); }, [still]);

  return (
    <View ref={keyboard.box} onLayout={keyboard.measure} collapsable={false} pointerEvents={saving ? "none" : "auto"} style={{ flex: 1, backgroundColor: paint.ground, paddingBottom: keyboard.covered }}>
      {compact ? null : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ alignItems: "center", gap: 2, paddingHorizontal: edge, paddingTop: 4 }}>
          {[saveIt, undoIt, redoIt].map(tool)}{divider}{[...cellTools.slice(0, 3), ...pasteOther, cellTools[3], ...book.changes ? [formatIt, moreIt] : [], ...lookTools].map(tool)}{divider}{tool(reloadIt)}
          {saving ? <ActivityIndicator size="small" color={colors.foregroundMuted} /> : null}
        </ScrollView>
      )}
      {compact ? null : bar}
      <View style={{ ...centeredRow, gap: compact ? 0 : 6, paddingLeft: compact ? 4 : edge, paddingRight: compact ? 4 : edge, paddingVertical: compact ? 2 : 4 }}>
        <NameBox {...sized} name={rangeName(range)} onSubmit={jumpTo} onDone={() => focusDom(gridRef.current?.node())} />
        {compact ? null : <Text style={{ fontSize: size.text, fontStyle: "italic", color: colors.foregroundMuted }}>fx</Text>}
        <TextInput
          ref={inputRef}
          editable={!saving && chunks.has(selection.active.r, selection.active.r + 1)}
          value={formulaValue}
          onFocus={() => {
            setWriting(true);
            if (!editingRef.current) beginEdit();
          }}
          onChangeText={(text) => write(text)}
          onSubmitEditing={() => submitEdit()}
          onBlur={() => {
            setWriting(false);
            commitEdit();
          }}
          onKeyPress={(event) => {
            // On the web this is the browser's own event, with the other keys held down.
            const key = event.nativeEvent as { key: string; altKey?: boolean; shiftKey?: boolean; isComposing?: boolean };
            if (key.key === "Escape") cancelEdit();
            if (key.key !== "Enter" || key.isComposing || !(key.altKey || key.shiftKey)) return;
            // As in Excel: Alt+Enter breaks the line, Shift+Enter goes to the cell above.
            event.preventDefault();
            if (key.altKey) typeLineBreak();
            else submitEdit(-1);
          }}
          blurOnSubmit={isWeb}
          // A browser drops the line breaks of a cell from a box that is not made for several lines.
          multiline={isWeb}
          placeholder={editing ? "" : compact ? t("Empty cell") : t("Select a cell to type")}
          {...fieldProps} style={{ ...fieldStyle, ...(isWeb ? oneLine(lineHeight) : null), backgroundColor: editing ? paint.on : paint.rest }}
        />
        {activeList ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("Pick from list")}
            onPress={() => {
              if (editingRef.current) commitEdit();
              setListOpen(true);
            }}
            style={{ ...centeredRow, justifyContent: "center", gap: 4, height: compact ? TOUCH : 28, minWidth: compact ? TOUCH : 0, paddingHorizontal: 10, borderRadius: compact ? corner.pill : corner.button, backgroundColor: compact ? undefined : paint.on }}
          >
            {compact ? null : <Text style={{ fontSize: size.small, color: mark, fontWeight: "600" }}>{t("List")}</Text>}
            <Icon name="ChevronDown" size={compact ? 20 : 14} color={mark} />
          </Pressable>
        ) : null}
        {compact && !editing ? <>{lookTools.map(tool)}{!toolsRef && <IconButton {...sized} icon="EllipsisVertical" label={t("Excel menu")} onPress={event => menus.open(t("Excel"), event, [toolLines(tools)])} />}</> : null}
      </View>
      {changedOutside ? (
        <Notice {...sized} text={t("File changed elsewhere")} detail={t("{0}Refresh before saving.", (edits.count ? t("Your edits are still here. Copy them first. ") : ""))}
          action={<TextButton {...sized} tone="accent" label={t("Refresh")} onPress={reloadAction} />} />
      ) : null}
      {sheet.moreRows || sheet.moreCols ? <Notice {...sized} text={shownTo} detail={t("{0}. Later cells are excluded from totals, find, and filter. Open in desktop Excel to view all.", shownTo)} /> : null}
      {blocked && !onNote ? <Notice {...sized} {...blocked} /> : null}
      {(filter ? filtering : fileSheet.openHeights) ? (
        <FilterBar {...sized} columns={(filter?.columns ?? []).map(({ col }) => ({ col, name: textAt(filter!.from - 1, col) || t("Col {0}", columnName(col)) }))} kept={filter ? filtered.data?.kept : filters.left} failed={filtered.isError} busy={filtered.isFetching}
          onColumn={openFilter} onRetry={() => void filtered.refetch()} onClear={() => setColumns([])} />
      ) : null}
      {find.view}
      <SheetGrid
        ref={gridRef}
        sheet={sheet}
        layout={layout}
        styles={styles}
        cells={cells}
        pending={pending}
        data={data}
        versionOf={rows.versionOf}
        revision={rows.dataVersion * 100_000 + edits.version + edits.worn}
        merges={merges}
        images={images}
        found={filtering ? filtered.data : undefined}
        selection={cursor.gridSelection}
        editing={editing}
        marks={find.marks}
        touchHandles={touch}
        zoomRange={ZOOM_RANGE}
        onPointer={onPointer}
        onHandle={onHandle}
        onRowsNeeded={rows.onRowsNeeded}
        onZoom={onZoom}
        onDown={still ? undefined : onDown}
        behind={keyboard.open ? 0 : room}
      />
      <Animated.View style={keyboard.open ? undefined : foot}>
      {compact && !several && !editing && !tooled && !keyboard.open && <WholeText key={`${selection.active.r} ${selection.active.c}`} {...sized} text={edits.textAt(selection.active.r, selection.active.c)} />}
      {several && summaryKey !== "" && !(compact && tooled) ? (
        <SummaryBar
          {...sized}
          summary={summary.data}
          loading={summary.isFetching}
          onCopy={(text) => void copyText(text).then(() => toast.show(t("Copied summary"), { variant: "success" }), () => toast.error(t("Couldn't copy.")))}
        />
      ) : null}
      {compact && bar ? <View {...keepsFocus}>{bar}</View> : null}
      {compact && (keyboard.open || tooled && low) ? null : <SheetTabs {...sized} names={book.sheets} current={opening ?? sheetIndex} opening={opening} onOpen={index => void showSheet(index)} {...book.moves && { onMenu: sheetMenu, onAdd: () => working.sheetsAt(book.sheets.length - 1).add() }}>{compact ? null : zoomTools}</SheetTabs>}
      </Animated.View>
      {listOpen && activeList ? (
        <ListPicker
          {...sized}
          title={t("{0} list", rangeName(rangeOf(selection.active, selection.active)))}
          options={activeList}
          current={textAt(selection.active.r, selection.active.c)}
          onPick={(option) => {
            setListOpen(false);
            if (rowReady(selection.active.r)) setCells([[selection.active.r, selection.active.c, option]]);
          }}
          onType={() => {
            setListOpen(false);
            beginEdit();
          }}
          onClose={() => setListOpen(false)}
        />
      ) : null}
      {filterColumn !== null ? (
        <FilterPicker
          {...sized}
          title={t("{0} filter", textAt(filterRows().from - 1, filterColumn) || t("Col {0}", columnName(filterColumn)))}
          queryKey={["excel-column-values", host.id, book.path, book.mtime, sheetIndex, filterColumn, filterRows(), otherFilters]}
          load={() => withRetry(() => fetchColumnValues({ path: book.path, mtime: book.mtime, sheet: sheetIndex, col: filterColumn, ...filterRows(), others: otherFilters }))}
          selected={filter?.columns.find((each) => each.col === filterColumn)?.values ?? null}
          onApply={(values) => applyFilter(filterColumn, values)}
          onClose={() => setFilterColumn(null)}
        />
      ) : null}
      {pasteBox !== null ? (
        <Dialog {...sized} typing title={t("Paste from another app")} close={() => setPasteBox(null)}>
          <Text style={{ color: colors.foregroundMuted, fontSize: size.text }}>{t("Long-press the box to paste. Tables split into cells.")}</Text>
          <TextInput value={pasteBox} onChangeText={setPasteBox} multiline autoFocus accessibilityLabel={t("Text to paste")}
            style={{ ...wideField(theme, compact), minHeight: 120, paddingVertical: 12, textAlignVertical: "top" }} />
          <Answers {...sized} answers={[{ label: t("Cancel"), onPress: () => setPasteBox(null) }, { label: t("OK"), tone: "accent", disabled: !pasteBox, onPress: () => {
            const text = pasteBox;
            setPasteBox(null);
            if (text) pasteText(text);
          } }]} />
        </Dialog>
      ) : null}
      {confirmReload ? (
        <Dialog {...sized} title={t("Discard and refresh?")} close={() => setConfirmReload(false)}>
          <Text style={{ color: colors.foreground, fontSize: size.text }}>{t("Unsaved {0} will be lost.", edits.amount)}</Text>
          <Answers {...sized} answers={[{ label: t("Cancel"), onPress: () => setConfirmReload(false) }, { label: t("Discard and refresh"), tone: "danger", onPress: () => {
            setConfirmReload(false);
            reloadClean();
          } }]} />
        </Dialog>
      ) : null}
      {naming ? (
        <Dialog {...sized} typing title={t("Rename sheet")} close={() => setNaming(null)}>
          <TextInput value={naming.text} onChangeText={text => setNaming({ ...naming, text })} autoFocus selectTextOnFocus maxLength={31} accessibilityLabel={t("Sheet name")} onSubmitEditing={rename} style={wideField(theme, compact)} />
          <Answers {...sized} answers={[{ label: t("Cancel"), onPress: () => setNaming(null) }, { label: t("OK"), tone: "accent", disabled: !naming.text.trim(), onPress: rename }]} />
        </Dialog>
      ) : null}
      {menus.view}
      {doing === "work" ? <Busy {...sized} onStop={stop} /> : null}
    </View>
  );
}
