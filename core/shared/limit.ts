import { z } from "zod";

/** Under this name Paseo keeps with a conversation that the usage limit has stopped it. All devices hear of it at once. */
export const LIMIT = "paseo-office.limit";
export const limit = z.object({
  /** When the limit renews, and when the conversation goes on by itself. Without `at` it waits for the user. */
  until: z.number(), at: z.number().optional(),
  /** The schedule that wakes it then, unless that is one of the user's own. */
  plan: z.string().optional(),
  /** How many messages the user has sent since. */
  said: z.number(),
  /** How often in a row it was woken only to be stopped again. */
  tries: z.number(),
});
export type Limit = z.infer<typeof limit>;
/** What Paseo keeps with a conversation for plugins. */
export type Kept = Readonly<Record<string, unknown>> | null | undefined;
export const limitIn = (kept: Kept): Limit | undefined => limit.safeParse(kept?.[LIMIT]).data;
