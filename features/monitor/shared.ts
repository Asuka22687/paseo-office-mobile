import { defineSettings, defineSubscription } from "../../host/contract";
import { z } from "zod";

export const display = defineSettings({
  id: "monitor-display", scope:"host", version:1,
  schema: z.object({
    cpu:z.boolean().default(true), ram:z.boolean().default(true), disk:z.boolean().default(true),
    gpu:z.boolean().default(true), memory:z.boolean().default(true), encoder:z.boolean().default(true),
    decoder:z.boolean().default(false), network:z.boolean().default(false),
  }),
});
export type Field = keyof z.output<typeof display.schema>;

const value = z.number().nullable();
const metric = z.object({
  key: z.string(), label: z.string(), value,
  detail: z.string().optional(), rate: z.boolean().optional(),
  /** What is left of a disk. */
  free: z.string().optional(),
});
export type Metric = z.infer<typeof metric>;
export const limit = 300;
export const monitor = defineSubscription({
  name: "host.stats", input: z.object({ detail: z.boolean() }),
  event: z.object({
    rows: z.array(metric), uptime: z.number(), host: z.string(), seq: z.number(),
    history: z.record(z.string(), z.array(value)).optional(),
  }),
});
export type Stats = z.output<typeof monitor.event>;

/**
 * Which PCs the monitor hides or folds. Kept on the phone itself, so every device has its own choice.
 * A PC missing in `folded` was never folded or opened by hand.
 */
export const pcView = defineSettings({
  id: "pc-view", scope: "device", version: 1,
  schema: z.object({ hidden: z.array(z.string()).default([]), folded: z.record(z.string(), z.boolean()).default({}) }),
});
