import { defineRpc, defineSettings } from "../../host/contract";
import { z } from "zod";

/** Becomes part of a command line. */
const id = z.string().regex(/^\w[\w-]*$/);
/** Archives a workspace and deletes its conversations for good, which are `agents` where the app has looked for them. `left` could not be deleted and are in the archive. */
export const eraseRpc = defineRpc({ name: "workspaces.erase", input: z.object({ id, agents: z.array(id).optional() }), output: z.object({ left: z.number() }) });

const warning = z.object({ code: z.string().optional(), message: z.string(), params: z.record(z.string(), z.unknown()).optional() });
/** Takes a project out of Paseo with all that is in it, or tells what would be lost by that. Its id becomes part of a command line. */
export const removeProjectRpc = defineRpc({
  name: "workspaces.remove-project", input: z.object({ id: z.string().regex(/^[^"%\r\n-][^"%\r\n]*$/), force: z.boolean() }), output: z.object({ warnings: z.array(warning) }),
});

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
