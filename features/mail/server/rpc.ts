import { createHash } from "node:crypto";
import { constants, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RpcInput, RpcOutput } from "../../../host/contract";
import type * as api from "../shared";
import { untouched } from "../shared";
import { officeCacheDir, pruneOlderThan, touchCache } from "../../../core/server/cache";
import { hostPath, toClient } from "../../../core/server/paths";
import type { Handler } from "../../../core/server/reads";
import { freeName } from "../../../core/server/files/actions";
import { changed } from "../../../core/server/files/search";
import { outlook } from "./bridge";
import { mailPage, normalizeCid, textToHtml } from "./html";
import { t } from "../../../core/shared/words";
export { stopOutlook } from "./bridge";
export { forgetPeople, mailPeople } from "./people";

// One that is still larger after it was made smaller for a phone, as one that moves, is left out.
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const LARGE_IMAGE_BYTES = 1024 * 1024;
const VIEW_CACHE_DAYS = 7;

const SIGNATURES = { png: "\x89PNG", jpeg: "\xff\xd8", gif: "GIF8", bmp: "BM" };
/** The type a picture says it has itself; its name may be wrong. */
function mimeOf(bytes: Buffer): string | undefined {
  const start = bytes.toString("latin1", 0, 12);
  if (start.endsWith("WEBP")) return "image/webp";
  const type = Object.entries(SIGNATURES).find(([, signature]) => start.startsWith(signature))?.[0];
  return type && `image/${type}`;
}

export const mailStatus: Handler<typeof api.mailStatusRpc> = () => outlook("status");
/** Every folder repeats its mailbox's id of some hundred letters. It goes once, on the mailbox's own row. */
export const mailFolders: Handler<typeof api.mailFoldersRpc> = async () => {
  const { folders } = await outlook<RpcOutput<typeof api.mailFoldersRpc>>("folders");
  return { folders: folders.map(folder => folder.kind === "store" ? folder : { ...folder, storeId: "" }) };
};
/** A list shows one line of each: a letter to a hundred people or a long first paragraph need not travel. */
const line = (text: string, length: number) => [...text.replace(/\s+/g, " ").trim()].slice(0, length).join("");
export const mailList: Handler<typeof api.mailListRpc> = async input => {
  const { items, ...rest } = await outlook<RpcOutput<typeof api.mailListRpc>>("list", input);
  return { ...rest, items: items.map(item => ({ ...item, to: line(item.to, 80), preview: line(item.preview, 120) })) };
};

type Mail = RpcInput<typeof api.mailSendRpc>;
type Saved = NonNullable<Mail["replaces"]>;
/** What the drafts were written as here, by their names in Outlook. Any app can go on with them. In memory only: a protected mail does not lie on the disk. */
const written = new Map<string, { mail: Mail; changed: string }>();

interface RawMessage extends Omit<RpcOutput<typeof api.mailGetRpc>, "page" | "form"> {
  html: string;
  text: string;
  inline: { index: number; cid: string }[];
}

export const mailGet: Handler<typeof api.mailGetRpc> = async input => {
  const { html, text, inline, ...message } = await outlook<RawMessage>("get", input), known = written.get(message.id);
  return { ...message, ...known && untouched(known.changed, message.draft) && { form: known.mail }, page: mailPage(html, text, new Map(inline.map(({ cid, index }) => [normalizeCid(cid), index]))) };
};

/** When the phone began to wait for what it asks for again itself, and what changes nothing it knows of: however late, it is not too late. */
const ALWAYS = Infinity;

/** One picture in the text. It lies on the disk only while it is made smaller. */
export const mailPicture: Handler<typeof api.mailPictureRpc> = async ({ id, index }) => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-mail-"));
  try {
    const [saved] = await outlook<Attachment[]>("save", { id, indexes: [index], dir, overwrite: true }, undefined, ALWAYS);
    const { file } = await outlook<{ file: string }>("shrink", { file: saved.path, edge: 1280 });
    const bytes = await readFile(file), mime = mimeOf(bytes);
    return { picture: mime && bytes.length <= MAX_INLINE_IMAGE_BYTES ? `data:${mime};base64,${bytes.toString("base64")}#paseo-${index}` : "" };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
};

type Attachment = RpcOutput<typeof api.mailAttachmentRpc>;
const hash = (type: "sha1" | "sha256", data: string | Buffer) => createHash(type).update(data).digest("hex");

/** Where the copy for viewing lies, and beside it, under a name that no attachment has, what it was when it came from Outlook. */
function viewed(id: string, index: number) {
  const key = hash("sha1", `${id}|${index}`), folder = key.slice(0, 16), copy = join(officeCacheDir("mail-attachments"), folder);
  return { folder, copy, note: join(copy, key.slice(16)) };
}
/** What was, and what is there now. Its time is another one when it was changed in its viewer since. */
async function lookAt({ copy, note }: ReturnType<typeof viewed>) {
  const was: { name: string; mtime: number; digest: string } | null = await readFile(note, "utf8").then(JSON.parse).catch(() => null), seen = join(copy, was?.name ?? "");
  return { was, seen, now: was && await stat(seen).catch(() => null) };
}

export const mailAttachment: Handler<typeof api.mailAttachmentRpc> = async ({ id, index, to }) => {
  const root = officeCacheDir("mail-attachments"), place = viewed(id, index), { copy, note } = place, { was, seen, now } = await lookAt(place), dir = to ? hostPath(to) : copy;
  if (to && !(await stat(dir)).isDirectory()) throw new Error(t("Choose a folder to save to."));
  let saved: Attachment;
  if (now && now.mtimeMs !== was!.mtime) {
    // It was changed in its viewer since, and that is what the user sees and wants. Outlook has the one before.
    const name = to ? freeName(was!.name, false, new Set((await readdir(dir)).map(name => name.toLowerCase()))) : was!.name;
    saved = { path: join(dir, name), name, size: now.size };
    if (to) await copyFile(seen, saved.path, constants.COPYFILE_EXCL);
  } else {
    // A copy for viewing is replaced each time; the user's own files are never overwritten. Where it cannot be, as while Excel on
    // the PC has it open, it is still what it was.
    [saved] = await outlook<Attachment[]>("save", { id, indexes: [index], dir, overwrite: !to }, 240_000, to ? undefined : ALWAYS)
      .catch(error => { if (!now || to) throw error; return [{ path: seen, name: was!.name, size: now.size }]; });
    if (!saved) throw new Error(t("Attachment not found. Reopen the email."));
    if (!to) {
      // What was drawn of it is found by its time, which stays while it is the same.
      const digest = hash("sha1", await readFile(saved.path)), seconds = was?.digest === digest ? was.mtime / 1000 : Math.floor(Date.now() / 1000);
      await utimes(saved.path, seconds, seconds);
      await writeFile(note, JSON.stringify({ name: saved.name, mtime: seconds * 1000, digest }));
    }
  }
  if (to) changed(dir);
  else {
    await touchCache(dir);
    void pruneOlderThan(root, VIEW_CACHE_DAYS, true);
  }
  return { ...saved, path: toClient(saved.path) };
};

export const mailImage: Handler<typeof api.mailImageRpc> = async ({ path }) => {
  const target = hostPath(path), { size } = await stat(target);
  if (size > MAX_IMAGE_BYTES) throw new Error(t("Image is too large to display (over 20 MB)."));
  // A phone's camera makes five times what a screen shows. Saving still gives the original.
  const { file } = size > LARGE_IMAGE_BYTES ? await outlook<{ file: string }>("shrink", { file: target, edge: 2048 }) : { file: target };
  const bytes = await readFile(file), mime = mimeOf(bytes);
  if (!mime) throw new Error(t("Not an image file."));
  return { mime, data: bytes.toString("base64") };
};

export const mailPrepare: Handler<typeof api.mailPrepareRpc> = input => outlook("prepare", input);
export const mailPolicies: Handler<typeof api.mailPoliciesRpc> = () => outlook("policies");
/** What mails were called before they were moved. An answer may still be written to one of them. */
const moved = new Map<string, string>();
const nowOf = (id: string): string => moved.has(id) ? nowOf(moved.get(id)!) : id;
/** `meanwhile`: the draft that it is while the phone is away. A slow drive counts from `askedAt` too: sent after the phone gave up, the mail would be written and sent once more. */
async function send(mail: Mail, askedAt: number, meanwhile?: Form["draft"]): Promise<RpcOutput<typeof api.mailSendRpc>> {
  const { request: _, text, replyTo, ...input } = mail, attachments = [...new Set((input.attachments ?? []).map(hostPath))];
  for (const file of attachments) {
    if (!(await stat(file).catch(() => null))?.isFile()) throw new Error(t("Couldn't find or read attachment · {0}", file));
  }
  const replaces = [mail.replaces, await meanwhile].filter(draft => !!draft);
  // Resolving names against the company address book can take a while.
  const result = await outlook<RpcOutput<typeof api.mailSendRpc>>("send", { ...input, replyTo: replyTo && { ...replyTo, id: nowOf(replyTo.id) }, attachments, html: textToHtml(text), replaces }, 120_000, askedAt);
  for (const { id } of replaces) written.delete(id);
  if (result.id) written.set(result.id, { mail, changed: result.changed ?? "" });
  return result;
}
const printOf = (mail: Mail) => hash("sha256", JSON.stringify(mail));
/** What went or is on its way. There are only fingerprints of it, so it may stay. */
const gone = new Map<string, ReturnType<typeof send>>();
/** The forms that phones went away from: `timer` until that counts, then the draft it is meanwhile and the fingerprint of that. */
interface Form { timer?: ReturnType<typeof setTimeout>; draft?: Promise<Saved | undefined>; print?: string }
const forms = new Map<string, Form>();
/** A phone that lost the answer cannot know that the mail went, and its user sends it again. The same mail out of the same form goes once. */
export const mailSend: Handler<typeof api.mailSendRpc> = mail => {
  const print = printOf(mail), known = gone.get(print);
  if (known) return known;
  const sent = send(mail, Date.now(), forms.get(mail.request)?.draft);
  gone.set(print, sent);
  sent.then(() => { clearTimeout(forms.get(mail.request)?.timer); forms.delete(mail.request); }, () => gone.delete(print));
  return sent;
};

/** Whoever only looked something up in another app is back by then. */
const AWAY_MS = 60_000;
async function leave(form: Form, mail: Mail) {
  // It was on its way, or went without an answer that reached the phone. Only what Outlook refused is still to be kept.
  for (const draft of [false, true]) if (await gone.get(printOf({ ...mail, draft }))?.then(() => true, () => false)) return;
  if (forms.get(mail.request) !== form) return;
  const before = form.draft;
  form.print = printOf(mail);
  form.draft = send({ ...mail, draft: true }, ALWAYS, before).then(({ id = "", changed = "" }) => ({ id, changed }), () => {
    console.error(t("[mail] Couldn't save draft to Drafts"));
    form.print = undefined;
    return before;
  });
}
export const mailAway: Handler<typeof api.mailAwayRpc> = async ({ request, mail, over }) => {
  const form = forms.get(request) ?? {};
  clearTimeout(form.timer);
  forms.set(request, form);
  if (mail && printOf(mail) !== form.print) form.timer = setTimeout(() => void leave(form, mail), AWAY_MS);
  if (over) {
    forms.delete(request);
    const draft = await form.draft;
    if (draft) await outlook("discard", draft);
  }
  return { ok: true };
};

/** No mail has as many attachments, and a name for each is made in no time. */
const MOST_ATTACHMENTS = 200;
/** What was changed in its viewer is found by the name of its mail, which is another one now. The old copy stays: it may be among the files of a mail that is being written. */
async function keepChanges(id: string, moved: string) {
  const there = new Set(await readdir(officeCacheDir("mail-attachments")).catch(() => []));
  for (let index = 1; there.size && index <= MOST_ATTACHMENTS; index++) {
    const from = viewed(id, index), to = viewed(moved, index);
    if (!there.has(from.folder)) continue;
    const { was, seen, now } = await lookAt(from);
    if (!now || now.mtimeMs === was!.mtime) continue;
    await mkdir(to.copy, { recursive: true });
    await copyFile(seen, join(to.copy, was!.name));
    await copyFile(from.note, to.note);
  }
}

export const mailArrange: Handler<typeof api.mailArrangeRpc> = async input => {
  if (input.action === "move" && !input.folderId) throw new Error(t("Choose a folder to move to."));
  const result = await outlook<RpcOutput<typeof api.mailArrangeRpc>>("arrange", input);
  for (const { id, now } of result.done) if (now && now !== id) {
    moved.set(id, now);
    // An old name may come back.
    moved.delete(now);
    // The mail is moved, whatever becomes of its files.
    await keepChanges(id, now).catch(error => console.error(t("[mail] Couldn't relink edited attachment to moved email"), error.code));
  }
  return result;
};
export const mailSync: Handler<typeof api.mailSyncRpc> = () => outlook("sync");
