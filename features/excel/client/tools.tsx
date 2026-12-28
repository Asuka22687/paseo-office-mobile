import { Answers } from "../../../kit/design/dialog";
import { Float, Floating } from "../../../kit/design/float";
import { Sheet } from "../../../kit/design/sheet";
import { blockColors, blockOf, BlockRow, corner, Dots, Group, hoveredOf, ink, ListBar, ListRow, Pills, reachOf, ROW, rowPlace, TextButton, Tick, TOUCH, type } from "../../../kit/design/look";
import { contextMenuProps, type Pressed } from "../../../kit/design/menu-state";
import { SearchBox } from "../../../kit/design/search";
import { centeredRow, IconButton } from "../../../kit/design/ui";
import type { PluginTheme, RpcOutput } from "../../../host/contract";
import { FlatList, Icon, ScrollView, TextInput } from "../../../host/ui";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, type TextInput as NativeTextInput, Text, View } from "react-native";
import { Pressable } from "../../../kit/design/press";
import type { excelColumnValuesRpc, excelSummaryRpc } from "../shared";
import { filterChoice, formatNumber } from "./model";
import { friendlyError } from "../../../kit/rpc-retry";
import { t } from "../../../core/shared/words";

// The smaller parts around the grid: the name box, the sheets, the numbers of a selection, the list a cell
// picks its value from, the filter of a column, and what a line has to say about the file.

/** Something about the file in one line. Pressed, it tells the rest. */
export function Notice({ theme, compact, text, detail, action }: { theme: PluginTheme; compact: boolean; text: string; detail: string; action?: ReactNode }) {
  const c = theme.colors, size = type(theme, compact), { edge, apart } = blockOf(compact), [open, setOpen] = useState(false);
  return <View style={{ ...centeredRow, marginHorizontal: edge, marginBottom: apart, paddingRight: 4, borderRadius: compact ? corner.card : corner.button, backgroundColor: blockColors(c).rest }}>
    <Pressable accessibilityRole="button" accessibilityLabel={t("Show details")} accessibilityHint={detail} aria-expanded={open} onPress={() => setOpen(!open)} hitSlop={reachOf(compact)}
      style={{ ...centeredRow, flex: 1, gap: 10, minHeight: compact ? TOUCH : 30, paddingHorizontal: compact ? 14 : 10, paddingVertical: 6 }}>
      <Icon name="ShieldAlert" size={compact ? 18 : 15} color={c.statusWarning} />
      <Text numberOfLines={open ? undefined : 1} style={{ flex: 1, fontSize: size.small, color: c.foreground }}>{open ? detail : text}</Text>
      <Icon name={open ? "ChevronUp" : "ChevronDown"} size={compact ? 16 : 14} color={c.foregroundMuted} />
    </Pressable>
    {action}
  </View>;
}

/** Lies over everything while the PC's Excel does something, so that nothing else is begun, and says so where that takes a moment. */
export function Busy({ theme, compact, onStop }: { theme: PluginTheme; compact: boolean; onStop(): void }) {
  const [long, setLong] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLong(true), 300); return () => clearTimeout(timer); }, []);
  return <View accessibilityLiveRegion="polite" style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" }}>
    {long && <Pills theme={theme}>
      <View style={{ paddingLeft: 16 }}><ActivityIndicator size="small" color={theme.colors.foregroundMuted} /></View>
      <Text style={{ paddingHorizontal: 12, fontSize: type(theme, compact).text, color: theme.colors.foreground }}>{t("Processing in Excel")}</Text>
      <TextButton {...{ theme, compact }} strong label={t("Cancel")} onPress={onStop} />
    </Pills>}
  </View>;
}

/** The sheets of the book, along the lower edge as in Excel. Only the one that is open is filled. Pressed once more, or held, one tells what can be done with it. */
export function SheetTabs({ theme, compact, names, current, opening, onOpen, onMenu, onAdd, children }: {
  theme: PluginTheme; compact: boolean; names: string[]; current: number; /** Still being read. */ opening: number | null; onOpen(index: number): void; onMenu?(index: number, event: Pressed): void; onAdd?(): void; children?: ReactNode;
}) {
  const c = theme.colors, paint = blockColors(c), size = type(theme, compact), { edge } = blockOf(compact);
  return <View style={{ ...centeredRow, backgroundColor: paint.ground }}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ alignItems: "center", gap: compact ? 4 : 2, paddingHorizontal: edge, paddingVertical: compact ? 6 : 3 }}>
      {names.map((name, index) => {
        const on = index === current, color = on ? ink(c) : c.foregroundMuted;
        const menu = (event: Pressed) => onMenu?.(index, event);
        return <Pressable key={name} accessibilityRole="tab" aria-selected={on} onPress={event => on && onMenu ? menu(event) : onOpen(index)} {...onMenu && { onLongPress: menu, ...contextMenuProps(event => { event.preventDefault(); menu(event); }) }} hitSlop={compact ? { top: 6, bottom: 6 } : undefined}
          style={state => ({ ...centeredRow, gap: 6, height: compact ? 36 : 26, minWidth: compact ? TOUCH + 4 : 0, justifyContent: "center", paddingHorizontal: compact ? 16 : 12, borderRadius: compact ? corner.pill : corner.button,
            backgroundColor: on ? paint.on : state.pressed || hoveredOf(state) ? paint.over : "transparent" })}>
          <Text numberOfLines={1} style={{ fontSize: size.text, color, fontWeight: on ? "600" : "500" }}>{name}</Text>
          {index === opening ? <ActivityIndicator size="small" color={color} /> : null}
        </Pressable>;
      })}
      {onAdd && <IconButton theme={theme} compact={compact} icon="Plus" label={t("New sheet")} onPress={onAdd} />}
    </ScrollView>
    {children}
  </View>;
}

/** What the filter leaves, and the columns it is on. Pressed, a column can be filtered otherwise. */
export function FilterBar({ theme, compact, columns, kept, failed, busy, onColumn, onRetry, onClear }: {
  theme: PluginTheme; compact: boolean; columns: { col: number; name: string }[]; kept: number | undefined; failed: boolean; busy: boolean; onColumn(col: number): void; onRetry(): void; onClear(): void;
}) {
  const c = theme.colors, sized = { theme, compact };
  return <ListBar {...sized} start={failed ? <TextButton {...sized} icon="RotateCw" tone="danger" label={t("Filter failed. Retry")} onPress={onRetry} /> :
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ alignItems: "center" }}>
      <Text style={{ paddingHorizontal: compact ? 10 : 8, fontSize: type(theme, compact).small, color: c.foregroundMuted }}>{kept === undefined ? t("Filtering") : t("{0} {0|row|rows} shown", kept.toLocaleString())}</Text>
      {columns.map(({ col, name }) => <View key={col} style={{ maxWidth: 200 }}><TextButton {...sized} icon="ListFilter" tone="accent" label={name} name={t("Change {0} filter", name)} onPress={() => onColumn(col)} /></View>)}
      {busy ? <ActivityIndicator size="small" color={c.foregroundMuted} /> : null}
    </ScrollView>}>
    <TextButton {...sized} label={t("Clear##2")} name={t("Clear all filters")} strong onPress={onClear} />
  </ListBar>;
}

// ---------------------------------------------------------------------------------------------
// Name box

/** Shows the selection's address; typing another address and pressing Enter goes there. */
export function NameBox({ theme, compact, name, onSubmit, onDone }: {
  theme: PluginTheme; compact: boolean; name: string;
  /** Returns false when the text is not an address, which keeps it in the box to fix. */
  onSubmit(text: string): boolean;
  /** Typing ended, by going somewhere or by leaving the box. */
  onDone(): void;
}) {
  const colors = theme.colors;
  const [text, setText] = useState<string | null>(null);
  const ref = useRef<NativeTextInput>(null);
  return (
    <TextInput
      ref={ref}
      accessibilityLabel={t("Cell reference")}
      value={text ?? name}
      onFocus={() => setText(name)}
      onChangeText={setText}
      onSubmitEditing={() => {
        if (text === null || text.trim() === "" || onSubmit(text)) {
          setText(null);
          ref.current?.blur();
          onDone();
        }
      }}
      onBlur={() => setText(null)}
      onKeyPress={(event) => {
        if (event.nativeEvent.key !== "Escape") return;
        setText(null);
        ref.current?.blur();
        onDone();
      }}
      selectTextOnFocus
      autoCapitalize="characters"
      autoCorrect={false}
      returnKeyType="go"
      style={{
        // A phone has no room for boxes: the field is all of the line, and shows only while it is written in.
        width: compact ? 64 : 92,
        height: compact ? TOUCH : 28,
        paddingVertical: 0,
        paddingLeft: compact ? 8 : 6,
        paddingRight: 0,
        // Of a cut address one would read another: C1:C303 for C1:C3030.
        fontSize: Math.min(type(theme, compact).small, Math.max(8, (compact ? 54 : 84) / 0.6 / (text ?? name).length)),
        color: colors.foreground,
        borderRadius: corner.button,
        backgroundColor: compact && text === null ? "transparent" : blockColors(colors)[text === null ? "rest" : "on"],
      }}
    />
  );
}

// ---------------------------------------------------------------------------------------------
// The numbers of a selection

type Summary = RpcOutput<typeof excelSummaryRpc>;

/** All of a text that is too long for the line above and maybe for its cell, so that nobody has to go into that to read it. Four lines at once, and a short one not at all. */
export function WholeText({ theme, compact, text }: { theme: PluginTheme; compact: boolean; text: string }) {
  const { colors } = theme, size = type(theme, compact).text, line = Math.round(size * 1.4);
  return text.length > 20 || text.includes("\n") ? <ScrollView style={{ flexGrow: 0, maxHeight: line * 4 + 16, backgroundColor: blockColors(colors).ground }} contentContainerStyle={{ paddingHorizontal: 24, paddingVertical: 8 }}>
    <Text selectable style={{ fontSize: size, lineHeight: line, color: colors.foreground }}>{text}</Text>
  </ScrollView> : null;
}

/** Sum, average and count of the selection, as Excel's status bar. Pressing copies the sum. */
export function SummaryBar({ theme, compact, summary, loading, onCopy }: { theme: PluginTheme; compact: boolean; summary: Summary | undefined; loading: boolean; onCopy(text: string): void }) {
  const colors = theme.colors, size = type(theme, compact).small;
  const parts: [string, string][] = [];
  if (summary && summary.numbers > 0) {
    parts.push([t("Sum"), formatNumber(summary.sum)], [t("Average"), formatNumber(summary.sum / summary.numbers)]);
  }
  if (summary && summary.filled > 0) parts.push([t("Count"), formatNumber(summary.filled)]);
  if (summary && summary.numbers > 1 && summary.min !== null && summary.max !== null) {
    parts.push([t("Min"), formatNumber(summary.min)], [t("Max"), formatNumber(summary.max)]);
  }
  if (parts.length === 0 && !loading) return null;
  return (
    <Pressable
      accessibilityLabel={t("Copy selection summary")}
      // While it is loading, the numbers are still those of what was picked before.
      disabled={loading || !summary || summary.numbers === 0}
      onPress={() => summary && onCopy(String(Number(summary.sum.toPrecision(15))))}
      style={{ ...centeredRow, flexWrap: "wrap", columnGap: 12, alignContent: "center", minHeight: compact ? TOUCH : 26, paddingHorizontal: compact ? 24 : 14, paddingVertical: 3, backgroundColor: blockColors(colors).ground }}
    >
      {parts.map(([label, value]) => (
        <Text key={label} style={{ fontSize: size, color: colors.foregroundMuted }}>
          {label} <Text style={{ color: colors.foreground, fontWeight: "600" }}>{value}</Text>
        </Text>
      ))}
      {summary?.partial ? <Text style={{ fontSize: size, color: colors.foregroundMuted }}>{t("(Excludes unsaved formulas & dates)")}</Text> : null}
      {loading ? <ActivityIndicator size="small" color={colors.foregroundMuted} /> : null}
    </Pressable>
  );
}

// ---------------------------------------------------------------------------------------------
// The list a cell picks its value from

export function ListPicker({ theme, compact, title, options, current, onPick, onType, onClose }: {
  theme: PluginTheme; compact: boolean; title: string; options: string[]; current: string;
  onPick(option: string): void;
  /** The user wants to type a value instead. */
  onType(): void;
  onClose(): void;
}) {
  const { apart } = blockOf(compact), high = compact ? ROW : 34;
  return (
    <Sheet theme={theme} compact={compact} title={title} close={onClose} height={(options.length + 2) * high + apart * 2}>
        <Floating theme={theme} compact={compact} sheet list={"options|" + title}><Float>{({ list }) => <FlatList
          {...list}
          style={{ flex: 1, minHeight: 0 }}
          data={options}
          keyExtractor={(option, index) => `${index}:${option}`}
          renderItem={({ item }) => (
            <ListRow theme={theme} compact={compact} current={item === current} style={rowPlace(compact, high)} lines={2} title={item} onPress={() => onPick(item)} />
          )}
        />}</Float></Floating>
        <View>
          <Dots colors={theme.colors} />
          <Group compact={compact}>
            <ListRow theme={theme} compact={compact} title={t("Type value")} onPress={onType} />
            <ListRow theme={theme} compact={compact} title={t("Clear##3")} onPress={() => onPick("")} />
          </Group>
        </View>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------
// The filter of one column

const EMPTY_LABEL = t("(Blank)");

export function FilterPicker({ theme, compact, title, queryKey, load, selected, onApply, onClose }: {
  theme: PluginTheme; compact: boolean; title: string;
  /** Names the column and file version, for caching its values. */
  queryKey: unknown[];
  load(): Promise<RpcOutput<typeof excelColumnValuesRpc>>;
  /** The values showing now; null when the column is not filtered. */
  selected: string[] | null;
  /** The values to show; null takes the filter off this column. */
  onApply(values: string[] | null): void;
  onClose(): void;
}) {
  const colors = theme.colors, size = type(theme, compact), sized = { theme, compact }, { edge } = blockOf(compact), high = compact ? 50 : 32;
  const column = useQuery({ queryKey, queryFn: load, staleTime: 60_000, retry: false });
  const [checked, setChecked] = useState<Set<string> | null>(selected ? new Set(selected) : null);
  const [search, setSearch] = useState("");
  const all = column.data?.values ?? [];
  const needle = search.trim().toLowerCase();
  const listed = useMemo(
    () => (needle ? all.filter(([value]) => (value || EMPTY_LABEL).toLowerCase().includes(needle)) : all),
    [all, needle],
  );
  // No set yet means everything is checked.
  const isOn = (value: string) => checked === null || checked.has(value);
  const check = (values: string[], on: (value: string) => boolean) => {
    const next = new Set(checked ?? all.map(([each]) => each));
    for (const value of values) if (on(value)) next.add(value); else next.delete(value);
    setChecked(next);
  };
  /** Checks or clears the values listed; with a search, that is only the matches. */
  const setListed = (on: boolean) => needle ? check(listed.map(([value]) => value), () => on) : setChecked(on ? null : new Set());
  // With a search, Enter keeps just the matches that are checked, as Excel's filter box does.
  const choice = column.data ? filterChoice(all.map(([value]) => value), needle ? listed.map(([value]) => value) : null, checked) : undefined;
  const apply = () => {
    if (choice !== undefined) onApply(choice);
  };
  const chosen = all.reduce((count, [value]) => count + (isOn(value) ? 1 : 0), 0);

  return (
    <Sheet {...sized} title={title} close={onClose} gap={0} height={column.data && !column.data.truncated ? all.length * high + (compact ? 180 : 130) : Infinity}>
        <View style={{ flexDirection: "row", paddingHorizontal: edge }}><SearchBox {...sized} value={search} onChangeText={setSearch} onSubmit={apply} label={t("Search values")} /></View>
        <ListBar {...sized} text={column.data ? t("{0}/{1} selected", chosen.toLocaleString(), all.length.toLocaleString()) : ""}>
          <TextButton {...sized} strong label={t("Select all")} onPress={() => setListed(true)} />
          <TextButton {...sized} strong label={t("Clear all")} onPress={() => setListed(false)} />
        </ListBar>
        {column.isError ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 }}>
            <Text style={{ color: colors.foreground, textAlign: "center", fontSize: size.text }}>{friendlyError(column.error)}</Text>
            <TextButton {...sized} icon="RotateCw" label={t("Retry")} tone="accent" onPress={() => void column.refetch()} />
          </View>
        ) : !column.data ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
            <ActivityIndicator color={colors.foregroundMuted} />
          </View>
        ) : (
          <Floating {...sized} sheet list={"values|" + title}><Float>{({ list }) => <FlatList
            {...list}
            style={{ flex: 1, minHeight: 0 }}
            data={listed}
            extraData={checked}
            keyExtractor={([value]) => value}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={20}
            renderItem={({ item: [value, count] }) => {
              const on = isOn(value);
              return (
                <BlockRow colors={colors} compact={compact} accessibilityRole="checkbox" aria-checked={on} onPress={() => check([value], () => !on)}
                  style={rowPlace(compact, high)}>
                  <Tick colors={colors} compact={compact} on={on} />
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: size.name, color: value ? colors.foreground : colors.foregroundMuted }}>{value || EMPTY_LABEL}</Text>
                  <Text style={{ fontSize: size.small, color: colors.foregroundMuted }}>{count}</Text>
                </BlockRow>
              );
            }}
            ListEmptyComponent={<Text style={{ padding: 24, fontSize: size.text, textAlign: "center", color: colors.foregroundMuted }}>{t("No matching values.")}</Text>}
            ListFooterComponent={
              column.data.truncated ? (
                <Text style={{ padding: 12, fontSize: size.small, textAlign: "center", color: colors.foregroundMuted }}>{t("Showing only {0} unique values. Rows with unlisted values will be hidden.", all.length)}</Text>
              ) : null
            }
          />}</Float></Floating>
        )}
        <View style={{ padding: edge }}>
          <Answers {...sized} answers={[selected ? { label: t("Clear column filter"), onPress: () => onApply(null) } : { label: t("Cancel"), onPress: onClose }, { label: t("Apply"), tone: "accent", disabled: choice === undefined, onPress: apply }]} />
        </View>
    </Sheet>
  );
}
