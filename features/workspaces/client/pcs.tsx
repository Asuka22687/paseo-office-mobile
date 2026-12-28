import { Icon } from "../../../host/ui";
import { Text, View, type GestureResponderEvent } from "react-native";
import { Pressable } from "../../../kit/design/press";
import { item, type MenuItem } from "../../../kit/design/menu-state";
import { blockColors, blockOf, corner, Count, hoveredOf, ink, line, reachOf, ROW, rowCorners, TOUCH, type } from "../../../kit/design/look";
import { IconButton } from "../../../kit/design/ui";
import { Mark } from "./mark";
import type { Pc } from "./model";
import type { Look } from "./rows";
import { t } from "../../../core/shared/words";

/**
 * Whose workspaces are shown, in one line however many PCs there are. Pressing it brings all of them. On a phone it stands in Paseo's own
 * button of the PCs, over all that scrolls. `elsewhere` is how many wait for the user on the PCs that are not shown, and how many are at work there.
 */
export function PcChoice({ look: { colors, compact }, own, off, elsewhere: { waiting, working }, inButton, onPress }: { look: Look; own: Pc | null; off: number; elsewhere: { waiting: number; working: number }; inButton?: boolean; onPress(event: GestureResponderEvent): void }) {
  const size = type(colors.theme, compact), name = own?.name ?? t("All PCs"), says = own ? own.state === "lost" ? t("Offline") : "" : off ? t("{0} offline", off) : "";
  return <Pressable accessibilityRole="button" accessibilityLabel={[name, says, waiting && t("{0} needing attention on other PCs", waiting), working && t("{0} in progress on other PCs", working)].filter(Boolean).join(", ")} accessibilityHint={t("Choose which PC to view")} onPress={onPress} hitSlop={reachOf(compact)}
    style={state => ({ ...line, ...inButton ? { maxWidth: 132, gap: 3, paddingLeft: 6, paddingRight: 10 } : { flex: 1, minWidth: 0, gap: 6, paddingHorizontal: compact ? 14 : 10 }, minHeight: compact ? TOUCH : 28, borderRadius: corner.pill, backgroundColor: state.pressed || hoveredOf(state) ? blockColors(colors).over : "transparent" })}>
    {/* The name says it all where there is little room. */}
    {(!inButton || own?.state === "lost") && <Icon name={!own ? "Layers" : own.state === "lost" ? "Unplug" : "Monitor"} size={inButton || !compact ? 14 : 18} color={own ? ink(colors) : colors.foregroundMuted} />}
    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: inButton ? size.small : size.text, fontWeight: "600", color: own ? ink(colors) : colors.foreground }}>{name}</Text>
    {!!says && !inButton && <Text numberOfLines={1} style={{ fontSize: size.small, color: colors.foregroundMuted }}>{says}</Text>}
    {waiting + working > 0 && <Text style={{ fontSize: size.small, color: colors.foregroundMuted }}>{inButton ? t("other") : t("Other PCs")}</Text>}
    {waiting > 0 ? <Count theme={colors.theme} count={waiting} /> : working > 0 && <Mark state="running" colors={colors} />}
    <Icon name="ChevronDown" size={compact && !inButton ? 16 : 14} color={colors.foregroundMuted} />
  </Pressable>;
}
/** All PCs, those that are off at the end. */
export function pcMenu(pcs: Pc[], own: string | null, waiting: ReadonlyMap<string, number>, working: ReadonlyMap<string, number>, choose: (id: string | null) => void): MenuItem[][] {
  const row = ({ id, name, state }: Pc): MenuItem => ({ ...item(id, name, state === "lost" ? "Unplug" : "Monitor", () => choose(id), own === id), note: state === "lost" ? t("Offline") : state === "trying" ? t("Connecting") : working.has(id) ? t("{0} running", working.get(id)) : undefined, count: waiting.get(id) });
  return [[item("all", t("All PCs"), "Layers", () => choose(null), !own), ...pcs.filter(({ state }) => state !== "lost").map(row)], pcs.filter(({ state }) => state === "lost").map(row)];
}

/** Over what is known of a PC that is off: that it is, and the way to be rid of it. */
export function OffPc({ look: { colors, compact }, onDrop }: { look: Look; onDrop(): void }) {
  const size = type(colors.theme, compact);
  return <View style={{ ...line, ...rowCorners(compact, true, true), gap: compact ? 10 : 8, minHeight: compact ? ROW : 40, paddingLeft: compact ? 14 : 10, paddingRight: 4, marginBottom: blockOf(compact).apart, backgroundColor: blockColors(colors).rest }}>
    <Icon name="Unplug" size={compact ? 18 : 15} color={colors.foregroundMuted} />
    <Text style={{ flex: 1, fontSize: size.small, color: colors.foregroundMuted }}>{t("This PC is offline")}</Text>
    <IconButton theme={colors.theme} compact={compact} showLabel icon="MonitorOff" label={t("Hide from list")} onPress={onDrop} />
  </View>;
}
