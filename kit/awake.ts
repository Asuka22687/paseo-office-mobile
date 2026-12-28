import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { isWeb } from "./web";

const watch = (changed: () => void) => { const watching = AppState.addEventListener("change", changed); return () => watching.remove(); };
/**
 * Whether the app itself is before the user. A phone leaves its screens as they were when another app comes, and Paseo does not
 * stop what they ask again and again. An open window must not close for that, so it is not in `useInFront`.
 */
export const useAwake = () => useSyncExternalStore(watch, () => isWeb || AppState.currentState !== "background");
