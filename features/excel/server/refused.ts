import type { Change } from "../shared";
import { t } from "../../../core/shared/words";

/** What Excel did not do, said of the cells or of the sheet. */
const REFUSED = (): Record<Change["do"], string> => ({
  look: t("Couldn't change cell formatting"), plain: t("Couldn't clear cell formatting"), merge: t("Couldn't merge cells. Cells inside a table can't be merged"), split: t("Couldn't unmerge cells"),
  size: t("Couldn't resize rows or columns"), show: t("Couldn't unhide cells"), freeze: t("Couldn't freeze panes here"), dress: t("Couldn't paste formatting. The area may overlap merged cells"),
  copy: t("Couldn't paste into these cells. The area may overlap merged cells or a table"), insert: t("Couldn't insert cells here. The sheet may be full or a table may be in the way"), remove: t("Couldn't delete rows or columns. A table or array formula may be in the way"),
  fit: t("Couldn't autofit cells"), series: t("Couldn't fill series. Start with a cell that has a value and include empty cells to fill"), sort: t("Couldn't sort cells. There may be merged cells, or no table around the selection"),
  unique: t("Couldn't remove duplicates. There may be merged cells, or no table around the selection"), replace: t("Couldn't replace cell text"),
  add: t("Couldn't insert a new sheet. The workbook may be protected"), double: t("Couldn't copy the sheet. The workbook may be protected"), name: t("Couldn't rename the sheet. The name may already exist or contain invalid characters (: \\ / ? * [ ])"),
  move: t("Couldn't move the sheet. The workbook may be protected"), drop: t("Couldn't delete the sheet. At least one sheet must remain visible"),
});
/** Why Excel stopped at a cell or a sheet, from what workers/office.cs says. Undefined for all else that can go wrong. */
export function whyNot(message: string): string | undefined {
  const [, why, cell] = /^(BAD_CELL|PROTECTED):(.+)$/s.exec(message) ?? [];
  if (why) return t("Cell {0}: {1}.", cell, why === "PROTECTED" ? t("Can't write here. The sheet is protected") : t("Excel rejected the value. Check the formula"));
  const [, what, cells] = /^REFUSED:(\w+):(.+)$/s.exec(message) ?? [];
  return what && t("{0}: {1}.", cells, REFUSED()[what as Change["do"]]);
}
