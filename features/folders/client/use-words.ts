import { useEffect, useMemo, useState } from "react";
import { THIS_PC } from "../../../core/shared/folders";
import { useFocused } from "../../../kit/design/search";
import { compareEntries, type FolderRow, typedText } from "../../../kit/files/model";
import { useFolderSearch } from "../../../kit/files/search";
import type { useRecent } from "../../../kit/recent";
import { type Folder, spotOf } from "./use-folder";

/** What stands in the search box: a path to go to, or words to look for in the folder and below. */
export function useWords({ now, state, update, root, sort, descending, query, setQuery }: Folder,
  { host, compact, recent, hidden }: { host: string; compact: boolean; recent: ReturnType<typeof useRecent>; /** Another tab is in front. */ hidden: boolean }) {
  const typed = typedText(query), pathMode = /^(?:[/~]|\\\\|[A-Za-z]:(?:[\\/]|$))/.test(typed);
  const searching = typed.length > 0 && !pathMode && root !== THIS_PC;
  // In 내 PC the words wait for the place to look in.
  const waitingQuery = root === THIS_PC && !pathMode ? typed : "";
  now.searched = searching ? typed : "";
  useEffect(() => {
    const query = now.searched || waitingQuery;
    if ((now.state.query ?? "") === query) return;
    const timer = setTimeout(() => update({ query }), 600);
    return () => clearTimeout(timer);
  }, [typed, searching]);
  const searches = recent.of("searches"), [searchFocused, setSearchFocused] = useFocused();
  // On a phone the search box is only there while it is used. A new folder begins without it.
  const [finding, setFinding] = useState(false), searchShown = !compact || finding || !!query;
  useEffect(() => { setFinding(false); }, [root]);
  const find = (text: string) => { setFinding(true); setQuery(text); };
  const typing = searchShown && searchFocused, suggesting = typing && !query && searches.length > 0;
  const rememberSearch = () => { if (searching && typed !== searches[0]) recent.remember({ searches: typed }); };
  // How far back the last search is, for the way there in one tap.
  const stepsToSearch = searching ? 0 : [...state.back ?? []].reverse().findIndex(spot => spotOf(spot).query) + 1;
  const search = useFolderSearch({ host, root, query: typed, enabled: searching, keep: true, hidden, showHidden: state.showHidden, sort, descending });
  const matches = search.data?.matches;
  // The PC sends the best of the wanted order. What is on screen sorts them as every other folder.
  const matchRows = useMemo(() => [...matches ?? []].sort(compareEntries(sort, descending))
    .map((entry): FolderRow => ({ entry, where: entry.directory })), [matches, sort, descending]);
  return { typed, pathMode, searching, waitingQuery, searches, setSearchFocused, finding, setFinding, searchShown, find, typing, suggesting, rememberSearch, stepsToSearch, search, matches, matchRows };
}
