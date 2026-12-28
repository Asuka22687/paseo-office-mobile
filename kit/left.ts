import { useEffect } from "react";

/**
 * Where a page was left, for the next time it is opened. Only a few words for each PC and only in memory, so it costs
 * nothing to keep them while the app runs. The page itself is gone, and drawn again from what the PC still has.
 */
export function placesLeft<Place>(forMs = Infinity) {
  const places = new Map<string, { place: Place; at: number }>();
  const keep = (key: string, place: Place | undefined) => { if (place === undefined) places.delete(key); else places.set(key, { place, at: Date.now() }); };
  return {
    keep,
    of(key: string) {
      const left = places.get(key);
      return left && Date.now() - left.at < forMs ? left.place : undefined;
    },
    /** The time counts from when the page was closed. */
    useKept(key: string, place: Place | undefined) {
      useEffect(() => {
        keep(key, place);
        return () => keep(key, place);
      }, [key, place]);
    },
  };
}
/** What was open comes back within this time. Later there may be a newer version of it, and one has come for something else. */
export const OPEN_MS = 60 * 60_000;
