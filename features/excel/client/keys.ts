import { type RefObject, useEffect, useRef } from "react";
import { Platform } from "react-native";
import { bindGridDom } from "../../../kit/web";
import type { SheetGridHandle } from "./grid";
import type { Range } from "./model";
import { type Selection, selectionAt } from "./selection";

/** What the keys and the clipboard of a PC begin, and what they go by. */
interface Doing {
  savingRef: RefObject<boolean>; editingRef: RefObject<object | null>; selectionRef: RefObject<Selection>; rangeRef: RefObject<Range>;
  setSelection(selection: Selection): void; selectAll(): void; move(rows: number, columns: number, extend: boolean): void;
  write(text: string, inCell: boolean): boolean; beginEdit(): void; commitEdit(): void; cancelEdit(): void;
  undo(): void; redo(): void; save(): unknown;
  /** Turns something about the letters of what is picked on or off. */
  toggle(what: "bold" | "italic" | "underline" | "strike"): void;
  /** What else Excel has a key for, by the name of that key. Undefined where the PC has an older version. */
  others?: Record<string, () => unknown>;
  clearRange(range: Range): unknown;
  buildCopy(range: Range, cut: boolean): string | null; finishCut(): unknown; pasteText(text: string): unknown;
  findOpen: boolean; openFind(replace?: boolean): void; closeFind(): void; runFind(forward: boolean): unknown;
}

/** The keyboard in the table of a PC, as in Excel. */
export function useGridKeys(grid: RefObject<SheetGridHandle | null>, doing: Doing) {
  // The handlers are bound once, and read the latest state through this ref.
  const now = useRef(doing);
  now.current = doing;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    return bindGridDom(grid.current?.node(), {
      onKey(key) {
        const a = now.current;
        if (a.savingRef.current) return true;
        const sel = a.selectionRef.current;
        const { shift } = key;
        // As in Excel, typing ends with a step to another cell. All else is for what is being typed.
        if (a.editingRef.current && !(key.ctrl && key.key.toLowerCase() === "s")) {
          if (key.key === "Escape") return a.cancelEdit(), true;
          if (key.ctrl || !/^(?:Enter|Tab|Arrow\w+|Page\w+|Home|F2)$/.test(key.key)) return false;
          a.commitEdit();
        }
        const other = a.others?.[(key.ctrl ? "ctrl " : "") + (key.alt ? "alt " : "") + key.key.toLowerCase()];
        if (other) return other(), true;
        if (key.ctrl) {
          switch (key.key.toLowerCase()) {
            case "z": if (shift) a.redo(); else a.undo(); break;
            case "y": a.redo(); break;
            case "b": a.toggle("bold"); break;
            case "i": a.toggle("italic"); break;
            case "u": a.toggle("underline"); break;
            case "5": a.toggle("strike"); break;
            case "s": void a.save(); break;
            case "a": a.selectAll(); break;
            case "f": a.openFind(); break;
            case "home": a.move(-Infinity, -Infinity, shift); break;
            default: return false; // Let clipboard events handle Ctrl+C, X and V.
          }
          return true;
        }
        switch (key.key) {
          case "ArrowUp": a.move(-1, 0, shift); break;
          case "ArrowDown": a.move(1, 0, shift); break;
          case "ArrowLeft": a.move(0, -1, shift); break;
          case "ArrowRight": a.move(0, 1, shift); break;
          case "Enter": a.move(shift ? -1 : 1, 0, false); break;
          case "Tab": a.move(0, shift ? -1 : 1, false); break;
          case "PageDown":
          case "PageUp": {
            const way = key.key === "PageDown" ? 1 : -1;
            a.move(grid.current?.pageFrom((shift ? sel.focus : sel.active).r, way) ?? way, 0, shift);
            break;
          }
          case "Home": a.move(0, -Infinity, shift); break;
          case "F2": a.beginEdit(); break;
          case "Delete":
          case "Backspace": void a.clearRange(a.rangeRef.current); break;
          case "F3":
            if (a.findOpen) void a.runFind(!shift);
            else a.openFind();
            break;
          case "Escape":
            if (a.findOpen) a.closeFind();
            else a.setSelection(selectionAt(sel.active));
            break;
          default: return false;
        }
        return true;
      },
      onType: (text) => now.current.write(text, true),
      onLeave: () => now.current.commitEdit(),
      onPaste: (text) => { if (!now.current.savingRef.current) now.current.pasteText(text); },
      onCopy: (cut) => now.current.savingRef.current ? null : now.current.buildCopy(now.current.rangeRef.current, cut),
      onCut: () => now.current.finishCut(),
    });
  }, []);
}
