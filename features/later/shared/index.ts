import { z } from "zod";
import { limit } from "../../../core/shared/limit";
import { defineRpc } from "../../../host/contract";

/** This plugin's row in the + menu of the message box. */
export const LATER = "later";

export const repeats = ["once", "daily", "weekdays", "weekly"] as const;
export type Repeat = typeof repeats[number];
export interface When { at: number; repeat: Repeat }

const text = z.string();
export const whenRpc = defineRpc({
  name: "later.when", input: z.object({ query: text }),
  output: z.object({ items: z.array(z.object({ id: text, identifier: text, title: text, subtitle: text.optional(), url: text, text, resourceType: text })) }),
});
/** `cron` and `zone`: that time on the clock of the device it was chosen on. */
export const sendLaterRpc = defineRpc({ name: "later.send", input: z.object({ agent: text, text, at: z.number(), repeat: z.enum(repeats), cron: text, zone: text }), output: z.null() });
/** Has a stopped conversation go on once its limit renews. */
export const goOnRpc = defineRpc({ name: "later.go-on", input: z.object({ agent: text, limit }), output: z.null() });

/** What the row in the conversation says. */
export const WAITING = "limit", waiting = z.object({ at: z.number(), said: z.number() });

/** Of an item of the + menu. Paseo looks in it for what was typed, and the further on it finds that the lower it puts the item. `null` is to be chosen in a window. */
export const idOf = (query: string, place: number, when: When | null) => `${"-".repeat(place)}${query} |${when ? `${when.at}/${when.repeat}` : ""}`;
export function whenOf(id: string): When | null {
  const [, at, repeat] = /\|(\d+)\/(\w+)$/.exec(id) ?? [];
  return at ? { at: Number(at), repeat: repeat as Repeat } : null;
}
