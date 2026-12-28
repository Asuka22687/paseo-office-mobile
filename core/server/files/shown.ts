type Hears = (files: string[], named: boolean) => void;
const listeners = new Set<Hears>();

/** For what opens files, to get ready. `named` ones an AI wrote of, which mostly are opened next; the others are in a folder somebody looks at. */
export function onShown(hears: Hears) {
  listeners.add(hears);
  return () => { listeners.delete(hears); };
}
/** The app shows these files of the PC, or is about to: the answer that names them goes first, as starting a program holds up everything here. */
export function shown(files: string[], named = false) {
  if (files.length) setTimeout(() => { for (const hears of listeners) hears(files, named); }, 100);
}
