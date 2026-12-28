import { defineRpc, defineSettings, defineSubscription } from "../../../host/contract";
import { z } from "zod";
import { FILES, QUALITIES } from "./tailremote";

const text = z.string(), session = text.max(80), nothing = z.object({});
export { QUALITIES };
export type Quality = keyof typeof QUALITIES;
const quality = z.enum(["low", "normal", "high"]);
const display = z.object({ id: text, width: z.number(), height: z.number(), main: z.boolean() });
const screens = { display: text, displays: z.array(display) }, before = { old: session.optional(), why: text.max(200).optional() };
/** The screen that watches, by a name it makes up. */
const viewer = text.max(40).optional();
export type RemoteScreens = z.output<z.ZodObject<typeof screens>>;

/**
 * Introduces a viewer to this PC: its WebRTC offer goes in, the PC's answer comes out. Screen, sound and input then go
 * between the two directly, encrypted. `old` is this viewer's lost session, which the PC need not draw any longer, and `why`
 * how that was and ended, for the log. `program` is what security software has to let through.
 */
export const remoteOpenRpc = defineRpc({
  name: "remote.open",
  input: z.object({ sdp: text.min(1).max(200_000), quality, viewer, ...before }),
  output: z.object({ sdp: text, program: text, session, ...screens }),
});
/** Starts what an offer will need, while the viewer still looks for its addresses. */
export const remoteWakeRpc = defineRpc({ name: "remote.wake", input: nothing, output: nothing });
/** Another monitor for a session. */
export const remoteShowRpc = defineRpc({ name: "remote.show", input: z.object({ session, display: text.max(300) }), output: z.object(screens) });
/** `rest`: nobody looks at the moment, so the picture need not cost much. */
export const remoteRestRpc = defineRpc({ name: "remote.rest", input: z.object({ session, quality, rest: z.boolean() }), output: nothing });
/** A session that nobody will look at. `left`: its viewer went on purpose and does not come back, so nothing waits for that. */
export const remoteEndRpc = defineRpc({ name: "remote.end", input: z.object({ session: session.optional(), left: z.boolean().optional(), viewer }), output: nothing });
/** Said every few seconds while someone watches. The engine ends when nobody has for a while. */
export const remoteAliveRpc = defineRpc({ name: "remote.alive", input: z.object({ session: session.optional() }), output: z.object({ running: z.boolean() }) });
/**
 * Whether the remote program has the rights of Windows itself, and `install` to ask for them on the PC's own screen: `asking`
 * until someone there has answered, then `error` if it was no yes. Without them `blocked` tells that Windows drops clicks and
 * keys at the moment: "secure" for the lock screen and admin prompts, or "program" and the name of the one in front.
 * `blank`: whether the monitors are black. Somebody at the PC may have ended that.
 */
export const remoteAdminRpc = defineRpc({
  name: "remote.admin", input: z.object({ install: z.boolean().optional() }),
  output: z.object({ installed: z.boolean(), asking: z.boolean(), error: text.optional(), blocked: text.optional(), blank: z.boolean().optional() }),
});
export const remotePowerRpc = defineRpc({ name: "remote.power", input: z.object({ action: z.enum(["lock", "restart"]) }), output: nothing });
/** Black monitors and no keyboard or mouse for whoever sits at the PC. Ends with the remote session at the latest. */
export const remoteBlankRpc = defineRpc({ name: "remote.blank", input: z.object({ on: z.boolean() }), output: z.object({ on: z.boolean() }) });

/** The PC's clipboard: what was copied there, or `write` to put something in. */
export const remoteClipboardRpc = defineRpc({ name: "remote.clipboard", input: z.object({ write: text.max(2_000_000).optional() }), output: z.object({ text: text.optional() }) });
/** Files for the PC's clipboard, piece by piece in base64. With the last piece of the last one they are all in it. */
export const remoteFileRpc = defineRpc({
  name: "remote.file",
  input: z.object({ id: text.regex(/^[a-z0-9]{8,48}$/), name: text.min(1).max(200), piece: text.max(FILES.piece * 1.4), first: z.boolean(), last: z.boolean(), done: z.boolean() }),
  output: nothing,
});

/**
 * The same session when the two cannot reach each other: the PC's side is held by this plugin's server and everything
 * goes over the connection Paseo already has, relayed or not. Each event is one message, its first byte a `Down` kind.
 */
export const remoteRelaySubscription = defineSubscription({
  name: "remote.relay", input: z.object({ id: text.min(8).max(80), quality, ...before }), event: z.instanceof(Uint8Array),
});
/** Messages for the PC in the order of `seq`, as [`Up` kind, base64], and the picture bytes received, the last of them `held` ms ago. Acknowledgements alone need no sequence. */
export const remoteSendRpc = defineRpc({
  name: "remote.send",
  input: z.object({ id: text.max(80), seq: z.number().int().min(0).optional(), got: z.number().min(0), held: z.number().min(0).optional(), items: z.array(z.tuple([z.number().int().min(0).max(3), text.max(1_500_000)])).max(500) }),
  output: z.object({ running: z.boolean() }),
});

/** How often this device was connected to a PC, up to `NAMED`: until then the remote page writes names below its buttons. */
export const remoteView = defineSettings({ id: "remote-view", scope: "device", version: 1, schema: z.object({ connected: z.number().default(0) }) });
export const NAMED = 5;
