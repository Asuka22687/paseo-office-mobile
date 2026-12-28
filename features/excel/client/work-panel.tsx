import type { ReactNode } from "react";
import type { PluginTheme } from "../../../host/contract";
import { ActionBar, type BarAction, BarButton } from "../../../kit/design/look";
import { item } from "../../../kit/design/menu-state";
import type { useMenu } from "../../../kit/design/menu";
import { Stepper, ToolRow, ToolRows } from "../../../kit/design/palette";
import { columnName } from "../shared";
import type { Places } from "./places";
import type { Sum, Working } from "./working";
import { t } from "../../../core/shared/words";

// What else can be done with what is picked, in the place of the bar that it is opened from, as the tools for looks are.

export type WorkPlace = "edit" | "rows" | "columns" | "sums" | "data";
/** Sizes to choose from, in pixels, and how much one more or less is. */
const HEIGHTS = { step: 4, least: 8, all: [16, 20, 24, 30, 40, 60, 80] }, WIDTHS = { step: 8, least: 16, all: [40, 56, 72, 96, 120, 160, 200, 280] };
const SUMS: [Sum, string, string][] = [["SUM", t("Sum"), "Sigma"], ["AVERAGE", t("Average"), "Divide"], ["COUNT", t("Count"), "Hash"], ["MAX", t("Max"), "ArrowUpToLine"], ["MIN", t("Min"), "ArrowDownToLine"]];

/** `edits` are the buttons for the clipboard and for steps back and forth, that the page has already. All else is as for `FormatPanel`. */
export function WorkPanel({ theme, compact, low, at, working, edits, filter, text, side, menu }: {
  theme: PluginTheme; compact: boolean; low?: boolean; at: Places<WorkPlace>; working: Working; edits: BarAction[]; filter: BarAction; text?: string; side: BarAction[]; menu: ReturnType<typeof useMenu>["open"];
}) {
  const { place, show, close } = at, { at: { r, c }, frozen } = working, sized = { theme, compact };
  const row = (actions: BarAction[], before?: ReactNode) => <ToolRow compact={compact}>{before}{actions.map(action => <BarButton key={action.label} {...sized} shape={compact ? "tall" : "plain"} {...action} />)}</ToolRow>;
  /** Rows or columns: what is done to them is the same. */
  const lines = (rows: boolean) => {
    const what = rows ? t("Row") : t("Column"), size = rows ? t("height") : t("width"), now = rows ? working.height : working.width, { step, least, all } = rows ? HEIGHTS : WIDTHS;
    const chosen = [r && t("top {0} {0|row|rows}", r), c && t("through col {0}", columnName(c - 1))].filter(Boolean).join(", ");
    return <>
      {row([
        { icon: rows ? "BetweenHorizontalStart" : "BetweenVerticalStart", label: rows ? t("Insert above") : t("Insert left"), name: rows ? t("Insert row above") : t("Insert column left"), onPress: () => working.insert(rows, false) },
        { icon: rows ? "BetweenHorizontalEnd" : "BetweenVerticalEnd", label: rows ? t("Insert below") : t("Insert right"), name: rows ? t("Insert row below") : t("Insert column right"), onPress: () => working.insert(rows, true) },
        { icon: "Trash2", label: t("Delete {0}", what), onPress: () => working.remove(rows) },
        { icon: "EyeOff", label: t("Hide"), name: t("Hide {0}", what), onPress: () => working.hide(rows) },
        { icon: "Eye", label: t("Unhide"), name: t("Unhide {0}", what), onPress: () => working.show(rows) },
      ])}
      {row([
        { icon: rows ? "UnfoldVertical" : "UnfoldHorizontal", label: t("Auto {0}", size), name: t("Auto-fit {0} {1}", what, size), onPress: () => working.fit(rows) },
        { icon: "Snowflake", label: t("Freeze panes"), on: frozen, onPress: event => menu(t("Freeze panes"), event, [
          [{ ...item("here", chosen ? t("Freeze {0}", chosen) : t("Freeze above and left of cell"), "Snowflake", () => working.freeze(r, c)), disabled: !chosen }, item("row", t("Freeze top row"), "PanelTop", () => working.freeze(1, 0)), item("column", t("Freeze first column"), "PanelLeft", () => working.freeze(0, 1))],
          [frozen && item("none", t("Unpin"), "X", () => working.freeze(0, 0))],
        ]) },
      ], <Stepper {...sized} label={`${what} ${size}`} value={now} onLess={now - step < least ? undefined : () => working.resize(rows, now - step)} onMore={() => working.resize(rows, now + step)}
        onPress={event => menu(`${what} ${size}`, event, [all.map(px => item(String(px), String(px), "Ruler", () => working.resize(rows, px), px === now))])} />)}
    </>;
  };
  const rows: Record<WorkPlace, () => ReactNode> = {
    edit: () => <>
      {row(edits)}
      {row([
        { icon: "ArrowDownToLine", label: t("Fill down"), onPress: () => working.fill(true) }, { icon: "ArrowRightToLine", label: t("Fill right"), name: t("Fill right##2"), onPress: () => working.fill(false) },
        { icon: "ListOrdered", label: t("Fill series"), onPress: working.series },
      ])}
    </>,
    rows: () => lines(true), columns: () => lines(false),
    sums: () => <>
      {row(SUMS.map(([how, label, icon]) => ({ icon, label, onPress: () => void working.sum(how) })))}
      {row([{ icon: "CalendarDays", label: t("Today's date"), onPress: working.today }, { icon: "Calculator", label: t("Calculate now"), onPress: working.calculate }])}
    </>,
    data: () => row([
      { icon: "ArrowDownNarrowWide", label: t("Ascending"), name: t("Sort column ascending"), onPress: () => working.sort(false) }, { icon: "ArrowDownWideNarrow", label: t("Descending"), name: t("Sort column descending"), onPress: () => working.sort(true) }, filter,
      { icon: "CopyMinus", label: t("Remove duplicates"), onPress: event => menu(t("Remove duplicates"), event, [[item("all", t("Rows matching all columns"), "Rows3", () => working.unique(false)), item("one", t("Rows matching column {0}", columnName(c)), "Columns3", () => working.unique(true))]]) },
    ]),
  };
  const tab = (id: WorkPlace, icon: string, label: string): BarAction => ({ icon, label, on: place === id, onPress: () => show(id) });
  return <ActionBar {...sized} text={low ? undefined : text} side={low ? [] : side} places actions={[tab("edit", "Pencil", t("Edit")), tab("rows", "Rows3", t("Row")), tab("columns", "Columns3", t("Column")), tab("sums", "Sigma", t("Formulas")), tab("data", "ArrowDownUp", t("Data")), { icon: "X", label: t("Close"), name: t("Close cell actions"), onPress: close }, ...low ? side : []]}>
    <ToolRows>{place && rows[place]()}</ToolRows>
  </ActionBar>;
}
