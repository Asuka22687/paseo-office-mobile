import { t } from "../shared/words";
/**
 * Runs again what failed for a while (`passes`). Only for what has changed nothing then, or loses nothing by starting over.
 */
export async function patient<T>(run: () => T | Promise<T>, ms: number, passes: (error: Error) => boolean): Promise<T> {
  const until = Date.now() + ms;
  // Node tells of a program that is not there after the promises at hand are done. From here on whoever waits for a child can listen in time.
  await null;
  for (;;) {
    try { return await run(); }
    catch (error) {
      if (!passes(error as Error) || Date.now() > until) throw error;
      await new Promise(done => setTimeout(done, 700));
    }
  }
}

export const BLOCKED = () => t("PC temporarily blocked the program (e.g. security scan). Try again shortly.");
/** Node throws this at once, when nothing has begun. */
const refused = ({ code, message }: NodeJS.ErrnoException) => /^spawn\b/.test(message) && /^(?:EPERM|EBUSY)$/.test(code ?? /\w+$/.exec(message)![0]);

/**
 * Every start of a program goes through here. The security software of these PCs now and then refuses all of them, mostly for ten
 * seconds, and what never began can be begun again whatever it does. In `begin` nothing may come before the start that must not
 * happen twice.
 */
export const starting = <T>(begin: () => T | Promise<T>, ms = 15_000): Promise<T> => patient(begin, ms, refused)
  .catch(error => { throw refused(error) ? Object.assign(Error(BLOCKED()), { code: "EPERM" }) : error; });
