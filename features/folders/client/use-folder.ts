import { type PluginTab, useTabState } from "../../../host/client";
import { useToast } from "../../../host/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { type FolderEntry, isServerPath, THIS_PC } from "../../../core/shared/folders";
import { friendlyError, isTransportError } from "../../../kit/rpc-retry";
import { useListing } from "../../../kit/files/listing";
import { type FolderRow, type Listing, normalizePath, type Sort, sortedEntries, SORTS, VIEWS, withinAny } from "../../../kit/files/model";

/** This run of the app, also for a plugin that is loaded again in it. */
const run = (globalThis as unknown as Record<symbol, number>)[Symbol.for("paseo-office.run")] ??= Date.now();
/**
 * Names one opening of a tab, for the tab to remember which of them it has done. Paseo keeps a tab with its `params`, but counts
 * its `revision` from each start of the app: 0 is a tab from an earlier run, and 1 has been there before.
 */
const openingOf = (revision: number) => run + ":" + revision;

/** A place in the history: a folder, or a search in one. */
const spotSchema = z.union([z.string(), z.object({ path: z.string(), query: z.string() })]);
type Spot = z.infer<typeof spotSchema>;
export const spotOf = (spot: Spot) => typeof spot === "string" ? { path: spot, query: "" } : spot;

const stateSchema = z.object({
  root: z.string().nullable(),
  showHidden: z.boolean(),
  recent: z.array(z.string()),
  sort: z.enum(SORTS).optional(),
  descending: z.boolean().optional(),
  /** What the user picked for this tab. A view there is no longer must not take the pins with it. */
  look: z.enum(VIEWS).optional().catch(undefined),
  pins: z.array(z.string()).optional(),
  // The opening of the tab (`openingOf`) whose `params.path` was applied, so remounts do not re-apply it.
  applied: z.string().optional(),
  // Back/Forward history; optional so tabs saved by the previous version still load.
  back: z.array(spotSchema).optional(),
  forward: z.array(spotSchema).optional(),
  // The search on screen, so it is there again after a viewer, another tab or a restart.
  query: z.string().optional(),
});
type PanelState = z.infer<typeof stateSchema>;
const DEFAULT_STATE: PanelState = { root: null, showHidden: true, recent: [] };
const RECENT_LIMIT = 10, HISTORY_LIMIT = 50;

/** What the user has picked, and the folder it was picked in. */
export type Picks = { entries: FolderEntry[]; from: string };
export const NO_PICKS: Picks = { entries: [], from: "" };

/**
 * What is true of a tab right now. Paseo may close the panel behind a viewer and open a new one later. A copy
 * or a slow folder that the old one began then ends in the present, not in what the old one knew.
 */
type Now = { state: PanelState; root: string; searched: string; navigation: number; picks: Picks };
const tabs = new Map<string, Now>();

/** One tab's folder: where it is and was, what it lists, and the search in it. */
export function useFolder({ host, workspaceId, tab, params, revision, workspaceDirectory }: {
  host: string; workspaceId: string; tab: PluginTab; params: { path?: string; show?: string }; revision: number; workspaceDirectory?: string;
}) {
  const toast = useToast(), client = useQueryClient(), list = useListing(host);
  const [state, setState] = useTabState(tab, stateSchema, DEFAULT_STATE);
  const requestedRoot = normalizePath(state.root ?? workspaceDirectory ?? "~");
  const [alias, setAlias] = useState<{ from: string; path: string }>();
  const root = alias?.from === requestedRoot ? alias.path : requestedRoot;
  const { showHidden, sort = "name" } = state, descending = state.descending ?? sort !== "name";
  const view = state.look ?? "details";
  const [query, setQuery] = useState(state.query ?? "");
  const [selected, setSelected] = useState<string | null>(null), [reveal, setReveal] = useState<string | null>(null);

  // Paseo may give the folder tabs of all workspaces the same id.
  const key = [host, workspaceId, tab.id].join("|"), now = tabs.get(key) ?? { state, root, searched: "", navigation: 0, picks: NO_PICKS };
  tabs.set(key, now);
  now.state = state;
  now.root = root;
  const update = (patch: Partial<PanelState>) => setState(now.state = { ...now.state, ...patch });

  const listingQuery = useCallback((path: string, hidden: boolean, bySort: Sort) => list(path, hidden, view === "details" || bySort !== "name"), [list, view]);

  /**
   * Opens `path` as the root. A normal move records the current root in Back and clears Forward,
   * as in a browser; "back" and "forward" step through that history instead. Only the latest call
   * may apply; an earlier, slower listing must not win.
   */
  const openRoot = async (
    destination: string | Promise<string>, { query: find = "", show = null }: { query?: string; show?: string | null } = {},
    move: "push" | "back" | "forward" = "push", steps = 1,
  ) => {
    const request = ++now.navigation, { root: current, searched } = now, { back = [], forward = [], sort: bySort = "name" } = now.state;
    const here: Spot = searched ? { path: current, query: searched } : current, at = back.length - steps, ahead = forward.slice(1);
    try {
      const path = await destination;
      if (request !== now.navigation) return;
      // One that was open lately is there at once, and asks the PC what is new in it when it is on the screen.
      const listing = await client.fetchQuery({ ...listingQuery(path, now.state.showHidden, bySort), staleTime: Infinity });
      if (request !== now.navigation) return;
      const resolved = listing.path;
      if (resolved !== path) client.setQueryData(listingQuery(resolved, now.state.showHidden, bySort).queryKey, listing);
      const history = move === "back" ? { back: back.slice(0, at), forward: [...back.slice(at + 1), here, ...forward].slice(0, HISTORY_LIMIT) } :
        move === "forward" || resolved !== current || searched && find !== searched ?
          { back: [...back, here].slice(-HISTORY_LIMIT), forward: move === "forward" ? ahead : [] } : {};
      const recent = [resolved, ...now.state.recent.filter(item => item !== resolved)].slice(0, RECENT_LIMIT);
      update({ ...history, root: resolved, recent, query: find });
      setQuery(find);
      setSelected(show);
      setReveal(show);
    } catch (error) {
      if (request !== now.navigation) return;
      toast.error(friendlyError(error));
      // A folder that no longer opens leaves the history, so Back/Forward never get stuck on it. One the PC did not answer for stays.
      if (isTransportError(error)) return;
      if (move === "back") update({ back: back.filter((_, index) => index !== at) });
      if (move === "forward") update({ forward: ahead });
    }
  };
  const goBack = (steps = 1) => {
    const { back = [] } = now.state, spot = back[back.length - steps];
    if (spot) void openRoot(spotOf(spot).path, spotOf(spot), "back", steps);
  };
  const goForward = () => {
    const spot = now.state.forward?.[0];
    if (spot) void openRoot(spotOf(spot).path, spotOf(spot), "forward");
  };

  // A path sent with workspaceLayout.open (/folder, folder links) becomes the root once.
  useEffect(() => {
    const applied = openingOf(revision);
    if (!params.path || now.state.applied === applied || !revision && state.root !== null) return;
    update({ applied });
    void openRoot(params.path, { show: params.show });
  }, [revision, params.path, params.show]);

  // Until sizes and dates have come, the names that are known already stand there.
  const listing = useQuery({ ...listingQuery(root, showHidden, sort), placeholderData: () => client.getQueryData<Listing>(["folders", host, root, showHidden, false]) });
  const { data, isFetching, isPending } = listing, rows = useMemo(() => {
    if (!data) return [];
    // This PC keeps the daemon's order: drives first, then network folders.
    const thisPc = data.path === THIS_PC, places = thisPc || isServerPath(data.path);
    return (thisPc ? data.entries : sortedEntries(data, sort, descending)).map((entry): FolderRow =>
      ({ entry, place: places ? entry.path.startsWith("//") ? "network" : "drive" : undefined }));
  }, [data, sort, descending]);
  // Initial roots can be "~" or contain a trailing separator. Descendants
  // always use absolute paths from the host, so compare them to that same root.
  const resolved = listing.isPlaceholderData ? undefined : listing.data;
  useEffect(() => {
    if (!resolved || root !== requestedRoot || resolved.path === root) return;
    client.setQueryData(listingQuery(resolved.path, showHidden, sort).queryKey, resolved);
    setAlias({ from: root, path: resolved.path });
  }, [requestedRoot, root, resolved, client, showHidden, sort]);

  // Host facts from the last successful listing, so the buttons keep working after an error.
  const facts = useRef<{ home?: string; desktop?: string | null; platform?: string }>({});
  if (listing.data) facts.current = listing.data;
  const { home, desktop, platform } = facts.current;

  return {
    state, now, update, root, view, sort, descending, rows, listing, refreshing: isFetching && !isPending, home, desktop, platform, windows: platform === "win32",
    query, setQuery, selected, setSelected, reveal, onReveal: useCallback(() => setReveal(null), []), openRoot, goBack, goForward, listingQuery,
    /** Leaves out what is no longer there. The one that is called `made` now goes by that, with all that is in it. */
    forget: (gone: string[], made?: string) => {
      const lost = withinAny(gone), { pins, recent, back, forward } = now.state;
      const left = (path: string) => !lost(path) ? [path] : made ? [made + path.slice(gone[0].length)] : [];
      const spots = (all: Spot[] = []) => all.flatMap((spot): Spot[] => typeof spot === "string" ? left(spot) : left(spot.path).map(path => ({ ...spot, path })));
      update({ pins: pins?.flatMap(left), recent: recent.flatMap(left), back: spots(back), forward: spots(forward) });
    },
  };
}
export type Folder = ReturnType<typeof useFolder>;
