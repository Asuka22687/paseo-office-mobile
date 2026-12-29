import { defineSettings } from "../../host/contract";
import { z } from "zod";

const mark = z.object({ at: z.number(), /** Also while something runs in it: the user was asked. */ stop: z.boolean().optional(), /** Its PC. */ host: z.string().optional() });
export type Mark = z.output<typeof mark>;
export type Marks = Readonly<Record<string, Mark>>;

/** What this device remembers of the list of workspaces. */
export const listMemory = defineSettings({
  id: "workspace-list", scope: "device", version: 1,
  // Loose, or a PC with an older version would drop what a newer one added.
  schema: z.looseObject({
    /** The PC whose workspaces are shown alone, or null for all. */
    pc: z.string().nullable().default(null),
    /** The projects that are closed. */
    folded: z.array(z.string()).default([]),
    /** Whether all that is at work stands open at the top. Closed it is one line. */
    busy: z.boolean().default(false),
    /** Whether all stand by when they were last used, and not by project. */
    recent: z.boolean().default(false),
    /** The projects in the order they were pulled into. Others follow by their last use. */
    order: z.array(z.string()).default([]),
    /** Of a project, the workspaces that were given a place, and when. */
    placed: z.record(z.string(), z.object({ keys: z.array(z.string()), at: z.number() })).default({}),
    /** Archived here, and when, until their PC has done it. It may be off for weeks. */
    marks: z.record(z.string(), mark).default({}),
  }),
});
export type Memory = z.output<typeof listMemory.schema>;
export type Placed = Memory["placed"][string];
