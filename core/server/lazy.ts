import { shareReads } from "./reads";
import { t } from "../shared/words";

/** Share the first import, allow retries, and never initialize an unused feature on shutdown. */
export function lazyModule<T extends object>(load: () => Promise<T>, dispose?: (module: T) => void) {
  let pending: Promise<T> | undefined;
  let loaded: T | undefined;
  let closed = false;

  function get(): Promise<T> {
    if (closed) return Promise.reject(new Error(t("Paseo Office is restarting. Try again shortly.")));
    return pending ??= load().then(module => {
      if (closed) {
        dispose?.(module);
        throw new Error(t("Paseo Office is restarting. Try again shortly."));
      }
      loaded = module;
      return module;
    }, error => {
      pending = undefined;
      throw error;
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    if (loaded) dispose?.(loaded);
    pending = undefined;
    loaded = undefined;
  }

  // A module may have closed between a resolved import and this continuation.
  type Handler<I, O> = (input: I) => Promise<O>;
  function invoke<I, O>(select: (module: T) => Handler<I, O>): Handler<I, O> {
    return async input => {
      const feature = loaded ?? await get();
      if (closed) throw new Error(t("Paseo Office is restarting. Try again shortly."));
      return select(feature)(input);
    };
  }

  function read<I, O>(select: (module: T) => Handler<I, O>) {
    return shareReads(invoke(select));
  }

  return { get, close, read, invoke };
}
