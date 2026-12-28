import { useSettings } from "../host/client";
import { useRef, useState } from "react";

const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** Settings that are changed often, by one screen. A change shows at once and is stored behind it, one after another. Null until they were read. */
export function useStored<Schema extends { parse(values: unknown): unknown }>(definition: Parameters<typeof useSettings>[0] & { schema: Schema }) {
  type Values = ReturnType<Schema["parse"]>;
  const state = useSettings(definition), stored = useRef(state), line = useRef(Promise.resolve()), read = useRef(false);
  const [own, setOwn] = useState<{ values: Values; /** Made from what is stored. */ read: boolean } | null>(null), now = useRef<Values | null>(null);
  stored.current = state;
  // Where they cannot be read the screen works all the same, and forgets with the app. What was changed then is not put over what turns out to be stored after all.
  read.current ||= state.status === "ready";
  now.current = own?.read === read.current ? own.values : state.status === "ready" ? state.values as Values : state.status === "loading" ? null : definition.schema.parse({}) as Values;

  async function keep(values: Values) {
    for (let tries = 0; tries < 4; tries++) {
      const known = stored.current;
      // The change behind this one has it all.
      if (now.current !== values || known.status !== "ready" || await known.save(values as Parameters<typeof known.save>[0], known.revision)) return;
      // Paseo takes no change of an older reading: this one was made before the last was drawn.
      await known.reload();
      await pause(100);
    }
  }
  return {
    values: now.current,
    change(edit: (values: Values) => Values) {
      if (!now.current) return;
      const next = now.current = edit(now.current);
      setOwn({ values: next, read: read.current });
      if (read.current) line.current = line.current.then(() => keep(next)).catch(() => {});
    },
  };
}
