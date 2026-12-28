import type { PluginRpcContract, RpcInput, RpcOutput } from "../../host/contract";

export type Handler<R extends PluginRpcContract> = (input: RpcInput<R>) => Promise<RpcOutput<R>>;

/** Coalesce identical in-flight RPC reads only. Never wrap mutations or retain completed results. What began before the last of the counted `changes` may not know of it. */
export function shareReads<Input, Output, More extends unknown[] = []>(read: (input: Input, ...more: More) => Promise<Output>, changes = () => 0) {
  const pending = new Map<string, Promise<Output>>();
  return (input: Input, ...more: More): Promise<Output> => {
    const key = changes() + JSON.stringify(input);
    const prior = pending.get(key);
    if (prior) return prior;
    const job = read(input, ...more).finally(() => pending.delete(key));
    pending.set(key, job);
    return job;
  };
}

/** Waits for `work`, but no longer than `ms`. Whoever asks how far something is hears of its end at once that way, and not the next time it asks. */
export function within<T>(work: Promise<T> | undefined, ms: number): Promise<T | void> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([work, new Promise<void>(done => { timer = setTimeout(done, ms); })]).finally(() => clearTimeout(timer));
}
