import { defineRpc, defineSettings } from "../../host/contract";
import { z } from "zod";
import { switches } from "../../features/switches";

type Switch = keyof typeof switches;
const each = <T>(make: (on: boolean) => T) => Object.fromEntries(Object.entries(switches).map(([name, on]) => [name, make(on)])) as Record<Switch, T>;

export const features = defineSettings({ id: "features", scope: "host", version: 1, schema: z.object(each(on => z.boolean().default(on))) });
export type Features = Record<Switch, boolean>;
/** What counts while the settings cannot be read. */
export const NONE: Features = each(() => false);

/** What the settings screen says about a feature that needs something on the PC. A `bad` one cannot work as it is. */
const note = z.object({ text: z.string(), bad: z.boolean(), /** Whose account it uses. */ user: z.string().optional() });
export type Note = z.infer<typeof note>;
export const featureNotes = defineRpc({ name: "features.notes", input: z.object({}), output: z.record(z.string(), note) });
