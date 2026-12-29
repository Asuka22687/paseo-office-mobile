import type { PluginRpcContract } from "../../host/contract";
import type { FeatureServer } from "./features";
import { type Handler, shareReads } from "./reads";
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
  type AsyncHandler<I, O> = (input: I) => Promise<O>;
  function invoke<I, O>(select: (module: T) => AsyncHandler<I, O>): AsyncHandler<I, O> {
    return async input => {
      const feature = loaded ?? await get();
      if (closed) throw new Error(t("Paseo Office is restarting. Try again shortly."));
      return select(feature)(input);
    };
  }

  return { get, close, invoke };
}

/** Each row pairs a contract with a handler in the module loaded on first use. */
export function lazyHandlers<T extends object>(server: Pick<FeatureServer, "handle">, load: () => Promise<T>, dispose?: (module: T) => void) {
  const { get, close, invoke } = lazyModule(load, dispose);
  function read<R extends PluginRpcContract>(rpc: R, select: (module: T) => Handler<R>) {
    server.handle(rpc, shareReads(invoke(select)));
  }
  function write<R extends PluginRpcContract>(rpc: R, select: (module: T) => Handler<R>) {
    server.handle(rpc, invoke(select));
  }
  return { get, close, read, write, invoke };
}
