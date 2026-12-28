import { useRef, useState } from "react";

/** The tools for what is picked stand in several places of one bar. `place` is the one that shows, null while they are put away, and they open where they were left. */
export function usePlaces<Place extends string>(first: Place) {
  const [place, show] = useState<Place | null>(null), left = useRef(first);
  if (place) left.current = place;
  return { place, show, open: () => show(left.current), close: () => show(null) };
}
export type Places<Place extends string> = ReturnType<typeof usePlaces<Place>>;
