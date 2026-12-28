import type { PluginTheme } from "../../host/contract";
import { FlatList } from "../../host/ui";
import { type ComponentProps, isValidElement, type ReactElement, type ReactNode, type Ref, useEffect, useState } from "react";
import { type GestureResponderEvent, Text, View } from "react-native";
import { useAndroidBack } from "../back";
import { Drawer } from "./drawer";
import { Between, Floating, type Tells, useFloat } from "./float";
import { blockColors, blockOf, Header, line, ListRow, type } from "./look";
import { useMenu } from "./menu";
import type { MenuItem } from "./menu-state";
import { PickBar, PickHeader } from "./picking";
import { SearchBox, type useSearch } from "./search";
import { Empty, ErrorView, IconButton, LoadingView } from "./ui";
import { t } from "../../core/shared/words";

type Off = false | null | undefined;
/**
 * A page of the plugin, the same for every feature: it is told what is on it, and where all of that stands, how it moves and what going back does is said
 * here. On a phone that is One UI's: buttons over a list that make room for it, places in a drawer, words to look for in place of the title. A new feature
 * begins with this and `Rows`; a new One UI changes this file and not the features.
 */
export function Page({ theme, compact, hidden, list, title, detail, detailIcon, titleName, onTitle, back, places, search, buttons, menu, picking, below, lines, foot, still, up, onBack, children }: {
  theme: PluginTheme; compact: boolean; /** Another page is in front of it. */ hidden?: boolean; /** Names what is listed: another list begins as it was left. */ list: string;
  title: string; /** In small letters with it. */ detail?: string; detailIcon?: string; titleName?: string; /** Shows where else to go. */ onTitle?(event: GestureResponderEvent): void;
  /** The arrow at its top left. */ back?: { label: string; onPress(): void } | Off;
  /** Many places, or places within others: they are in a drawer behind ☰. */ places?: Omit<Parameters<typeof Drawer>[0], "theme" | "close"> | Off;
  search?: ReturnType<typeof useSearch> & { hint: string; onSubmit?(): void; onDown?(): void; /** What was looked for before, while nothing is typed. */ recent?: ReactNode };
  /** At most two beside the search and ⋮. */ buttons?: ReactNode; /** What stands behind ⋮. */ menu?(): (MenuItem | Off)[][];
  /** While things in it are picked. */ picking?: Omit<ComponentProps<typeof PickHeader> & ComponentProps<typeof PickBar>, "theme" | "compact" | "onSearch" | "children"> | Off;
  /** One line over the list: how much there is and in what order (`ListBar`). It may lead to the `places` too. */ below?: ReactNode | ((places: () => void) => ReactNode); /** What was just done, over the lower edge. */ lines?: ReactNode; /** An `ActionBar` or a `Fab`. */ foot?: ReactNode;
  still?: boolean; up?: Ref<() => void>; /** What going back does here, if it is not `back`. Saying false leaves it to Paseo. */ onBack?(): boolean | void; children: ReactNode;
}) {
  const [drawn, setDrawn] = useState(false), menus = useMenu(theme, compact), button = { theme, compact }, size = type(theme, compact), { edge, apart } = blockOf(compact);
  const claim = useAndroidBack(!hidden, () => {
    if (picking) return picking.clear();
    if (search?.open) return search.end();
    return onBack ? onBack() : back ? back.onPress() : false;
  });
  // Looking for more to pick is over with the picking.
  useEffect(() => { if (!picking && search?.open && !search.text) search.end(); }, [!picking]);
  const way = back ? <IconButton {...button} icon="ArrowLeft" label={back.label} onPress={back.onPress} /> : places ? <IconButton {...button} icon="Menu" label={t("Open {0}", places.title)} onPress={() => setDrawn(true)} /> : undefined;
  const field = search && (search.open || !compact) && <SearchBox {...button} value={search.text} onChangeText={search.set} label={search.hint} autoFocus={compact && !search.text} onFocused={search.onFocused} onSubmit={search.onSubmit} onDown={search.onDown} onClose={compact ? search.end : undefined} />;
  const tools = <>
    {compact && search && <IconButton {...button} icon="Search" label={t("Search")} onPress={search.begin} />}
    {buttons}
    {menu && <IconButton {...button} icon="EllipsisVertical" label={t("{0} menu", title)} onPress={event => menus.open(title, event, menu())} />}
  </>;
  const recent = search?.focused && !search.text && search.recent, show = () => setDrawn(true), under = typeof below === "function" ? below(show) : below;
  const over = compact && <>
    {picking && <PickHeader theme={theme} {...picking} onFrom={places ? show : picking.onFrom} onSearch={search && !search.open ? search.begin : undefined} />}
    {!field && !picking && <Header theme={theme} before={way} title={title} detail={detail} detailIcon={detailIcon} titleName={titleName} onTitle={onTitle}>{tools}</Header>}
  </>;
  const head = compact ? <>{recent}{under}</> : <View style={{ gap: apart, padding: edge }}>
    <View style={{ ...line, gap: 2 }}>
      {way}
      <Text numberOfLines={1} accessibilityRole="header" style={{ flex: 1, paddingHorizontal: 4, color: theme.colors.foreground, fontSize: size.large, fontWeight: "700" }}>
        {title}{!!detail && <Text style={{ color: theme.colors.foregroundMuted, fontSize: size.small, fontWeight: "400" }}>{"  " + detail}</Text>}
      </Text>
      {tools}
    </View>
    {(field || under) && <View style={{ ...line, gap: 6 }}>{field}{under}</View>}
    {recent}
  </View>;
  return <View style={{ flex: 1, backgroundColor: blockColors(theme.colors).ground }} onTouchStart={claim}>
    <Floating theme={theme} compact={compact} list={list} still={still || !!picking || !!search?.focused} up={up} title={over} field={compact && field} head={head} lines={lines} foot={picking ? <PickBar {...button} {...picking} /> : foot}>{children}</Floating>
    {places && drawn && <Drawer theme={theme} {...places} close={() => setDrawn(false)} />}
    {menus.view}
  </View>;
}

type ListProps<T> = Omit<ComponentProps<typeof FlatList<T>>, "data" | "renderItem">;
/**
 * The list of a page, whatever has become of it: on its way, not to be had, empty, or there. `row` says what stands in a line of it, as `ListRow` takes it.
 * With `again` a phone's list is read anew when it is pulled down; leave that out where every look at it asks anyway.
 */
export function Rows<T>({ theme, compact, data, problem, retry, again, empty, waiting, row, tells, own, ...list }: ListProps<T> & {
  theme: PluginTheme; compact: boolean; data?: readonly T[]; /** Why there is none, in the user's words. */ problem?: string | Off; retry?(): void; again?(): Promise<unknown>;
  empty: string; waiting?: string; /** What `ListRow` takes, or a line of its own. */ row(item: T, index: number): Omit<ComponentProps<typeof ListRow>, "theme" | "compact"> | ReactElement; tells?: Tells; own?: Parameters<typeof useFloat>[0];
}) {
  const float = useFloat(own, tells), { edge, gap } = blockOf(compact), [pulled, setPulled] = useState(false);
  if (!data) return <Between>{problem ? <ErrorView theme={theme} message={problem} onRetry={retry} /> : <LoadingView theme={theme} compact={compact} list label={waiting} />}</Between>;
  return <FlatList windowSize={5} keyboardShouldPersistTaps="handled" {...float.list} {...list} data={data as T[]} refreshing={pulled} onRefresh={again && (() => { setPulled(true); void again().catch(() => {}).finally(() => setPulled(false)); })} contentContainerStyle={{ flexGrow: 1, paddingTop: float.top, paddingBottom: 16 + float.bottom }}
    ListEmptyComponent={<Empty theme={theme} icon="Inbox" title={empty} />}
    renderItem={({ item, index }) => {
      const says = row(item, index);
      return isValidElement(says) ? says : <ListRow theme={theme} compact={compact} line={index < data.length - 1 && ("icon" in says && says.icon ? 66 : 14)} style={{ marginHorizontal: edge, marginBottom: gap }} {...says as Exclude<typeof says, ReactElement>} />;
    }} />;
}
