import { useRpc } from "../../host/client";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type GestureResponderEvent, Text } from "react-native";
import { Pressable } from "../design/press";
import { openSearch, searchLimit, type SearchMatch, searchRpc } from "../../core/shared/folders";
import { ink, ListBar, Pill, TextButton, type } from "../design/look";
import { withRetry } from "../rpc-retry";
import { IconButton } from "../design/ui";
import { useInFront } from "../inside/swipe-guard";
import type { Sort } from "./model";
import type { NativeColors } from "../design/native";
import { PillRow, Spinner } from "./parts";
import { t } from "../../core/shared/words";

const DEBOUNCE_MS = 150, POLL_MS = 700, PAGE = 200;

/** The search box's answer, asked again while the PC is still looking. */
export function useFolderSearch({ host, root, query, enabled, showHidden, sort, descending, keep, hidden }: {
  host: string; root: string; query: string; enabled: boolean; showHidden: boolean; sort: Sort; descending: boolean;
  /** Goes on looking when the screen goes away, for a user who will be back. */
  keep?: boolean;
  /** Nobody sees how far it is. The PC goes on all the same. */
  hidden?: boolean;
}) {
  const search = useRpc(searchRpc), watched = useInFront() && !hidden;
  const wanted = enabled ? query : "";
  const [asked, setAsked] = useState("");
  const [view, setView] = useState({ only: -1, limit: PAGE, stopped: false });
  const again = useRef(false);
  /** What the last answer held. The PC is asked every moment while it looks, and mostly has nothing new. */
  const held = useRef<{ asked: string; tag: string; matches: SearchMatch[] }>(undefined);
  const place = [host, root, asked].join("\n"), last = useRef(place);
  // Another question starts from its first page.
  const { only, limit, stopped } = last.current === place ? view : { only: -1, limit: PAGE, stopped: false };
  useEffect(() => {
    if (last.current !== place) setView({ only: -1, limit: PAGE, stopped: false });
    last.current = place;
  }, [place]);
  useEffect(() => {
    if (wanted === asked) return;
    const timer = setTimeout(() => setAsked(wanted), wanted ? DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [wanted, asked]);

  const result = useQuery({
    queryKey: ["folders-search", host, root, asked, showHidden, sort, descending, only, limit, stopped],
    queryFn: () => {
      const mode = stopped ? "stop" as const : again.current ? "again" as const : undefined;
      again.current = false;
      const input = { root, query: asked, showHidden, sort: sort === "type" ? "name" as const : sort, descending, only, limit }, question = JSON.stringify([host, input]);
      const before = held.current?.asked === question ? held.current : undefined;
      return withRetry(() => search({ ...input, mode, have: before?.tag }), { timeoutMs: 20_000 }).then(answer => {
        const { tag, ...reply } = openSearch(answer, before?.matches);
        held.current = { asked: question, tag, matches: reply.matches };
        return reply;
      });
    },
    enabled: !!asked && asked === wanted,
    refetchInterval: ({ state }) => watched && !stopped && state.data?.done === false && state.status !== "error" ? POLL_MS : false,
    placeholderData: (data, before) => before?.queryKey[1] === host && before.queryKey[2] === root && before.queryKey[3] === asked ? data : undefined,
    // What is found is the same list until there is something new in it, and is not to be compared once more.
    staleTime: 0, gcTime: 30_000, retry: false, structuralSharing: false,
  });
  // Clearing the search ends the work behind it. Locking the phone or opening a folder does not.
  const looking = useRef<{ root: string; query: string }>(undefined);
  if (asked && result.data) looking.current = result.data.done ? undefined : { root, query: asked };
  const end = () => {
    if (looking.current) void search({ ...looking.current, showHidden, mode: "stop" }).catch(() => {});
    looking.current = undefined;
  };
  useEffect(() => { if (!wanted && looking.current?.root === root) end(); }, [wanted, root]);
  useEffect(() => keep ? undefined : end, []);

  return {
    data: wanted === asked ? result.data : undefined, error: wanted === asked ? result.error : null, only, stopped,
    pick: (term: number) => setView({ only: term === only ? -1 : term, limit: PAGE, stopped }),
    more: limit < searchLimit ? () => setView({ only, limit: Math.min(searchLimit, limit * 3), stopped }) : undefined,
    stop: (value: boolean) => setView({ only, limit, stopped: value }),
    again: () => {
      again.current = true;
      // A search that was stopped starts over, too. Its other question asks by itself.
      if (stopped) setView({ only, limit, stopped: false }); else void result.refetch();
    },
    retry: () => void result.refetch(),
  };
}
export type FolderSearch = ReturnType<typeof useFolderSearch>;

const count = (n: number) => n.toLocaleString();

/** How far a search is, in a few words. */
function searchProgress({ total, looked, left, refreshing, done, offline }: NonNullable<FolderSearch["data"]>, stopped: boolean, lost: boolean) {
  const more = lost ? t("Offline") : offline ? t("From saved index") : refreshing ? t("Checking {0}%", Math.floor(looked / (looked + left) * 100)) : left ? t("{0}: {1}", done || stopped ? t("Unsearched folders") : t("Remaining folders"), count(left)) : "";
  return [t("{0} {0|item|items}", count(total)), more].filter(Boolean).join(" · ");
}

/** The line over the matches: where it looks, which can be changed, and how far it is. What stands at its end is how they are shown. */
export function SearchStatus({ search, colors: c, compact = true, place, onPlace, children }: { search: FolderSearch; colors: NativeColors; compact?: boolean; place?: string; onPlace?(event: GestureResponderEvent): void; children?: ReactNode }) {
  const { data, stopped } = search, { theme } = c, lost = !!search.error && !data?.done;
  // The PC goes on looking; only its answers do not get here.
  const running = !!data && !data.done && !stopped && !lost, resumable = !!data && stopped && data.left > 0;
  const button = (icon: string, label: string, onPress: () => void) => <IconButton theme={theme} compact={compact} icon={icon} label={label} onPress={onPress} />;
  return <ListBar theme={theme} compact={compact} start={<>
    {!!place && <TextButton theme={theme} compact={compact} strong more label={place} name={t("Search in {0}, change", place)} disabled={!onPlace} onPress={event => onPlace?.(event)} />}
    <Text numberOfLines={1} style={{ flexShrink: 1, paddingHorizontal: place ? 2 : 10, fontSize: type(theme, compact).small, color: c.foregroundMuted }}>{data ? searchProgress(data, stopped, lost) : lost ? t("Offline") : ""}</Text>
    {running && <Spinner color={ink(c)} />}
  </>}>
    {lost && button("RotateCw", t("Reconnect"), search.retry)}
    {(running || resumable) && button(running ? "Pause" : "Play", running ? t("Pause search") : t("Resume search"), () => search.stop(running))}
    {children}
  </ListBar>;
}
/** What each of several words found, of which one can be seen alone. */
export const SearchTerms = ({ search: { data, only, pick }, colors: { theme } }: { search: FolderSearch; colors: NativeColors }) => data && data.terms.length > 1 && <PillRow>
  {data.terms.map(({ text, count: found }, i) => <Pill key={i} theme={theme} label={`${text} · ${count(found)}`} name={t("{0}: {1}", text, found)} on={only === i} onPress={() => pick(i)} />)}
</PillRow>;

export function MoreMatches({ search, colors }: { search: FolderSearch; colors: NativeColors }) {
  const { data, more, only } = search;
  if (!data || data.matches.length >= (only < 0 ? data.total : data.terms[only]?.count ?? 0)) return null;
  const text = { textAlign: "center", fontSize: type(colors.theme).text, padding: 14 } as const;
  return more ? <Pressable accessibilityRole="button" onPress={more}><Text style={[text, { color: ink(colors) }]}>{t("Show more results")}</Text></Pressable> :
    <Text style={[text, { color: colors.foregroundMuted }]}>{t("Showing first {0}. Add more terms to narrow results.", count(data.matches.length))}</Text>;
}
