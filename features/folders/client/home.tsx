import { Icon } from "../../../host/ui";
import { type GestureResponderEvent, RefreshControl, ScrollView } from "react-native";
import { useFloat } from "../../../kit/design/float";
import { displayPath } from "../../../kit/files/model";
import type { NativeColors } from "../../../kit/design/native";
import { blockOf, Group, ink, ListHead, ListRow, Tile } from "../../../kit/design/look";

export interface Place { path: string; label: string; icon: string; /** Below its name. */ detail?: string; /** Held. */ onMenu?(event: GestureResponderEvent): void }

/** Where a phone begins, as the first page of Samsung's My Files: the places one goes to most, the drives, and where one was last. */
export function Home({ colors, home, groups, pull, open }: { colors: NativeColors; home?: string; groups: [title: string, places: Place[]][]; pull?: { refreshing: boolean; onRefresh(): void }; open(path: string): void }) {
  const { theme } = colors, { top, bottom, list } = useFloat();
  return <ScrollView {...list} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingTop: top, paddingBottom: bottom + blockOf(true).apart * 2 }} refreshControl={pull && <RefreshControl {...pull} progressViewOffset={top} />}>
    {groups.map(([title, places]) => places.length > 0 && [<ListHead key={title} theme={theme}>{title}</ListHead>, <Group key={title + "."}>
      {places.map(({ path, label, icon, detail = displayPath(path, home, true), onMenu }, at) => <ListRow key={path} line={at < places.length - 1 && 60} theme={theme} middle title={label} detail={detail} onPress={() => open(path)} onLongPress={onMenu}
        icon={<Tile colors={colors} tint={ink(colors)}><Icon name={icon} size={22} color={ink(colors)} /></Tile>} style={{ paddingLeft: 8 }} />)}
    </Group>])}
  </ScrollView>;
}
