import type { ReactNode } from "react";
import { Text } from "react-native";
import type { PluginTheme } from "../../../host/contract";
import { ActionBar, type BarAction, BarButton } from "../../../kit/design/look";
import type { useMenu } from "../../../kit/design/menu";
import { Edges, Stepper, type Swatch, Swatches, ToolRow, ToolRows } from "../../../kit/design/palette";
import { IconButton } from "../../../kit/design/ui";
import { type Formats, LINES } from "./formats";
import { type Kind, kindOf, KINDS } from "./looks";
import type { Places } from "./places";
import { korean, t } from "../../../core/shared/words";

// The tools for how cells look, in the place of the bar that they are opened from. The table stays in sight and in use above them.

export type LookPlace = "letters" | "color" | "fill" | "stand" | "lines" | "numbers";
/** The sizes that Excel has in its list. One more or less goes to the next of them. */
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
const swatches = (none: string, colors: string): Swatch[] => [{ color: null, label: none }, ...colors.split(" · ").map(each => { const [label, color] = each.split("#"); return { color: "#" + color, label }; })];
/** The colors of Excel's own palette that offices use most, those for letters dark and those for cells pale ones first. */
const LETTERS = swatches(t("Auto"), t("Red#FF0000 · Blue#0070C0 · Green#00B050 · Orange#ED7D31 · Purple#7030A0 · Gray#7F7F7F · Dark red#C00000 · Dark blue#002060 · Sky#00B0F0 · Lime#92D050 · Yellow#FFFF00 · White#FFFFFF · Black#000000"));
const CELLS = swatches(t("None"), t("Yellow#FFFF00 · Light yellow#FFF2CC · Light green#E2EFDA · Light blue#DDEBF7 · Light orange#FCE4D6 · Light gray#EDEDED · Gray#BFBFBF · Orange#FFC000 · Lime#92D050 · Sky#00B0F0 · Red#FF0000 · Blue#0070C0 · Dark blue#002060 · White#FFFFFF"));
type EdgeName = Parameters<typeof Edges>[0]["lines"][number];
const EDGES: [keyof typeof LINES, string, EdgeName[], boolean?][][] = [
  [["all", t("All"), ["top", "bottom", "left", "right", "across", "down"]], ["outside", t("Outside"), ["top", "bottom", "left", "right"]], ["thick", t("Thick outside"), ["top", "bottom", "left", "right"], true], ["inside", t("Inside"), ["across", "down"]], ["none", t("None"), []]],
  [["top", t("Top"), ["top"]], ["bottom", t("Bottom"), ["bottom"]], ["left", t("Left"), ["left"]], ["right", t("Right"), ["right"]]],
];
/** What numbers are written as, with a sign for each that is drawn like an icon. */
const NUMBERS: [Kind, string, string][] = [["general", t("General"), "123"], ["number", t("Number"), "1,234"], ["money", t("Currency"), korean() ? "₩" : "$"], ["percent", t("Percent"), "%"], ["date", t("Date"), "7/1"], ["time", t("Time"), "0:00"], ["text", t("Text"), korean() ? t("A") : "A"]];

/** `text` and `side` are what the bar says of what is not saved yet, and how to save it. `menu` opens one of the page. In a `low` window, as on a phone held sideways, each place has one row and all buttons share one, or nothing would be left of the table. */
export function FormatPanel({ theme, compact, low, at, formats, text, side, menu }: { theme: PluginTheme; compact: boolean; low?: boolean; at: Places<LookPlace>; formats: Formats; text?: string; side: BarAction[]; menu: ReturnType<typeof useMenu>["open"] }) {
  const { show, close } = at, { style, merged, set, merge, split, places } = formats, sized = { theme, compact }, size = style.size ?? 11;
  const toggle = (icon: string, label: string, on: boolean, press: () => void) => <IconButton key={label} {...sized} icon={icon} label={label} on={on} onPress={press} />;
  const button = (action: BarAction) => <BarButton key={action.label} {...sized} shape={compact ? "tall" : "plain"} {...action} />;
  const place = !low && (at.place === "color" || at.place === "fill") ? "letters" : at.place;
  const smaller = SIZES.filter(each => each < size).pop(), larger = SIZES.find(each => each > size), kind = kindOf(style.format);
  const color = () => <ToolRow compact={compact}><Swatches {...sized} icon="Baseline" label={t("Font color")} value={style.color ?? null} colors={LETTERS} onPick={color => set({ color })} /></ToolRow>;
  const fill = () => <ToolRow compact={compact}><Swatches {...sized} icon="PaintBucket" label={t("Fill")} value={style.bg ?? null} colors={CELLS} onPick={bg => set({ bg })} /></ToolRow>;
  const rows: Record<LookPlace, () => ReactNode> = {
    color, fill,
    letters: () => <>
      <ToolRow compact={compact}>
        {toggle("Bold", t("Bold"), !!style.bold, () => set({ bold: !style.bold }))}
        {toggle("Italic", t("Italic"), !!style.italic, () => set({ italic: !style.italic }))}
        {toggle("Underline", t("Underline"), !!style.underline, () => set({ underline: !style.underline }))}
        {toggle("Strikethrough", t("Strikethrough"), !!style.strike, () => set({ strike: !style.strike }))}
        <Stepper {...sized} label={t("Font size")} value={size} onLess={smaller === undefined ? undefined : () => set({ size: smaller })} onMore={larger === undefined ? undefined : () => set({ size: larger })}
          onPress={event => menu(t("Font size"), event, [SIZES.map(each => ({ id: String(each), icon: "Type", label: String(each), on: each === size, onSelect: () => set({ size: each }) }))])} />
      </ToolRow>
      {!low && color()}{!low && fill()}
    </>,
    stand: () => <>
      <ToolRow compact={compact}>
        {([["left", "TextAlignStart", t("Align left")], ["center", "TextAlignCenter", t("Align center")], ["right", "TextAlignEnd", t("Align right")]] as const).map(([h, icon, label]) => toggle(icon, label, style.h === h, () => set({ h: style.h === h ? null : h })))}
        {([["top", "AlignVerticalJustifyStart", t("Align top")], ["middle", "AlignVerticalJustifyCenter", t("Align middle")], ["bottom", "AlignVerticalJustifyEnd", t("Align bottom")]] as const).map(([v, icon, label]) => toggle(icon, label, (style.v ?? "bottom") === v, () => set({ v })))}
      </ToolRow>
      <ToolRow compact={compact}>
        <BarButton {...sized} shape="wide" icon="TextWrap" label={t("Wrap text")} on={!!style.wrap} onPress={() => set({ wrap: !style.wrap })} />
        <BarButton {...sized} shape="wide" icon={merged ? "TableCellsSplit" : "TableCellsMerge"} label={merged ? t("Unmerge") : t("Merge")} name={merged ? t("Unmerge") : t("Merge and center")} on={merged} onPress={() => merged ? split() : void merge()} />
      </ToolRow>
    </>,
    lines: () => EDGES.map((row, index) => <ToolRow key={index} compact={compact}>
      {row.map(([id, label, lines, thick]) => button({ icon: "", label, name: label === t("None") ? t("No border") : t("{0} border", label), mark: (color, side) => <Edges colors={theme.colors} {...{ color, lines, thick }} size={side} />, onPress: () => set(LINES[id]) }))}
    </ToolRow>),
    numbers: () => <>
      <ToolRow compact={compact}>
        {NUMBERS.map(([id, label, sign]) => button({ icon: "", label, on: kind === id, mark: color => <Text style={{ color, fontSize: compact ? 14 : 12, lineHeight: compact ? 22 : 15, fontWeight: "600" }}>{sign}</Text>, onPress: () => set({ format: KINDS[id] }) }))}
      </ToolRow>
      <ToolRow compact={compact}>
        <BarButton {...sized} shape="wide" icon="DecimalsArrowLeft" label={t("Decrease decimal")} onPress={() => places(-1)} />
        <BarButton {...sized} shape="wide" icon="DecimalsArrowRight" label={t("Increase decimal")} onPress={() => places(1)} />
      </ToolRow>
    </>,
  };
  const tab = (id: LookPlace, icon: string, label: string): BarAction => ({ icon, label, on: place === id, onPress: () => show(id) });
  return <ActionBar {...sized} text={low ? undefined : text} side={low ? [] : side} places actions={[tab("letters", "Type", t("Font")), ...low ? [tab("color", "Baseline", t("Font color")), tab("fill", "PaintBucket", t("Fill"))] : [], tab("stand", "TextAlignCenter", t("Align")), tab("lines", "Grid2x2", t("Borders")), tab("numbers", "Percent", t("Format")), { icon: "X", label: t("Close"), name: t("Close format"), onPress: close }, ...low ? side : []]}>
    <ToolRows>{place && rows[place]()}</ToolRows>
  </ActionBar>;
}
