import type { PluginRpcContract, PluginSubscriptionContract, RpcInput, RpcOutput, SubscriptionInput } from "../../host/contract";
import type { PluginHandlerContext, PluginServerContext } from "../../host/server";
import { features, NONE, type Features, type Note } from "../shared/features";
import type { Lent } from "./pc";
import { t } from "../shared/words";

/** What one feature does on the PC. Its folder and its line in features/server.ts are all that there is of it. */
export interface ServerFeature {
  /** One that can be turned off has this name in features/switches.ts. */
  id: string;
  /** Gives the app its answers. What comes back ends it. */
  register(server: FeatureServer): (() => void) | void;
  /** Whether it can work on this PC, and what to do when it cannot. */
  note?(): Promise<Note>;
}

/** Paseo as a feature sees it. While the feature is turned off nothing gets through to it. */
export interface FeatureServer {
  handle<R extends PluginRpcContract>(rpc: R, fn: (input: RpcInput<R>, context: PluginHandlerContext) => RpcOutput<R> | Promise<RpcOutput<R>>): void;
  /** A running subscription ends with the promise. */
  stream<S extends PluginSubscriptionContract>(contract: S, fn: (input: SubscriptionInput<S>, push: (event: Uint8Array) => Promise<void>, signal: AbortSignal) => Promise<void>): void;
  /** Runs whenever the settings say it is on. */
  onEnable(run: () => void): void;
  /** Runs when it is turned off, if `idle` not before what it is doing is done. */
  onDisable(run: () => void, idle?: boolean): void;
  /** Lets the app show this of the PC while it is on another one. */
  lend(name: string, what: Lent): void;
  /** Paseo itself, for a subscription that goes on while the feature is off, and for settings of its own. */
  paseo: PluginServerContext;
}

export function registerFeatures(server: PluginServerContext) {
  const settings = server.registerSettings(features), lent = new Map<string, Lent>();
  const starts = new Map<keyof Features, () => void>(), ends = new Map<keyof Features, () => void>();
  let values: Features | undefined, closed = false;
  function apply(state: Awaited<ReturnType<typeof settings.read>>) {
    if (closed) return;
    values = state.status === "ready" ? state.values : NONE;
    for (const [key, start] of starts) if (values[key]) start();
    for (const [key, end] of ends) if (!values[key]) end();
  }
  const unsubscribe = settings.subscribe(apply);
  let ready: Promise<void> | undefined, again: ReturnType<typeof setTimeout> | undefined;
  // Settings that could not be read once must not leave every feature off until the next restart.
  const read = () => ready ??= settings.read().then(state => { if (!values) apply(state); }, () => {
    ready = undefined;
    if (!closed) { clearTimeout(again); again = setTimeout(() => { if (!values) void read(); }, 10_000); }
  });
  void read();
  function gate(id: string): FeatureServer {
    const name = id in NONE ? id as keyof Features : undefined;
    let active = 0, left: (() => void) | undefined;
    async function allow() {
      if (!name) return;
      if (!values) await read();
      if (closed || !values?.[name]) throw Error(t("This feature is turned off on this PC."));
    }
    return {
      paseo: server,
      lend: (what, from) => { lent.set(what, from); },
      onEnable(run) {
        if (!name) return run();
        starts.set(name, run);
        if (values?.[name]) run();
      },
      onDisable(run, idle) {
        if (!name) return;
        if (idle) left = run;
        ends.set(name, () => { if (!active || !idle) run(); });
      },
      stream(contract, run) {
        server.handle(contract, async (input, { push, signal }) => {
          await allow();
          await run(input as Parameters<typeof run>[0], push as (event: Uint8Array) => Promise<void>, signal);
        });
      },
      handle(rpc, run) {
        server.handle(rpc, async (input, context) => {
          await allow();
          active++;
          try { return await run(input as Parameters<typeof run>[0], context); }
          finally { if (!--active && name && !closed && !values?.[name]) left?.(); }
        });
      },
    };
  }
  return { gate, settings, lent, close() { closed = true; clearTimeout(again); unsubscribe(); } };
}
