import { useCallback, useEffect, useMemo, useState } from "react";
import { batchLimit, type FolderEntry } from "../../../core/shared/folders";
import { useToast } from "../../../host/ui";
import { parentOf, withinAny } from "../../../kit/files/model";
import { type Folder, NO_PICKS, type Picks } from "./use-folder";
import { t } from "../../../core/shared/words";

/** What the user has picked, to do one thing with all of it. */
export function usePicks({ now, root, state, listing, selected }: Folder) {
  const toast = useToast();
  /** What was let go last, for as long as that can be taken back. */
  const [dropped, setDropped] = useState<Picks | null>(null);
  // What the user has picked outlives the panel, which Paseo may close behind a viewer.
  const [picks, setPicks] = useState(now.picks);
  useEffect(() => { now.picks = picks; }, [now, picks]);
  const picked = picks.entries, pickedPaths = useMemo(() => new Set(picked.map(entry => entry.path)), [picked]);
  /** Select multiple was chosen, and nothing is picked yet. */
  const [started, setStarted] = useState(false);
  useEffect(() => { setStarted(false); }, [root]);
  // Picked here, a tap picks more. Carried to another folder, a tap opens and the bar offers to put them down.
  const picking = picked.length > 0 ? picks.from === root : started, carrying = picked.length > 0 && !picking;
  const isSelected = useCallback((path: string) => pickedPaths.has(path) || !picking && selected === path, [pickedPaths, picking, selected]);
  const setPicked = (change: (now: FolderEntry[]) => FolderEntry[]) => {
    setDropped(null);
    setPicks(before => {
      const entries = change(before.entries);
      return entries.length ? { entries, from: now.root } : NO_PICKS;
    });
  };
  /** Adds to what is picked, which may come from several searches. */
  const pick = (entries: FolderEntry[]) => {
    const all = (current: FolderEntry[]) => [...new Map([...current, ...entries].map(entry => [entry.path, entry])).values()];
    if (all(picked).length > batchLimit) toast.error(t("You can select up to {0} {0|item|items} at a time", batchLimit));
    setPicked(current => all(current).slice(0, batchLimit));
  };
  /** Takes out what is in `paths`. Other things may be picked besides. */
  const release = (paths: string[]) => setPicks(before => {
    const gone = withinAny(paths), entries = before.entries.filter(entry => !gone(entry.path));
    return entries.length ? { ...before, entries } : NO_PICKS;
  });
  // What is no longer there, as after a deletion that stopped halfway: the PC would refuse all that is done with the rest. Without the hidden files a listing does not tell.
  const settled = state.showHidden && listing.fetchStatus === "idle" && !listing.isError ? listing.data : undefined;
  useEffect(() => {
    if (!settled || !picked.length) return;
    const there = new Set(settled.entries.map(entry => entry.path)), gone = picked.filter(({ path }) => !there.has(path) && parentOf(path) === settled.path);
    if (gone.length) release(gone.map(entry => entry.path));
  }, [settled]);
  /** Leaves nothing picked, but lets a slip of the thumb be taken back. */
  const unpick = () => {
    if (picked.length) setDropped(picks);
    setPicks(NO_PICKS);
    setStarted(false);
  };
  /** Picked items without those already inside another picked folder. */
  const batch = () => {
    const inside = withinAny(picked.filter(entry => entry.kind === "directory").map(entry => entry.path));
    return picked.filter(entry => !inside(parentOf(entry.path)));
  };
  return { picks, setPicks, picked, pickedPaths, picking, carrying, setStarted, isSelected, setPicked, pick, release, unpick, batch, dropped, setDropped };
}
