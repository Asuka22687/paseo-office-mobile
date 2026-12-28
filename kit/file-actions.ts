import { useSettings } from "../host/client";
import { features, type Features } from "../core/shared/features";

/** Something to do with files of the PC, offered wherever files are shown. */
export interface FileAction {
  /** The feature it belongs to. Nobody sees it where that is turned off. */
  feature: keyof Features;
  icon: string;
  /** In a menu, and under a button where there is little room. */
  label: string; short: string;
  /** `open` goes to a page of the plugin from where the files are shown. */
  run(files: string[], host: string, open: (page: string) => void): void;
}

const all: FileAction[] = [];
export const addFileActions = (actions: FileAction[]) => { all.push(...actions); };

/** Those of this PC. */
export function useFileActions(): FileAction[] {
  const state = useSettings(features);
  return state.status === "ready" ? all.filter(({ feature }) => state.values[feature]) : [];
}
