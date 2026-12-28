import { readHostAccess } from "./files/open-target";
import { farScreen, usePcs } from "./pcs";

/** What shows the screen of this PC on another device: `far` unless the user is at that PC, and `see` opens it where it is turned on. */
export function useFarScreen(host: string) {
  const pc = usePcs(host).find(({ id }) => id === host)?.pc, far = readHostAccess(host).kind === "local" ? undefined : farScreen();
  return { pc, far, see: pc && far && pc.features?.[far.feature] ? () => far.open(pc) : undefined };
}
