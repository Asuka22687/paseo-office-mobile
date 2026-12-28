import type { PluginSidebarItemProps } from "../../host/client";
import { SidebarRow } from "../../host/ui";
import { Text, View } from "react-native";
import { type as sizes, line } from "../../kit/design/look";
import { usePageButton } from "../../kit/pages";
import { pageAt, usePcs, useShown } from "../../kit/pcs";
import type { Features } from "../shared/features";
import type { ClientFeature } from "./feature";
import { Feature, useOn } from "./toggles";

/** A page's line in the left sidebar: of the PC that is chosen in the list beside it, or of the first that has it. Then it says which. */
export function PageButton({ feature, ...props }: PluginSidebarItemProps & { feature: ClientFeature }) {
  const { id, page } = feature, { title, icon, Badge, anywhere } = page!, { host, theme } = props;
  const button = usePageButton(props, id), on = useOn(feature), pcs = usePcs(host.id), shown = useShown();
  const at = pageAt(pcs, host.id, on, id as keyof Features, shown, anywhere), own = at?.id === host.id;
  if (!at) return null;
  // Its own page is told apart from the same one of another PC, which can be open while this button leads elsewhere.
  const active = own && button.active, named = shown === null && pcs.length > 1 && !anywhere;
  const row = <SidebarRow icon={icon} label={title} active={active} onPress={own ? button.onPress : () => at.pc!.openScreen({ screenId: id })}
    trailing={named || Badge ? <View style={{ ...line, gap: 6, flexShrink: 1, paddingRight: 8 }}>
      {named && <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: sizes(theme, props.layout.compact).small, color: theme.colors.foregroundMuted }}>{at.label}</Text>}
      {Badge && <Badge host={at.id} active={active} theme={theme} />}
    </View> : undefined} />;
  return own ? <Feature feature={feature} host={host.id}>{row}</Feature> : row;
}
