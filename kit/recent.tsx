import type { PluginTheme, RpcInput } from "../host/contract";
import { useRpc } from "../host/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { recentRpc } from "../core/shared/folders";
import { PillRow } from "./files/parts";
import { Pill } from "./design/look";
import { withRetry } from "./rpc-retry";
import { t } from "../core/shared/words";

/** What was used last, the same on the phone and the PC. */
export function useRecent(host: string) {
  const read = useRpc(recentRpc), client = useQueryClient(), queryKey = ["folders-recent", host];
  const { data, isPending } = useQuery({ queryKey, queryFn: () => withRetry(() => read({})), staleTime: 60_000, retry: false });
  return {
    /** Whether the PC has answered, be it with an error. */
    ready: !isPending,
    /** What `remember` was given under this name, the last one first. `places` are the folders that files were put into. */
    of: (kind: string) => data?.[kind] ?? [],
    remember: (items: RpcInput<typeof recentRpc>) => void read(items).then(next => client.setQueryData(queryKey, next), () => {}),
  };
}

/** Things to tap instead of typing or looking for them again. */
export function Chips({ theme, icon = "History", items, name, onPress }: {
  theme: PluginTheme; icon?: string; items: { key: string; label: string }[]; name(label: string): string; onPress(key: string): void;
}) {
  return <PillRow>
    {items.map(({ key, label }) => <Pill key={key} theme={theme} icon={icon} label={label} name={name(label)} onPress={() => onPress(key)} />)}
  </PillRow>;
}

export const RecentSearches = ({ theme, searches, onPress }: { theme: PluginTheme; searches: string[]; onPress(text: string): void }) =>
  <Chips theme={theme} items={searches.map(text => ({ key: text, label: text }))} name={text => t("Search {0} again", text)} onPress={onPress} />;
