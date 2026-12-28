import type { PluginServerContext, PluginSettings } from "../../host/server";
import { features, NONE } from "../shared/features";
import { pcState } from "../shared/pc";
import { speak } from "../shared/words";

const RETRY_MS = 10_000;

/** Something of a PC that changes, and how to hear of it. */
export interface Lent { read(): Promise<unknown>; subscribe(changed: () => void): () => void }

/** Tells the app what is turned on here and what the features lend, at once and after every change. */
export function registerPc(server: PluginServerContext, on: PluginSettings<typeof features.schema>, lent: Map<string, Lent>) {
  server.handle(pcState, ({ language }, { push, signal }) => {
    if (language) speak(() => language);
    let last = Promise.resolve(), again: ReturnType<typeof setTimeout> | undefined;
    async function send() {
      const [state, ...rest] = await Promise.all([on.read(), ...[...lent].map(async ([name, one]) => [name, await one.read()] as const)]);
      if (!signal.aborted) await push({ ...Object.fromEntries(rest), host: server.host.id, features: state.status === "ready" ? state.values : NONE });
    }
    // One after the other, or an older answer could arrive last.
    const tell = () => {
      last = last.then(send).catch(() => {
        clearTimeout(again);
        if (!signal.aborted) again = setTimeout(tell, RETRY_MS);
      });
    };
    const stop = [on, ...lent.values()].map(one => one.subscribe(tell));
    signal.addEventListener("abort", () => { clearTimeout(again); stop.forEach(end => end()); }, { once: true });
    tell();
  });
}
