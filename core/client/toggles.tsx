import { useRpc, useSettings, type PluginClientContext, type PluginSurfaceProps } from "../../host/client";
import { copyText, SettingsAction, SettingsCard, SettingsSection, useToast } from "../../host/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, type ReactNode } from "react";
import { ScrollView, Text } from "react-native";
import { unfound } from "../../kit/inside/tree";
import { pcOf } from "../../kit/pcs";
import { Switches } from "../../kit/switches";
import { Empty, LoadingView } from "../../kit/design/ui";
import { featureNotes, features, type Features } from "../shared/features";
import type { ClientFeature } from "./feature";
import { ViewSwitch } from "./sidebar-view";
import { t } from "../shared/words";

type Name = keyof Features;
const names = Object.keys(features.schema.shape) as Name[];

/** Names what a new Paseo has made otherwise. It is only seen as something of ours that is not there, and can be handed on by these names. */
function Unfitting() {
  const names = unfound().join(", "), toast = useToast();
  return !!names && <SettingsSection title={t("Incompatible with this Paseo")} info={t("These areas use Paseo's default look")}>
    <SettingsCard><SettingsAction label={names} actionLabel={t("Copy")} onPress={() => void copyText(t("Paseo Office areas incompatible with this Paseo: {0}", names))
      .then(() => toast.show(t("Copied")), () => toast.error(t("Couldn't copy.")))} /></SettingsCard>
  </SettingsSection>;
}

/** The switches of one PC, each with how the feature is doing there. */
export function FeatureSettings({ host, theme, layout: { compact }, client, list }: PluginSurfaceProps & { client: PluginClientContext; list: ClientFeature[] }) {
  const state = useSettings(features), read = useRpc(featureNotes);
  const { data: notes, refetch } = useQuery({ queryKey: ["feature-notes", host.id], queryFn: () => read({}), staleTime: 0 });
  if (state.status === "loading") return <LoadingView theme={theme} />;
  const on = state.status === "ready" ? state.values : undefined;
  const toggles = names.flatMap(name => {
    const toggle = list.find(({ id }) => id === name)?.toggle;
    return toggle ? [{ ...toggle, name, note: on?.[name] ? notes?.[name] : undefined }] : [];
  });
  const each = <T,>(get: (toggle: typeof toggles[number]) => T) => Object.fromEntries(toggles.map(toggle => [toggle.name, get(toggle)])) as Record<Name, T>;
  return <ScrollView contentContainerStyle={{ padding: 16, gap: 18 }}>
    <SettingsSection title={host.label || t("This PC")} info={t("All devices connected to this PC")}>
      <Switches state={state} labels={each(({ label }) => label)}
        hints={each(({ hint, note }) => !note?.bad && note?.text || hint)}
        problems={each(({ note }) => note?.bad ? note.text : undefined)}
        below={each(({ name, note, Below }) => Below && note && <Below key={name + "-below"} theme={theme} compact={compact} note={note} onSaved={refetch} />)} />
      {state.saveError && <Text style={{ color: theme.colors.statusDanger }}>{state.saveError}</Text>}
    </SettingsSection>
    {list.map(feature => feature.sidebarView && <ViewSwitch key={feature.id} client={client} feature={feature} />)}
    {toggles.map(({ name, Settings }) => on?.[name] && Settings && <Settings key={name} />)}
    <Unfitting />
  </ScrollView>;
}

/** Whether this PC has a feature on; undefined until it has said so. Its last word counts while it cannot be asked. */
export function useOn({ id, toggle }: ClientFeature): boolean | undefined {
  const state = useSettings(features), last = useRef(false);
  if (!toggle) return true;
  if (state.status === "ready") return last.current = !!state.values[id as Name];
  return state.status === "loading" ? undefined : last.current;
}

/** Shows what a feature has, unless this PC has it turned off. One that has no switch is always there. */
export function Feature({ feature: { id, toggle }, host, theme, children }: {
  feature: ClientFeature; host: string; theme?: PluginSurfaceProps["theme"]; children: ReactNode;
}) {
  const state = useSettings(features), client = useQueryClient();
  const off = !!toggle && state.status === "ready" && !state.values[id as Name], lost = state.status === "error";
  // Paseo reads these again after each lost connection. When that fails, a mail being written must not be closed for it.
  const on = useRef(!toggle);
  if (toggle && state.status !== "error") on.current = state.status === "ready" && !off;
  useEffect(() => {
    if (!lost) return;
    const timer = setInterval(() => void state.reload(), 10_000);
    return () => clearInterval(timer);
  }, [lost]);
  useEffect(() => {
    if (off) client.removeQueries({ queryKey: [id, host] });
  }, [off, id, host, client]);
  if (on.current) return children;
  if (!theme) return null;
  if (state.status === "loading") return <LoadingView theme={theme} />;
  const pc = pcOf(host);
  return <Empty theme={theme} icon="Settings" title={t("{0} is unavailable", toggle?.label)} detail={t("Check Per-PC features in Settings.")} actions={[!!pc && { label: t("Open settings"), onPress: () => pc.openSettings("features") }]} />;
}
