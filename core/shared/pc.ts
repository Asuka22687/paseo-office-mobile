import { defineSubscription } from "../../host/contract";
import { z } from "zod";
import { features } from "./features";

/** What the app has to know of every PC, also while it shows another one. `host` is its id. Beside this is what its features lend, by name. */
export const pcState = defineSubscription({ name: "pc.state", input: z.object({ /** What the app speaks. The PC then does as well. */ language: z.string().max(40).optional() }), event: z.object({ host: z.string(), features: features.schema }).catchall(z.unknown()) });
export type PcState = z.output<typeof pcState.event>;
