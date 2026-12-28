import { useCallback, useRef } from "react";

/** One function for as long as the component lives, always running the newest `run`. For lists whose rows are memoized. */
export function useStable<A extends unknown[], R>(run: (...args: A) => R): (...args: A) => R {
  const latest = useRef(run);
  latest.current = run;
  return useCallback((...args: A) => latest.current(...args), []);
}
