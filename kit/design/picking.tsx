import type { PluginTheme } from "../../host/contract";
import { Icon } from "../../host/ui";
import type { ReactNode } from "react";
import { type GestureResponderEvent, Text, View } from "react-native";
import { ActionBar, type BarAction, Header, line, TextButton, type } from "./look";
import { IconButton } from "./ui";
import { t } from "../../core/shared/words";

/** What is picked in a list. `all` is not there while the list has nothing to pick. */
interface Picking { theme: PluginTheme; count: number; allLabel?: string; all?(): void; clear(): void }
const words = (count: number) => count ? t("{0} selected", count) : t("Select items");

/** The top of a phone page while things in it are picked. `from` names the list; `onFrom` and `onSearch` lead to more of them elsewhere. What else can be done stands at its end. */
export const PickHeader = ({ theme, count, all, allLabel, clear, from, onFrom, onSearch, children }: Picking & { from: string; onFrom?(event: GestureResponderEvent): void; onSearch?(): void; children?: ReactNode }) =>
  <Header theme={theme} title={words(count)} onTitle={onFrom} titleName={onFrom && t("{0}, go to another folder from {1}", words(count), from)}
    before={<IconButton theme={theme} compact icon="X" label={t("Clear selection")} onPress={clear} />}
    detail={<View style={{ ...line, gap: 4 }}>
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: type(theme).small, flexShrink: 1 }}>{from}</Text>
      {onFrom && <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />}
    </View>}>
    {onSearch && <IconButton theme={theme} compact icon="Search" label={t("Find more")} onPress={onSearch} />}
    <TextButton theme={theme} strong label={allLabel ?? t("All##2")} name={allLabel ?? t("Select all")} disabled={!all} onPress={() => all?.()} />
    {children}
  </Header>;

/** What can be done with them, where the thumb is. Beside a pointer there is no header for them, so the count and the way out are here too. */
export const PickBar = ({ theme, compact, count, all, allLabel, clear, onCount, actions }: Picking & { compact: boolean; onCount?(): void; actions: BarAction[] }) =>
  !compact ? <ActionBar theme={theme} compact={false} text={words(count)} onText={onCount} actions={count ? actions : []}
    side={[{ icon: "CheckCheck", label: allLabel ?? t("All##2"), disabled: !all, onPress: () => all?.() }, { icon: "X", label: t("Clear##2"), onPress: clear }]} /> :
  count > 0 && <ActionBar theme={theme} actions={actions} />;
